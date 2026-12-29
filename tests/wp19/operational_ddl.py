"""Physical comparison with the frozen reference in a second disposable PostgreSQL cluster."""
import json
import os
import re
import secrets
import subprocess as sp
import sys
from dataclasses import replace
from concurrent.futures import ThreadPoolExecutor
import bench
from bench import bind, require, run
import migration as ddl


def psql(cid, name, statement, denial=None):
    cmd = ['docker', 'exec', '-i', cid, 'psql', '-XAtq', '-v', 'ON_ERROR_STOP=1', '-U',
           'postgres', '-h', '/tmp', name]
    data = statement.encode() if isinstance(statement, str) else statement
    result = sp.run(cmd, input=data, capture_output=True, timeout=70)
    if denial is not None:
        require(result.returncode == 3 and denial.encode() in result.stderr, 'EXPECTED_' + denial)
    elif result.returncode:
        # This test contains only synthetic data. Report SQLSTATE location without dumping a statement.
        print('SQL failure', ddl.sha(result.stderr), result.stderr.splitlines()[0][:130], flush=True)
        raise RuntimeError('SQL')
    return result.stdout.strip()


def check_engine():
    require(not sys.flags.optimize and not any(os.getenv(k) for k in ('DOCKER_HOST', 'DOCKER_CONTEXT')),
            'LOCAL_ONLY')
    endpoint = run(['docker', 'context', 'inspect', '--format', '{{.Endpoints.docker.Host}}'])
    require(endpoint in (b'npipe:////./pipe/dockerDesktopLinuxEngine', b'unix:///var/run/docker.sock'), 'ENDPOINT')
    for image in (bench.PG, bench.CRM):
        require(run(['docker', 'image', 'inspect', image, '--format', '{{.Id}}']).decode() == image, 'IMAGE')


def init(cid):
    run([*bench.RUN, '--network=container:' + cid, '-e', 'CHECKPOINT_DISABLE=1',
         '-e', 'DATABASE_URL=postgresql://postgres@127.0.0.1:5432/wp19_gate_a', '--entrypoint', 'node', bench.CRM,
         'node_modules/prisma/build/index.js', 'migrate', 'deploy'])
    q = lambda sql: psql(cid, 'wp19_gate_a', sql)
    require(q(ddl.LEDGER).decode() == ddl.PREFIX, 'PREFIX')
    return q(ddl.CATALOG).decode()


def inventory(q, exclude_new=False):
    names = q("SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY 1").decode().splitlines()
    series = q("SELECT sequencename FROM pg_sequences WHERE schemaname='public' ORDER BY 1").decode().splitlines()
    require(len(names) > 200 and all(re.fullmatch('[a-zA-Z0-9_]+', n) for n in names + series), 'INVENTORY')
    if exclude_new:
        names.remove('Wp19RecoveryAdmission')
    statements = []
    for name in names:
        predicate = " WHERE migration_name <> '" + ddl.NAME + "'" if name == '_prisma_migrations' and exclude_new else ''
        statements.append(f"""SELECT count(*), encode(sha256(convert_to(coalesce(string_agg(to_jsonb(t)::text,
            chr(10) ORDER BY to_jsonb(t)::text COLLATE "C"), ''),'UTF8')),'hex') FROM "{name}" t{predicate};""")
    statements += [f'SELECT last_value,is_called FROM "{n}";' for n in series]
    raw = q('BEGIN READ ONLY; SET LOCAL TIME ZONE \'UTC\';' + ''.join(statements) + 'COMMIT;')
    require(len(raw.splitlines()) == len(statements), 'INCOMPLETE')
    return len(names), len(series), ddl.sha(json.dumps([names, series]).encode() + b'\0' + raw)


