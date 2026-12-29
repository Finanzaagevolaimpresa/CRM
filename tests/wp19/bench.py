"""Disposable fixtures. MSI pins or the verified PR140 run, never external traffic or host databases."""
import contextlib
from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
import os
import re
from pathlib import Path
import secrets
import subprocess as sp
import sys
import time

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'ops/wordpress-intake/wp19'))
from control import deadline, reconcile

CRM = 'sha256:9852ae158ab83a4321e8ad5e9dda9e0e236be8e399c9b6d382df4999f5b70664'
PG = 'sha256:57c72fd2a128e416c7fcc499958864df5301e940bca0a56f58fddf30ffc07777'
SQL = 'sha256:b3b90af2a6552ae30c266fdb7d5dd55f3afb72404bb78d37fe8a23eb857fd3fb'
PHP = 'sha256:c74a0947d65b4cf20071d4324e2ac6a80db015451934716ad61f93fe471122ce'
RUN = ['docker', 'run', '--rm', '--pull=never', '-i', '--read-only', '--tmpfs', '/tmp:rw,exec,mode=1777']
PG_INIT = """
initdb -D /tmp/pg -A trust --encoding=UTF8 --locale=C >/tmp/init
pg_ctl -D /tmp/pg -l /tmp/log -o "-c listen_addresses=127.0.0.1 -k /tmp" -w start >/dev/null
createdb -h /tmp wp19_gate_a
echo READY
cat >/dev/null
pg_ctl -D /tmp/pg -m fast -w stop >/dev/null
"""
MYSQL_INIT = """
mkdir /tmp/store
mysqld --no-defaults --initialize-insecure --datadir=/tmp/store >/tmp/init 2>&1
mysqld --no-defaults --datadir=/tmp/store --secure-file-priv=NULL --mysqlx=0 --bind-address=127.0.0.1 \
 --socket=/tmp/qualified.sock --pid-file=/tmp/mysql.pid >/tmp/log 2>&1 &
i=0
until mysqladmin --no-defaults --socket=/tmp/qualified.sock -u root ping >/dev/null 2>&1; do
 i=$((i+1)); test "$i" -lt 100; sleep .2
done
mysql --no-defaults --socket=/tmp/qualified.sock -u root -e 'CREATE DATABASE fai_vnx02_test'
echo READY
cat >/dev/null
mysqladmin --no-defaults --socket=/tmp/qualified.sock -u root shutdown
"""


def require(ok, label):
    if not ok:
        raise RuntimeError(label)


def run(args, data=None):
    result = sp.run(args, input=data, capture_output=True, timeout=180, check=False)
    if result.returncode:
        detail = ''
        if args[-1] == '/repo/tests/php/wordpress-producer-wrapper.test.php':
            # Keep failures diagnosable without printing a database message or any envelope.
            reasons = sorted(set(re.findall(rb'SYNTHETIC_WRAPPER_[A-Z_]{1,60}', result.stderr)))
            detail = ' wrapper exit=' + str(result.returncode) + ' checks=' + ','.join(r.decode() for r in reasons)
        raise RuntimeError('process failed ' + hashlib.sha256(result.stderr).hexdigest() + detail)
    return result.stdout if 'pg_dump' in args else result.stdout.strip()


def bind(src, target):
    path = (ROOT / src).resolve(strict=True)
    require(path.is_relative_to(ROOT), 'unexpected fixture root')
    return ['--mount', f'type=bind,source={path},target={target},readonly']


@contextlib.contextmanager
def process(args):
    p = sp.Popen(args, stdin=sp.PIPE, stdout=sp.PIPE)
    try:
        yield p
    finally:
        try:
            p.stdin.close()
            status = p.wait(timeout=45)
            if sys.exc_info()[0] is None:
                require(status == 0, 'fixture failed')
        finally:
            # A second, unbounded wait in Popen.__exit__ would hide a failed fence.
            p.stdout.close()


