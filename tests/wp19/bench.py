"""MSI only. Disposable fixtures, pinned local images, no external traffic or host databases."""
import contextlib
from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
import os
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
    require(result.returncode == 0, 'process failed ' + hashlib.sha256(result.stderr).hexdigest())
    return result.stdout.strip()


def bind(src, target):
    path = (ROOT / src).resolve(strict=True)
    require(path.is_relative_to(ROOT), 'unexpected fixture root')
    return ['--mount', f'type=bind,source={path},target={target},readonly']


@contextlib.contextmanager
def process(args):
    with sp.Popen(args, stdin=sp.PIPE, stdout=sp.PIPE) as p:
        try:
            yield p
        finally:
            p.stdin.close()
            status = p.wait(timeout=45)
            if sys.exc_info()[0] is None:
                require(status == 0, 'fixture failed')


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


def bench():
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
    with database(PG, 'postgres', PG_INIT) as pg, database(SQL, 'mysql', MYSQL_INIT) as sql:
        # Only the empty throwaway database receives schema 79. Never mount a data directory.
        migrations = sorted((ROOT / 'prisma/migrations').glob('[0-9]*/migration.sql'))
        require(len(migrations) == 79 and migrations[-1].parent.name == '20261201160000_contract_signing_workspace',
                'wrong schema')
        db_url = 'postgresql://postgres@127.0.0.1:5432/wp19_gate_a'
        run([*RUN, '--network=container:' + pg, '-e', 'DATABASE_URL=' + db_url,
             '-e', 'CHECKPOINT_DISABLE=1', '--entrypoint', 'node', CRM,
             'node_modules/prisma/build/index.js', 'migrate', 'deploy'])
        print('PASS disposable schema initialized with packaged Prisma', flush=True)
        node = [*RUN, '--network=container:' + pg, '--tmpfs', '/run/secrets:rw,mode=1777',
                *bind('tsconfig.json', '/app/tsconfig.json'),
                *bind('tests/wp19/loopback.mjs', '/app/wp19-gate.mjs'), '--entrypoint', 'node', CRM,
                '--import', 'tsx', '/app/wp19-gate.mjs']
        php = [*RUN, '--network=container:' + sql, '--entrypoint', '/usr/local/bin/php']
        for folder in ('tests/wp19', 'tests/php', 'ops/wordpress-intake/wp19',
                       'integrations/wordpress/fai-secure-lead-connector'):
            php.extend(bind(folder, '/repo/' + folder))
        for fixture, target in [('producer-wp-load.php', 'wp-load.php'),
                                ('producer-upgrade.php', 'wp-admin/includes/upgrade.php')]:
            php.extend(bind('tests/php/fixtures/' + fixture, '/var/www/html/' + target))
        php.extend([PHP, '/repo/tests/wp19/writer.php'])
        with process(node) as crm:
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
            crm.stdin.write(b'{"op":"finish"}\n')
            crm.stdin.flush()
            report = json.loads(crm.stdout.readline())
            require(report.pop('pass', False) and all(type(v) is int for v in report.values()), 'unsafe report')
            print('PASS scoped intake', json.dumps(report, sort_keys=True), flush=True)
    print('PASS synthetic elapsed seconds', round(time.monotonic() - start, 2), flush=True)


if __name__ == '__main__':
    bench()
