"""PR277 only. Derive a read-only test image from pinned Git objects. No registry writes."""
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess as sp
import sys
import tarfile
import tempfile

BASE = '03a721667efddb65cce2a9f37f80b37be018642f'
TREE = '5cc00871dbe93caf0dbf33d52477a4f67ce4f919'
RETURN_TREE = '26d6d3b4ba5a1de8e1b726fd22bb524652ff7682'
START = '3423b545ce510fc1881ce4d24ed2048c17a0913b'
DDL = 'ops/wordpress-intake/wp19/20261227110000_wp19_isolated_candidate.sql'
SQL = '471f21cf6f4c1b4921b8462bab33755e96543adc4c07e32cb51a018d9283f522'
REPO = 'Finanzaagevolaimpresa/CRM'
TYPE = 'CI_ALTERNATIVE_SOURCE_BUILD_GATE_A'
NODE = 'node:22-bookworm-slim@sha256:83f487e0a63425e5b4d146fb5e5be574bcbe1b7b843d3ebafdd95eaf7767a7e5'
POSTGRES = 'postgres:16-alpine@sha256:cf78e76683b9ca8c5733cbbdce6c9262b45b6767934dd0a95e671f9a0fc20685'
MYSQL = 'mysql:8.4@sha256:b3b90af2a6552ae30c266fdb7d5dd55f3afb72404bb78d37fe8a23eb857fd3fb'
WP = 'wordpress:7.1-php8.4-apache@sha256:b8f37de278183840a09f5a4b5bf5ec9f09177a9984d2fe5cc072b4388128bd9d'
INVENTORY = 'tests/wp19/private-return-inputs.json'
INVENTORY_SHA = 'daab93d31236a2902d7c88ea2a7fa69383c69da0599468c51d7973703f63c2d8'
DOCKERFILE = 'Dockerfile.prod.example'
RECIPE = 'scripts/pr140/gate_a.py'
ARCHIVE = 'gate-a-images.tar.gz'
RECEIPT = 'gate-a-build.json'
PRIVATE = """  // Only this test tree is private. Match API and callback routes too.
  if (request.method !== 'GET' || request.headers.has('next-action') ||
      !['/api/health', '/settings/account', '/settings/users', '/settings/roles', '/dashboard'].includes(pathname)
      && !pathname.startsWith('/_next/static/')) {
    return new NextResponse(null, { status: 423, headers: { 'x-fai-private-return': 'locked' } });
  }
  if (pathname === '/api/health') return NextResponse.next();
"""
READONLY = """    const [mode] = await prisma.$queryRaw<Array<{ db: string; ro: string; actor: string }>>
      `SELECT current_database() AS db, current_setting('transaction_read_only') AS ro, current_user::text AS actor`;
    if (!mode || !['fai_crm_test', 'wp19_gate_a'].includes(mode.db) ||
        mode.ro !== 'on' || mode.actor !== 'pg_read_all_data' || internalSessionMode() !== 'registry' ||
        ['WORKFLOW_NATIVE_PREPARATION_MODE','WORKFLOW_SERVICE_EXECUTION_MODE',
         'WORKFLOW_MARKETING_WITHDRAWAL_MODE','WEBSITE_LEAD_MODE'].some(k => process.env[k] !== 'disabled'))
      throw Error('PRIVATE_RETURN_REQUIRED');
"""


def need(ok, code):
    if not ok:
        raise ValueError(code)


def cmd(*args, **kw):
    return sp.check_output(args, **kw).decode().strip()


def git(*args, **kw):
    return cmd('git', *args, **kw)


def sha(data):
    return hashlib.sha256(data).hexdigest()


def blob(commit, path):
    return sp.check_output(['git', 'cat-file', 'blob', commit + ':' + path])


def unique(text, source, replacement):
    need(text.count(source) == 1, 'RECIPE_ANCHOR')
    return text.replace(source, replacement)


def inputs(raw):
    need(sha(raw) == INVENTORY_SHA, 'INVENTORY')
    return json.loads(raw)