@contextlib.contextmanager
def database(image, user, script):
    name = 'wp19-a-' + secrets.token_hex(8)
    with process([*RUN, '--network=none', '--name', name, '--user', user,
                  '--entrypoint', 'sh', image, '-ceu', script]) as p:
        require(p.stdout.readline().strip() == b'READY', 'isolated database did not start')
        result = run(['docker', 'inspect', '-f', '{{.Id}} {{.Image}} {{.HostConfig.NetworkMode}}', name])
        cid, digest, net = result.decode().split()
        require(digest == image and net == 'none' and len(cid) == 64, 'isolation failed')
        require(run(['docker', 'exec', cid, 'ls', '/sys/class/net']) == b'lo', 'network interface')
        print('PASS offline local database', user, digest[:19], flush=True)
        yield cid


def pg_inventory(query, database):
    # Hash every row in stable order, including empty tables. A count alone misses updates.
    names = query(database, """SELECT tablename FROM pg_tables
        WHERE schemaname='public' ORDER BY tablename COLLATE "C" """).decode().splitlines()
    require(len(names) >= 205 and all(n.replace('_', '').isalnum() for n in names)
            and {'Wp19RecoveryAdmission', 'LeadProjectionLedger', '_prisma_migrations'} <= set(names),
            'table inventory')
    series = query(database, """SELECT sequencename FROM pg_sequences
        WHERE schemaname='public' ORDER BY sequencename COLLATE "C" """).decode().splitlines()
    require(all(n.replace('_', '').isalnum() for n in series), 'sequence inventory')
    statements = [f"""SELECT count(*), encode(sha256(convert_to(coalesce(string_agg(to_jsonb(t)::text,
        chr(10) ORDER BY to_jsonb(t)::text COLLATE "C"), ''),'UTF8')),'hex') FROM "{n}" t;""" for n in names]
    statements.extend(f'SELECT last_value,is_called FROM "{n}";' for n in series)
    raw = query(database, "BEGIN READ ONLY; SET LOCAL TIME ZONE 'UTC';" + ''.join(statements) + 'COMMIT;')
    require(len(raw.splitlines()) == len(statements), 'incomplete inventory')
    return {'tables': len(names), 'sequences': len(series),
            'sha256': hashlib.sha256(json.dumps([names, series]).encode() + b'\0' + raw).hexdigest()}


def restored(pg, name, later=None, source='wp19_gate_a'):
    require(source in ('wp19_gate_a','fai_crm'), 'unknown fixture')
    require(name in ('fai_crm_test', 'wp19_return'), 'fixture database')
    prefix = ['docker', 'exec', '-i', pg]
    def sql(database, command):
        return run([*prefix, 'psql', '-XAtq', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-h', '/tmp',
                    database], command.encode())
    # A fresh database in the private namespace, never an in-place restore.
    snapshot = run([*prefix, 'pg_dump', '-Fc', '-U', 'postgres', '-h', '/tmp', source])
    if later:
        prefix = ['docker', 'exec', '-i', later]
    run([*prefix, 'createdb', '-U', 'postgres', '-h', '/tmp', name])
    run([*prefix, 'pg_restore', '-e', '-U', 'postgres', '-h', '/tmp', '-d', name], snapshot)
    if name == 'fai_crm_test':
        sql(name, "COMMENT ON DATABASE fai_crm_test IS 'FAI_CRM_EPHEMERAL_TEST_ONLY_V1';")
    dest = prefix
    prefix = ['docker', 'exec', '-i', pg]
    expected = pg_inventory(sql, source)
    prefix = dest
    require(pg_inventory(sql, name) == expected, 'restore mismatch')
    checkpoint = b'24' if later else b'5' if name == 'wp19_return' else b'0'
    require(sql(name, 'SELECT count(*) FROM "LeadProjectionLedger"') == checkpoint,
            'wrong milestone')
    print('PASS restored synthetic PG checkpoint', name, expected, flush=True)