def populated(pg, ref):
    check = lambda sql: psql(ref, 'wp19_gate_a', sql)
    with ThreadPoolExecutor(max_workers=2) as pool:
        a, b = pool.map(init, [pg, ref])
    require(a == b, 'CATALOG79')
    check(ddl.REFERENCE.read_bytes())
    after = check(ddl.CATALOG).decode()
    print('Reference', a, after, flush=True)
    require(after != a, 'REFERENCE')
    code = [*bench.RUN, '--network=container:' + pg, '--tmpfs', '/run/secrets:rw,mode=1777',
            *bind('ops/wordpress-intake/wp19', '/app/ops/wordpress-intake/wp19'),
            *bind('tsconfig.json', '/app/tsconfig.json'), *bind('src', '/app/src'),
            *bind('tests/fixtures', '/app/tests/fixtures'),
            *bind('tests/wp19/loopback.mjs', '/app/wp19-gate.mjs'), '--entrypoint', 'node', bench.CRM,
            '--import', 'tsx', '/app/wp19-gate.mjs', 'legacy']
    with bench.process(code) as node:
        require(node.stdout.readline().strip() == b'LEGACY_READY', 'LEGACY')
    # Copy within the disposable cluster. Neither a host URL nor a production mount is accepted.
    run(['docker', 'exec', pg, 'createdb', '-U', 'postgres', '-h', '/tmp', '-T', 'wp19_gate_a', 'fai_crm'])
    q = lambda sql, refusal=None: psql(pg, 'fai_crm', sql, refusal)
    require(q(ddl.CATALOG).decode() == a, 'PRE_DDL')
    cluster, oid, issuer = q(ddl.INSTANCE).decode().split('|')
    pins = ddl.Pins(cluster, oid, issuer, secrets.token_hex(32), a, after)
    before = inventory(q)
    print('Preserve', before, flush=True)
    command = ddl.transaction(pins)
    psql(pg, 'wp19_gate_a', command, 'WP19_TARGET')
    q(ddl.transaction(replace(pins, cluster='0' * 64)), 'WP19_INSTANCE')
    q(ddl.transaction(replace(pins, issuer='0' * 64)), 'WP19_PRODUCER')
    q(ddl.transaction(replace(pins, after='0' * 64)), 'WP19_CATALOG_AFTER')
    q(command.replace(b'COMMIT;', b'SELECT 1/0;\nCOMMIT;'), 'division by zero')
    require(inventory(q) == before and q(ddl.CATALOG).decode() == a, 'ATOMIC_ABORT')
    q("CREATE TABLE public.wp19_incomplete(i integer);")
    partial = q(ddl.CATALOG).decode()
    q(ddl.transaction(replace(pins, before=partial)), 'WP19_PREFIX_OR_PARTIAL')
    require(q(ddl.LEDGER).decode() == ddl.PREFIX, 'PARTIAL_LEDGER')
    # A new clone of the same synthetic snapshot. Preserve the negative sample until the fixture ends.
    run(['docker', 'exec', pg, 'psql', '-Xq', '-U', 'postgres', '-h', '/tmp', '-d', 'postgres',
         '-v', 'ON_ERROR_STOP=1', '-c', 'ALTER DATABASE fai_crm RENAME TO wp19_partial'])
    run(['docker', 'exec', pg, 'createdb', '-U', 'postgres', '-h', '/tmp', '-T', 'wp19_gate_a', 'fai_crm'])
    newoid = q(ddl.INSTANCE).decode().split('|')[1]
    require(newoid != oid, 'NEW_OID')
    q(command, 'WP19_INSTANCE')
    command = ddl.transaction(replace(pins, database_oid=newoid))
    # Response discarded. Only a fresh read of both ledger and catalog can resolve the intent.
    q(command)
    require(q(ddl.CATALOG).decode() == after and inventory(q, True) == before, 'RECONCILE')
    require(q("""SELECT count(*),count(*) FILTER(WHERE migration_name='""" + ddl.NAME + "' AND checksum='" +
              ddl.SQL_SHA + """' AND finished_at IS NOT NULL AND rolled_back_at IS NULL
              AND applied_steps_count=1) FROM "_prisma_migrations";""") == b'80|1', 'LEDGER')
    final = inventory(q)
    q(command, 'WP19_CATALOG_BEFORE')
    q('BEGIN; SET LOCAL ROLE pg_read_all_data; INSERT INTO "Wp19RecoveryAdmission" DEFAULT VALUES;',
      'permission denied')
    q('UPDATE "Wp19RecoveryAdmission" SET plan=plan WHERE false;', 'WP19_IMMUTABLE_ADMISSION')
    require(final == inventory(q), 'DUPLICATE')
    print('PASS 79 to 80, all previous data/ACLs intact, abort, partial, loss, rebind, duplicate and role',
          ddl.SQL_SHA, final, flush=True)


if __name__ == '__main__':
    check_engine()
    ddl.verified_fragment()
    with bench.database(bench.PG, 'postgres', bench.PG_INIT) as pg, \
            bench.database(bench.PG, 'postgres', bench.PG_INIT) as ref:
        populated(pg, ref)