def private_sources():
    middleware = blob(BASE, 'src/middleware.ts').decode()
    marker = '  const { pathname } = request.nextUrl;\n'
    middleware = unique(middleware, marker, marker + PRIVATE)
    marker = 'export const config = {'
    need(middleware.count(marker) == 1, 'MATCHER')
    middleware = middleware.split(marker)[0] + "export const config = { matcher: ['/:path*'] };\n"
    instrumentation = blob(BASE, 'src/instrumentation.ts').decode()
    marker = '    if (internalSessionMode() === "registry")'
    # Notification counts acquire FOR SHARE even on a GET and the browser starts a poll.
    # Suspend both in the private shell instead of changing any principal/session lock.
    layout = blob(BASE, 'src/app/layout.tsx').decode()
    for prefix in ('import { getInternalNotificationCount }', 'import { LiveNotifications,',
                   '<LiveNotifications ', '</LiveNotifications>', '<Link href="/notifications"'):
        line, = [v for v in layout.splitlines(keepends=True) if v.lstrip().startswith(prefix)]
        layout = unique(layout, line, '')
    layout = unique(layout, '  const notificationCount = session\n    ? await getInternalNotificationCount(session)\n    : 0;\n', '')
    layout = unique(layout, ' notificationCount={notificationCount}', '')
    layout = unique(layout, '<body>', '<body data-fai-private-return="readonly">')
    layout = unique(layout, 'Area operativa riservata', 'Rientro privato · sola lettura')
    need('getSession()' in layout and 'getEffectivePermissions(session)' in layout, 'ACCOUNT_READERS')
    return {'src/middleware.ts': middleware.encode(), 'src/app/layout.tsx': layout.encode(),
            'src/instrumentation.ts': unique(instrumentation, marker, READONLY + marker).encode()}


def build_recipe(head):
    need(git('rev-parse', head + ':' + DOCKERFILE) == '12d316067644316d8f3a233badb642aeaa4f4607', 'DOCKERFILE')
    raw = blob(head, DOCKERFILE).decode()
    need(raw.count('FROM node:22-bookworm-slim AS ') == 2, 'BASE_IMAGE')
    raw = raw.replace('FROM node:22-bookworm-slim AS ', 'FROM ' + NODE + ' AS ')
    return unique(raw, 'USER nextjs\n',
                  'COPY --chown=nextjs:nodejs tsconfig.json ./tsconfig.json\n'
                  'COPY --chown=nextjs:nodejs ops/wordpress-intake/wp19/journal.ts ./ops/wordpress-intake/wp19/journal.ts\n'
                  'USER nextjs\n').encode()


def derive(head, tmp):
    need(re.fullmatch('[a-f0-9]{40}', head) and git('rev-parse', 'HEAD') == head, 'HEAD')
    need(git('rev-parse', BASE + '^{tree}') == TREE, 'BASE')
    git('merge-base', '--is-ancestor', START, head)
    git('merge-base', '--is-ancestor', BASE, START)
    need(not git('diff', '--name-only', BASE, head, '--', 'prisma', 'package.json'), 'SCHEMA_OR_DEPS')
    need(sha(blob(head, DDL)) == SQL and sha(Path(DDL).read_bytes()) == SQL, 'DDL')
    migrations = git('ls-tree', '-r', '--name-only', head, '--', 'prisma/migrations').splitlines()
    need(len([p for p in migrations if p.endswith('/migration.sql')]) == 79, 'PREFIX')
    # The lock blob is the six reviewed substitutions, never an arbitrary lock from the PR.
    reuse = inputs(blob(head, INVENTORY))
    for path, oid in reuse.items():
        need(git('rev-parse', head + ':' + path) == oid, 'SOURCE_PIN:' + path)
    env = dict(os.environ, GIT_INDEX_FILE=str(tmp / 'index'))
    git('read-tree', BASE, env=env)
    changes = dict(reuse)
    for name, content in private_sources().items():
        changes[name] = git('hash-object', '-w', '--stdin', input=content)
    for path, oid in changes.items():
        git('update-index', '--add', '--cacheinfo', '100644,' + oid + ',' + path, env=env)
    tree = git('write-tree', env=env)
    need(tree == RETURN_TREE, 'PRIVATE_TREE')
    need(tree not in (TREE, git('rev-parse', head + '^{tree}')), 'IDENTICAL_TREE')
    need(sorted(changes) == sorted(git('diff', '--name-only', BASE, tree).splitlines()), 'DIFF')
    for path, oid in changes.items():
        need(git('rev-parse', tree + ':' + path) == oid, 'DERIVED_BLOB')
    for who in ('AUTHOR', 'COMMITTER'):
        env.update({'GIT_' + who + '_NAME': 'FAI CI', 'GIT_' + who + '_EMAIL': 'gate-a@example.invalid',
                    'GIT_' + who + '_DATE': '2026-12-28T00:00:00Z'})
    commit = git('-c', 'commit.gpgSign=false', 'commit-tree', tree, '-p', BASE, env=env,
                 input=b'PR277 private qualification only\n')
    return dict(base=BASE, baseTree=TREE, head=head, tree=git('rev-parse', head + '^{tree}'),
                returnCommit=commit, returnTree=tree, admittedBlobs=changes,
                diffSha256=sha(sp.check_output(['git', 'diff', '--no-ext-diff', '--binary', BASE, tree])),
                inputsSha256=INVENTORY_SHA, recipeSha256=sha(blob(head, RECIPE)), dockerfileSha256=sha(build_recipe(head)),
                lockSha256=sha(blob(head, 'package-lock.json')), ddlSha256=SQL, prefix=79,
                postgres=POSTGRES, nodeImage=NODE, mysql=MYSQL, wordpress=WP)