def validate_reopening(pg, sql, plan, source='wp19_gate_a'):
    root = ['docker', 'exec', '-i', sql]
    mysql = ['--no-defaults', '--socket=/tmp/qualified.sock', '-u', 'root']
    backup = run([*root, 'mysqldump', *mysql, '--no-tablespaces', '--single-transaction',
                  '--skip-add-drop-table', '--set-gtid-purged=OFF', 'fai_vnx02_test'])
    run([*root, 'mysql', *mysql, '-e', 'CREATE DATABASE wp19_return'])
    run([*root, 'mysql', *mysql, 'wp19_return'], backup)
    def rows(name):
        prefix = [*root, 'mysql', *mysql, '-NB', name, '-e']
        tables = run([*prefix, 'SHOW TABLES']).decode().splitlines()
        queue, = [t for t in tables if t.endswith('fai_vnx02_lead_queue') and t.replace('_', '').isalnum()]
        require(queue and all(t.replace('_', '').isalnum() for t in tables), 'queue inventory')
        return {t: sorted(run([*prefix, 'SELECT * FROM ' + t]).splitlines()) for t in tables}
    require(rows('wp19_return') == rows('fai_vnx02_test'), 'restored storage changed')
    print('PASS restored synthetic MySQL queue', flush=True)
    reopen(pg, ('return', 'earlier', 'restart'), plan)
    with database(PG, 'postgres', PG_INIT) as later:
        restored(pg, 'fai_crm_test', later, source)
        reopen(later, ('later', 'restart'), plan)


def reopen(pg, phases, plan):
    runner = [*RUN, '--network=container:' + pg, '--tmpfs', '/run/secrets:rw,mode=1777',
              *bind('tsconfig.json', '/app/tsconfig.json'), *bind('src', '/app/src'),
              *bind('ops/wordpress-intake/wp19', '/app/ops/wordpress-intake/wp19'),
              *bind('tests', '/app/tests'), '--entrypoint', 'node', CRM, '--import', 'tsx',
              '/app/tests/wp19/reopen.mjs']
    for phase in phases:
        completed = sp.run([*runner, phase, 'r1.' + plan], capture_output=True, timeout=180, check=False)
        for line in completed.stdout.decode().splitlines():
            if line.startswith(('PASS WP19 ', 'STOP WP19 ')):
                print(line[:180], flush=True)
        require(completed.returncode == 0 and b'PASS WP19' in completed.stdout,
                'reopening failed ' + hashlib.sha256(completed.stderr).hexdigest())


def guard(proc, phase, command=None):
    if command:
        proc.stdin.write(command)
        proc.stdin.flush()
    require(proc.stdout.readline().strip() == b'OK ' + phase, 'barrier lost')


def ages(sql):
    return run(['docker', 'exec', sql, 'mysql', '--no-defaults', '--socket=/tmp/qualified.sock', '-u', 'root',
                '-NB', 'fai_vnx02_test', '-e', 'SELECT * FROM synthetic_entries ORDER BY entry_id'])


def full_composition(args, sql):
    if len(sys.argv) == 1:
        print('LIMIT no licensed input, lock tests only', flush=True)
        return args
    require(len(sys.argv) == 3 and sys.argv[1] == '--wpforms-archive', 'usage')
    source = Path(sys.argv[2])
    require(source.is_file() and not source.is_symlink() and source.stat().st_size == 14339342, 'archive')
    require(hashlib.sha256(source.read_bytes()).hexdigest() ==
            '0e3fba8ed7388c816790ff5580984cdf599b638d92d64f6ffd5ffc2a1b200db2', 'archive hash')
    return [*('--network=container:' + sql if item == '--network=none' else item for item in args),
            '--mount', f'type=bind,source={source.resolve()},target=/input/source.zip,readonly',
            '-e', 'WP19_DISPOSABLE=1']


def bench(cycle=None, operational=None):
    source = 'fai_crm' if operational else 'wp19_gate_a'
    require(sys.flags.optimize == 0 and not os.getenv('DOCKER_HOST') and not os.getenv('DOCKER_CONTEXT'),
            'local engine only')
    endpoint = run(['docker', 'context', 'inspect', '--format', '{{.Endpoints.docker.Host}}'])
    require(endpoint in (b'npipe:////./pipe/dockerDesktopLinuxEngine', b'unix:///var/run/docker.sock'),
            'unexpected engine')
    for image in [CRM, PG, SQL, PHP]:
        require(run(['docker', 'image', 'inspect', image, '--format', '{{.Id}}']).decode() == image,
                'image mismatch')
    start = time.monotonic()
    # Independent requests with the hold already installed in both. This does not cover
    # a request that was in flight before the barrier, which needs separate evidence.
    hooks = [*RUN, '--network=none', '--entrypoint', '/usr/local/bin/php']
    for folder in ('tests/wp19', 'ops/wordpress-intake/wp19', 'integrations/wordpress/fai-secure-lead-connector'):
        hooks.extend(bind(folder, '/repo/' + folder))
    with ThreadPoolExecutor(max_workers=2) as pool:
        jobs = [pool.submit(run, [*hooks, PHP, '/repo/tests/wp19/hooks.php']) for _ in range(2)]
        require(all(j.result().startswith(b'PASS scoped hook hold') for j in jobs), 'incomplete hold')
    print('PASS two isolated concurrent hook runners with modeled purge', flush=True)
    for fault in ['abandon', 'expiry']:
        command = 'p=/repo/tests/wp19/barrier.php; php "$p" ' + fault + '; php "$p" orphan'
        result = run([*hooks, '--entrypoint', 'sh', PHP, '-ceu', command])
        require(result.startswith(b'PASS orphan'), 'unsafe reopening')
    print('PASS expiry and control loss', flush=True)
    with database(PG, 'postgres', PG_INIT) as pg, database(SQL, 'mysql', MYSQL_INIT) as sql:
        hooks = full_composition(hooks, sql)
        run(['docker', 'exec', '-i', sql, 'mysql', '--no-defaults', '--socket=/tmp/qualified.sock', '-u', 'root',
             'fai_vnx02_test'], b"""CREATE TABLE synthetic_entries(entry_id INT AUTO_INCREMENT PRIMARY KEY,
             form_id INT NOT NULL, date DATETIME NOT NULL); INSERT INTO synthetic_entries(form_id,date)
             SELECT n, UTC_TIMESTAMP() - INTERVAL days_old DAY FROM (SELECT 4 n UNION SELECT 6 UNION SELECT 19) f
             CROSS JOIN (SELECT 364 days_old UNION SELECT 366) d;""")
        age_rows = ages(sql)
        require(len(age_rows.splitlines()) == 6, 'age controls')
        # Only the empty throwaway database receives schema 79. Never mount a data directory.
        migrations = sorted((ROOT / 'prisma/migrations').glob('[0-9]*/migration.sql'))
        require(len(migrations) == 79 and migrations[-1].parent.name == '20261201160000_contract_signing_workspace',
                'wrong schema')
        db_url = 'postgresql://postgres@127.0.0.1:5432/wp19_gate_a'
        run([*RUN, '--network=container:' + pg, '-e', 'DATABASE_URL=' + db_url,
             '-e', 'CHECKPOINT_DISABLE=1', '--entrypoint', 'node', operational.prefix_image if operational else CRM,
             'node_modules/prisma/build/index.js', 'migrate', 'deploy'])
        print('PASS disposable schema initialized with packaged Prisma', flush=True)
        if operational:
            require(cycle is not None, 'physical checkpoints required')
            operational.clone(pg)
        candidate = ROOT / 'ops/wordpress-intake/wp19/20261227110000_wp19_isolated_candidate.sql'
        run(['docker', 'exec', '-i', pg, 'psql', '-Xq', '-v', 'ON_ERROR_STOP=1', '-h', '/tmp', '-U',
             'postgres', 'wp19_gate_a'], candidate.read_bytes())
        print('PASS empty fixture DDL only', hashlib.sha256(candidate.read_bytes()).hexdigest(), flush=True)
        node = [*RUN, '--network=container:' + pg, '--tmpfs', '/run/secrets:rw,mode=1777',
                *bind('ops/wordpress-intake/wp19', '/app/ops/wordpress-intake/wp19'),
                *bind('tsconfig.json', '/app/tsconfig.json'),
                *bind('src', '/app/src'),
                *bind('tests/wp19/loopback.mjs', '/app/wp19-gate.mjs'), '--entrypoint', 'node', CRM,
                '--import', 'tsx', '/app/wp19-gate.mjs']
        php = [*RUN, '--network=container:' + sql, '--entrypoint', '/usr/local/bin/php']
        for folder in ('tests/wp19', 'tests/php', 'ops/wordpress-intake/wp19',
                       'integrations/wordpress/fai-secure-lead-connector'):
            php.extend(bind(folder, '/repo/' + folder))
        for fixture, target in [('producer-wp-load.php', 'wp-load.php'),
                                ('producer-upgrade.php', 'wp-admin/includes/upgrade.php')]:
            php.extend(bind('tests/php/fixtures/' + fixture, '/var/www/html/' + target))
        if operational:
            php.extend(['-e', 'WP19_LOOPBACK_80=1'])
        php.extend([PHP, '/repo/tests/wp19/writer.php'])
        writer_name = 'wp19-synthetic-' + secrets.token_hex(8)
        if cycle:
            # Run the packaged source, not a bind-mounted replacement.
            node = [*RUN, '--network=container:' + pg, '--tmpfs', '/run/secrets:rw,mode=1777',
                    '--name', writer_name, '-e', 'WP19_PRIVATE_CYCLE=1',
                    *(['-e','WP19_LOOPBACK_80=1',*operational.mounts()] if operational else []),
                    *bind('tests/wp19/loopback.mjs', '/app/wp19-gate.mjs'), '--entrypoint', 'node', CRM,
                    '--import', 'tsx', '/app/wp19-gate.mjs']
        with contextlib.ExitStack() as stack, process(node) as crm:
            owner = None
            require(crm.stdout.readline().strip() == b'READY', 'CRM failed closed')
            # Only synthetic signed requests cross the two local pipes. Do not log request/response bytes.
            ready = time.monotonic()
            uncertain = None
            with process(php) as writer:
                while True:
                    line = writer.stdout.readline()
                    require(line and len(line) < 65000, 'writer output missing')
                    if line == b'DONE\n':
                        break
                    require(line.startswith(b'{"op":'), 'unexpected stream')
                    msg = json.loads(line)
                    deadline(start, ready, time.monotonic())
                    require(msg['op'] in ('seed', 'accept', 'freeze', 'reconcile'), 'invalid operation')
                    pair = None
                    if msg['op'] == 'freeze':
                        require(owner is None and len(msg['approved']) == 24, 'non unique fence')
                        if operational:
                            operational.m = msg['approved']
                            operational.apply(pg)
                        plan = msg['approved'][0]['plan'].removeprefix('r1.')
                        require(len(plan) == 64 and all(row['plan'] == 'r1.' + plan for row in msg['approved']),
                                'manifest binding')
                        owner = stack.enter_context(process([*hooks, PHP, '/repo/tests/wp19/barrier.php',
                                                             'coordinator', plan]))
                        guard(owner, b'ISOLATED')
                    if msg['op'] != 'seed':
                        require(owner is not None, 'no fence')
                        guard(owner, b'ISOLATED', b'CHECK\n')
                    if msg['op'] != 'freeze':
                        attrs = json.loads(msg['body'])['idempotency']
                        pair = (attrs['keyDigest'], attrs['payloadHash'])
                    if uncertain is not None:
                        require(msg['op'] == 'reconcile' and pair == uncertain, 'unresolved intent')
                    else:
                        require(msg['op'] != 'reconcile', 'no unresolved intent')
                    crm.stdin.write(line)
                    crm.stdin.flush()
                    response = crm.stdout.readline()
                    if owner:
                        guard(owner, b'ISOLATED', b'CHECK\n')
                    require(response and response.startswith(b'{"ok":true'), 'CRM rejected operation')
                    ack = json.loads(response)
                    if msg['op'] == 'reconcile':
                        reconcile(uncertain, (ack['key'], ack['payload'], ack.get('receipt')))
                        uncertain = None
                        response = json.dumps({'ok': True, 'receipt': ack['receipt']}).encode() + b'\n'
                    elif ack.get('uncertain'):
                        require(msg['op'] == 'accept' and pair, 'unexpected uncertainty')
                        uncertain = pair
                    writer.stdin.write(response)
                    writer.stdin.flush()
            require(uncertain is None, 'incomplete reconciliation')
            deadline(start, ready, time.monotonic())
            guard(owner, b'ISOLATED', b'CHECK\n')
            crm.stdin.write(b'{"op":"finish"}\n')
            crm.stdin.flush()
            for flag, copy in [(b'PRE_PROJECTION', 'fai_crm_test'), (b'PARTIAL', 'wp19_return')]:
                require(crm.stdout.readline().strip() == flag, 'missing checkpoint')
                if flag == b'PARTIAL':
                    guard(owner, b'PRIVATE_RETURN', b'NEXT\n')
                restored(pg, copy, source=source)
                if cycle:
                    phase = b'PRIVATE_RETURN' if flag == b'PARTIAL' else b'ISOLATED'
                    guard(owner, phase, b'CHECK\n')
                    cycle(pg, sql, 'r1.' + plan, 5 if flag == b'PARTIAL' else 0, (writer_name,crm))
                    guard(owner, phase, b'CHECK\n')
                if flag == b'PARTIAL':
                    guard(owner, b'PRIVATE_RETURN', b'CHECK\n')
                    guard(owner, b'RESUMED', b'NEXT\n')
                crm.stdin.write(b'CONTINUE\n')
                crm.stdin.flush()
            report = json.loads(crm.stdout.readline())
            require(report.pop('pass', False) and all(type(v) is int for v in report.values()), 'unsafe report')
            print('PASS scoped intake', json.dumps(report, sort_keys=True), flush=True)
            guard(owner, b'RESUMED', b'CHECK\n')
            if cycle:
                crm.stdin.close()
                require(crm.wait(timeout=45) == 0 and report['unchangedTables'] >= 86, 'unfinished intake')
                require(report['receipts'] == 24 and report['new'] == 23 and report['review'] == 1
                        and report['unaffected'] == 3 and report['deferred'] == report['external'] == 0,
                        'incomplete suppression or identity proof')
                cycle(pg, sql, 'r1.' + plan, 24, None)
                guard(owner, b'RESUMED', b'CHECK\n')
            validate_reopening(pg, sql, plan, source)
            guard(owner, b'RESUMED', b'CHECK\n')
            owner.stdin.write(b'NEXT\n')
            owner.stdin.flush()
            expected = b'PASS barrier forms+cron+tasks' if len(sys.argv) > 1 else b'PASS barrier locks'
            require(owner.stdout.readline().startswith(expected), 'release failed')
            require(age_rows == ages(sql), 'retention changed rows')
            print(expected.decode(), '364/366 days unchanged, 4/6/19', flush=True)
            print('PASS owner, manifest and exclusive lease across all checkpoints', flush=True)
        # Positive wrapper control on a different random table prefix, after closing the batch.
        unrelated = [*php[:-2], *bind('ops/wordpress-intake/producer-worker.php',
                                     '/repo/ops/wordpress-intake/producer-worker.php')]
        for item in ('VNX02_MYSQL_TESTS_CONFIRMED=1', 'VNX02_MYSQL_HOST=127.0.0.1', 'VNX02_MYSQL_PORT=3306',
                     'VNX02_MYSQL_DATABASE=fai_vnx02_test', 'VNX02_MYSQL_USER=root', 'VNX02_MYSQL_PASSWORD='):
            unrelated.extend(['-e', item])
        receipt = run([*unrelated, PHP, '/repo/tests/php/wordpress-producer-wrapper.test.php'])
        require(b'zero purge/retention writes' in receipt and age_rows == ages(sql), 'wrapper regression')
        print('PASS ordinary wrapper positive, marker and ages preserved', flush=True)
    print('PASS synthetic elapsed seconds', round(time.monotonic() - start, 2), flush=True)


if __name__ == '__main__':
    bench()