def context():
    e = os.environ
    need(e.get('CI') == e.get('GITHUB_ACTIONS') == 'true' and e['GITHUB_REPOSITORY'] == REPO
         and e['GITHUB_JOB'] == 'release-schema71' and sys.platform == 'linux'
         and not e.get('DOCKER_HOST') and not e.get('DOCKER_CONTEXT')
         and cmd('hostname') != 'fai-crm-prod-02'
         and cmd('docker', 'context', 'inspect', '--format', '{{.Endpoints.docker.Host}}') == 'unix:///var/run/docker.sock',
         'ISOLATED_CI_ONLY')
    run, attempt = e['GITHUB_RUN_ID'], e['GITHUB_RUN_ATTEMPT']
    need(run.isdecimal() and attempt.isdecimal(), 'RUN')
    root = Path(e['RUNNER_TEMP']).resolve(strict=True)
    evidence = root / ('fai-crm-r05-' + run + '-' + attempt + '-evidence')
    need(evidence.is_dir() and not evidence.is_symlink(), 'EVIDENCE')
    return evidence, dict(protocol=TYPE, mandate='FAI-CRM-PR277-BASE-RIENTRO-CI-20261228-R01',
                          repository=REPO, run=run, job=e['GITHUB_JOB'], attempt=attempt,
                          privateOnly=True, productionAdmitted=False, platform='linux/amd64',
                          toolchain=dict(node=cmd('node','--version'), npm=cmd('npm','--version'),
                                         docker=cmd('docker','version','--format','{{.Server.Version}}')))


def file_info(path):
    need(path.is_file() and not path.is_symlink(), 'REGULAR_ONLY')
    stat = path.stat()
    need(stat.st_nlink == 1 and 0 < stat.st_size <= 2 * 1024**3, 'FILE_LIMIT')
    digest = hashlib.sha256()
    with path.open('rb') as stream:
        for chunk in iter(lambda: stream.read(1024**2), b''):
            digest.update(chunk)
    after = path.stat()
    need((stat.st_ino, stat.st_mtime_ns, stat.st_size) ==
         (after.st_ino, after.st_mtime_ns, after.st_size), 'UNSTABLE')
    return dict(bytes=stat.st_size, sha256=digest.hexdigest())


def image(image_id, commit, tree):
    need(re.fullmatch(r'sha256:[a-f0-9]{64}', image_id), 'IMAGE_ID')
    info, = json.loads(cmd('docker', 'image', 'inspect', image_id))
    labels = info['Config']['Labels']
    need(info['Id'] == image_id and info['Os'] == 'linux' and info['Architecture'] == 'amd64'
         and labels['org.opencontainers.image.revision'] == commit
         and labels['it.finanzaagevolaimpresa.source-tree'] == tree, 'IMAGE_SOURCE')
    layers = info['RootFS']['Layers']
    need(layers and all(re.fullmatch('sha256:[a-f0-9]{64}', v) for v in layers), 'IMAGE_LAYERS')
    return dict(id=image_id, layers=layers, configSha256=sha(json.dumps(info['Config'],sort_keys=True).encode()),
                manifest=(info.get('Descriptor') or {}).get('digest', image_id))


def distribution(path, source, candidate, private):
    """Check both saved tags, real config digests and layer identities, without extracting anything."""
    tags = {'fai-crm:r05-candidate-' + source['head']: candidate,
            'fai-crm:gate-a-private-' + source['returnCommit']: private}
    return archive_images(path, tags)


def archive_images(path, tags):
    need(len(tags) == 2, 'ARCHIVE_PAIR')
    configs, members, manifest = {}, set(), None
    size = 0
    with tarfile.open(path, 'r|gz') as archive:
        for entry in archive:
            name = entry.name.removeprefix('./')
            need(len(members) < 10000 and name not in members and not name.startswith('/')
                 and '..' not in name.split('/') and (entry.isfile() or entry.isdir()), 'UNSAFE_ARCHIVE')
            size += entry.size
            need(0 <= entry.size and size <= 6 * 1024**3, 'ARCHIVE_LIMIT')
            members.add(name)
            if name == 'manifest.json':
                need(entry.isfile() and entry.size < 1024**2, 'ARCHIVE_MANIFEST')
                manifest = json.load(archive.extractfile(entry))
            elif entry.isfile() and entry.size < 1024**2 and re.fullmatch(
                    r'(blobs/sha256/[a-f0-9]{64}|[a-f0-9]{64}\.json)', name):
                data = archive.extractfile(entry).read()
                if data.startswith(b'{') and b'"rootfs"' in data:
                    configs[name] = (sha(data), json.loads(data))
    need(isinstance(manifest, list) and len(manifest) == 2, 'MANIFEST_COUNT')
    result = {}
    for item in manifest:
        tag, = item['RepoTags']
        tag = tag.removeprefix('docker.io/library/')
        need(tag in tags and tag not in result, 'TAG')
        digest, config = configs[item['Config']]
        info = tags[tag]
        need(item['Config'] in (digest + '.json', 'blobs/sha256/' + digest)
             and config['rootfs']['diff_ids'] == info['layers']
             and config['architecture'] == 'amd64' and config['os'] == 'linux'
             and config['config']['Labels']['org.opencontainers.image.revision'] == tag[-40:]
             and len(item['Layers']) == len(info['layers'])
             and all(v in members for v in item['Layers']), 'SAVED_IMAGE')
        result[tag] = dict(config=digest, layers=item['Layers'], id=info['id'])
    return result


def authenticate(path, pin, expected):
    need(file_info(path)['sha256'] == pin, 'BUILD_SEAL')
    validate(json.loads(path.read_bytes()), expected)


def seal(path, row):
    with path.open('x', encoding='utf-8') as out:
        json.dump(row, out, sort_keys=True, separators=(',', ':'))
        out.write('\n')
    return file_info(path)['sha256']


def validate(actual, expected):
    need(actual == expected and actual['protocol'] == TYPE and actual['productionAdmitted'] is False
         and actual['privateOnly'] is True and actual['source']['base'] == BASE
         and actual['source']['baseTree'] == TREE and actual['source']['ddlSha256'] == SQL
         and actual['source']['prefix'] == 79 and actual['source']['head'] != BASE
         and actual['source']['returnTree'] == RETURN_TREE
         and actual['source']['tree'] != actual['source']['returnTree']
         and actual['candidate']['id'] != actual['privateReturn']['id'], 'BUILD_RECEIPT')


def main():
    directory, meta = context()
    head = os.environ['GATE_A_HEAD']
    need(sha(Path(RECIPE).read_bytes()) == sha(blob(head, RECIPE)), 'UNTRACKED_RECIPE')
    with tempfile.TemporaryDirectory(dir=os.environ['RUNNER_TEMP']) as root:
        src = derive(head, Path(root))
    mode = sys.argv[1]
    if mode == 'prepare':
        seal(directory / 'gate-a-source.json', src)
        with (directory / 'GateA.Dockerfile').open('xb') as f:
            f.write(build_recipe(head))
        print(src['returnCommit'])
        return
    need(mode in ('seal','verify'), 'MODE')
    need(json.loads((directory / 'gate-a-source.json').read_bytes()) == src
         and file_info(directory / 'GateA.Dockerfile')['sha256'] == src['dockerfileSha256'], 'SOURCE_DRIFT')
    c, r = sys.argv[2:4]
    expected = dict(**meta, source=src, archive=file_info(directory / ARCHIVE),
                    candidate=image(c, head, src['tree']), privateReturn=image(r, src['returnCommit'], src['returnTree']))
    path = directory / RECEIPT
    if mode == 'seal':
        expected['distribution'] = distribution(directory / ARCHIVE, src, expected['candidate'], expected['privateReturn'])
        validate(expected, expected)
        print(seal(path, expected))
        return
    need(len(sys.argv) == 5 and file_info(path)['sha256'] == sys.argv[4], 'BUILD_SEAL')
    # The archive has just been rehashed. Parse its contents only once, prior to docker load.
    expected['distribution'] = json.loads(path.read_bytes())['distribution']
    authenticate(path, sys.argv[4], expected)


if __name__ == '__main__':
    main()
