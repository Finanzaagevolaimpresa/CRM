"""Physical Gate A drill in PR140. The real queue process is fenced at each durable checkpoint."""
import contextlib
import json
import os
from pathlib import Path
import re
import secrets
import subprocess as sp
import sys
import tempfile
import time

import bench
sys.path.insert(0, str(bench.ROOT / 'scripts/pr140'))
import gate_a as gate

need = gate.need
ROOT = 'wp19_gate_a'
# Synthetic loopback only. No account is created, and no ACL or schema is modified.
RO = '&options=-c%20role%3Dpg_read_all_data%20-c%20default_transaction_read_only%3Don'
DOCUMENTS = '/var/lib/fai-crm/documents'
PROBE = r"""
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {PrismaClient} = require('@prisma/client');
const {readJournal} = require('./ops/wordpress-intake/wp19/journal.ts');
const db = new PrismaClient();
(async () => {
  const [plan,n,kind] = process.argv.slice(1);
  assert.deepEqual(Object.keys(require('node:os').networkInterfaces()),['lo']);
  const [mode] = await db.$queryRawUnsafe("SELECT current_database() AS db,current_user::text AS actor,current_setting('transaction_read_only') AS ro");
  assert.equal(mode.db,'wp19_gate_a');
  const before = await readJournal(db,plan);
  assert.equal(before.ids.length,24);
  assert.equal(before.rows.filter(r=>r.status==='PROCESSED').length,Number(n));
  assert(before.rows.every(r=>JSON.parse(r.envelopeJson).privacy.marketing.decision==='NOT_COLLECTED'));
  assert.equal(await db.leadProjectionLedger.count(),Number(n));
  assert.equal(await db.workflowEnrollment.count(),0);
  assert.equal(await db.businessOutboxEvent.count(),1);
  assert.equal(await db.ordinaryEmailAttempt.count(),0);
  assert.equal(await db.communicationIntentRecord.count(),0);
  assert.equal(await db.workflowServiceMessage.count(),0);
  assert.equal(await db.secureLeadGatewayReceipt.count(),27);
  assert.equal(await db.internalSession.count(),1);
  assert.equal(fs.readFileSync('/var/lib/fai-crm/documents/wp19/fixture.txt','utf8'),'test');
  if (kind==='R') {
    assert.equal(mode.actor,'pg_read_all_data'); assert.equal(mode.ro,'on');
    await assert.rejects(db.$queryRawUnsafe('SELECT id FROM "User" WHERE false FOR SHARE'),
      e=>e.code==='P2010' && ['25006','42501'].includes(e.meta?.code));
    await assert.rejects(db.$executeRawUnsafe('UPDATE "Lead" SET id=id WHERE false'),
      e=>e.code==='P2010' && ['25006','42501'].includes(e.meta?.code));
    for (const [method,path] of [['GET','/settings/integrations/google-calendar/callback'],
        ['POST','/api/integrations/website/leads/v2'],['POST','/settings/account'],['POST','/contract-signing']]) {
      const res = await fetch('http://127.0.0.1:3000'+path,{method,redirect:'manual',signal:AbortSignal.timeout(5000)});
      assert.equal(res.status,423); assert.equal(res.headers.get('x-fai-private-return'),'locked');
    }
  } else {
    assert.equal(mode.ro,'off');
    const res=await fetch('http://127.0.0.1:3000/settings/account',{redirect:'manual'});
    assert([303,307,308].includes(res.status)); assert.equal(new URL(res.headers.get('location'),'http://127.0.0.1:3000').pathname,'/login');
  }
  assert.deepEqual(await readJournal(db,plan),before);
})().then(()=>console.log('PASS')).catch(e=>{console.error('PRIVATE_CHECK', e.code||e.name);process.exitCode=1;})
  .finally(()=>db.$disconnect());
"""
HEALTH = """fetch('http://127.0.0.1:3000/api/health',{signal:AbortSignal.timeout(3000)})
  .then(async r=>{if(!r.ok||!(await r.json()).ok)process.exit(1)}).catch(()=>process.exit(1))"""


def docker(*args):
    return bench.run(['docker', *args]).decode()


def validate_build():
    directory, context = gate.context()
    pins = os.environ
    sp.run([sys.executable, '-B', gate.RECIPE, 'verify', pins['GATE_A_C'], pins['GATE_A_R'],
            pins['GATE_A_SEAL']], check=True)
    receipt = json.loads((directory / gate.RECEIPT).read_bytes())
    need(all(receipt[k] == v for k, v in context.items()), 'RECEIPT_CONTEXT')
    return directory, receipt


def database_quiet(query):
    # No other application session (even idle), prepared transaction or waiting lock.
    need(query(ROOT, """SELECT (SELECT count(*) FROM pg_stat_activity WHERE datname=current_database()
        AND backend_type='client backend' AND pid<>pg_backend_pid())+
        (SELECT count(*) FROM pg_prepared_xacts WHERE database=current_database())+
        (SELECT count(*) FROM pg_locks WHERE NOT granted OR locktype='advisory')""") == b'0', 'WRITER_OR_LOCK')


def mysql_state(cid):
    args = ['docker', 'exec', cid, 'mysql', '--no-defaults', '--socket=/tmp/qualified.sock', '-u', 'root',
            '-NB', 'fai_vnx02_test', '-e']
    tables = bench.run([*args, 'SHOW TABLES']).decode().splitlines()
    need(tables and all(re.fullmatch('[a-zA-Z0-9_]+', t) for t in tables), 'MYSQL_INVENTORY')
    rows = {t: gate.sha(b'\n'.join(sorted(bench.run([*args, 'SELECT * FROM ' + t]).splitlines()))) for t in tables}
    auto = bench.run([*args, "SELECT TABLE_NAME,AUTO_INCREMENT FROM INFORMATION_SCHEMA.TABLES "
                     "WHERE TABLE_SCHEMA='fai_vnx02_test' ORDER BY TABLE_NAME"])
    return gate.sha(json.dumps(rows, sort_keys=True).encode()+b'\0'+auto)


def documents(path):
    names = sorted(p.relative_to(path).as_posix() for p in path.rglob('*'))
    need(names == ['wp19', 'wp19/fixture.txt'] and not (path/'wp19').is_symlink(), 'DOCUMENTS')
    return gate.file_info(path/'wp19/fixture.txt')


def environment(readonly):
    url = 'postgresql://postgres@127.0.0.1:5432/wp19_gate_a?schema=public' + (RO if readonly else '')
    return dict(DATABASE_URL=url, LOCAL_DOCUMENT_STORAGE_ROOT=DOCUMENTS, AUTH_COOKIE_NAME='fai_wp19_test',
                APP_ORIGIN='https://127.0.0.1:13000', INTERNAL_SESSION_MODE='registry', PRIVILEGED_ACCESS_MODE='enforced',
                INTERNAL_ENGAGEMENT_MODE='controlled', PRACTICE_READINESS_MODE='internal', CONTROLLED_INTAKE_MODE='internal',
                LOGIN_THROTTLE_MODE='disabled', SECURITY_HEADERS_MODE='report-only', WEBSITE_LEAD_MODE='disabled',
                PRIVILEGED_STEP_UP_KEY_VERSION='1', COMMERCIAL_LEAD_INBOX_MODE='enforced',
                GOOGLE_CALENDAR_INTEGRATION_MODE='disabled', WORKFLOW_NATIVE_PREPARATION_MODE='disabled',
                WORKFLOW_SERVICE_EXECUTION_MODE='disabled', WORKFLOW_MARKETING_WITHDRAWAL_MODE='disabled',
                FEATURE_INTEGRATIONS_ENABLED='false', FEATURE_AI_WORKER_ENABLED='false', FEATURE_AI_DISPATCH_ENABLED='false',
                FEATURE_AI_EGRESS_ENABLED='false', AI_EXTERNAL_PROVIDERS_ENABLED='false', AI_ORCHESTRATOR_WORKER_ENABLED='0',
                AI_PROVIDER='mock', TZ='UTC')


def launch(pg, image, kind, docs, plan, n, run):
    env = environment(kind == 'R')
    # Only the two synthetic values generated earlier in this same job are inherited.
    need(all(os.environ.get(k) for k in ('AUTH_SECRET','PRIVILEGED_STEP_UP_SECRET')), 'TEST_ONLY')
    args = [v for k, val in env.items() for v in ['-e', k+'='+val]]
    name = 'wp19-cycle-' + secrets.token_hex(8)
    cid = docker('run','--pull=never','--name',name,'--label','fai.synthetic=wp19-'+run,
                 '--network=container:'+pg,'--read-only','--tmpfs','/tmp:rw,exec,mode=1777',
                 '--mount','type=bind,source='+str(docs)+',target='+DOCUMENTS+',readonly', '-d',
                 '-e','AUTH_SECRET','-e','PRIVILEGED_STEP_UP_SECRET',*args,'--entrypoint','node',image,
                 'node_modules/next/dist/bin/next','start','-H','127.0.0.1')
    need(re.fullmatch('[a-f0-9]{64}',cid), 'CONTAINER')
    try:
        # Never inspect or log secrets. Read back the live identity before and after the probes.
        fmt = '{{.Id}} {{.Image}} {{.HostConfig.NetworkMode}} {{.HostConfig.ReadonlyRootfs}} {{.State.Running}}'
        expected = f'{cid} {image} container:{pg} true true'
        need(docker('inspect','-f',fmt,cid) == expected, 'INSTANCE')
        for _ in range(60):
            if sp.run(['docker','exec',cid,'node','-e',HEALTH],capture_output=True,timeout=10).returncode == 0:
                break
            need(docker('inspect','-f',fmt,cid) == expected, 'START_FAILURE')
            time.sleep(1)
        else:
            raise RuntimeError('START_TIMEOUT')
        need(docker('exec',cid,'node','--import','tsx','-e',PROBE,plan,str(n),kind)=='PASS', 'READBACK')
        need(docker('inspect','-f',fmt,cid) == expected, 'INSTANCE_CHANGED')
        return dict(role=kind, id=cid, image=image)
    finally:
        # A lost stop reply cannot cause a second stop or the start of another writer.
        stop_once(cid)


def stop_once(cid):
    try:
        result = sp.run(['docker','stop','--timeout','15',cid],capture_output=True,timeout=40)
        acknowledged = result.returncode == 0 and result.stdout.decode().strip() == cid
    except sp.TimeoutExpired:
        acknowledged = False
    need(docker('inspect','-f','{{.State.Running}} {{.State.Pid}}',cid)=='false 0', 'UNCERTAIN_STOP')
    need(acknowledged, 'LOST_STOP_REPLY')


def validate_cycles(rows, c, r):
    need([v['projected'] for v in rows] == [0,5,24], 'MILESTONES')
    ids = set()
    for v in rows:
        need([(i['role'],i['image']) for i in v['instances']] == [('C',c),('R',r),('C',c)], 'ORDER')
        need(all(re.fullmatch('[a-f0-9]{64}', i['id']) for i in v['instances']), 'CONTAINER_ID')
        ids.update(i['id'] for i in v['instances'])
        need(len(v['states']) == 4 and all(s == v['states'][0] for s in v['states']), 'STATE_CHANGED')
    need(len(ids)==9 and c!=r, 'RESTART_REQUIRED')


@contextlib.contextmanager
def suspended(writer, c, pg):
    """The child is disconnected and waiting for a single explicit instruction."""
    if not writer:
        yield lambda: None
        return
    name, process = writer
    need(re.fullmatch('wp19-synthetic-[a-f0-9]{16}', name) and process.poll() is None, 'WRITER_NAME')
    ident = docker('inspect','-f','{{.Id}}',name)
    need(re.fullmatch('[a-f0-9]{64}',ident), 'WRITER_ID')
    fmt = '{{.Id}} {{.Name}} {{.Image}} {{.HostConfig.NetworkMode}} {{.State.Running}} {{.State.Paused}}'
    expected = f'{ident} /{name} {c} container:{pg} true '
    def confirm(state='true'):
        need(docker('inspect','-f',fmt,ident)==expected+state, 'WRITER_FENCE')
    confirm('false')
    docker('pause',ident)
    try:
        confirm()
        yield confirm
        confirm()
    except BaseException:
        # Never leave the parent in Popen.__exit__ waiting forever for a frozen child.
        # ABORT and EOF are queued before thaw. The stopped child can only acknowledge
        # cancellation and exit, never resume intake or receive CONTINUE.
        confirm()
        process.stdin.write(b'ABORT\n')
        process.stdin.close()
        docker('unpause',ident)
        need(process.wait(timeout=45)==75 and process.stdout.readline().strip()==b'ABORTED', 'UNCERTAIN_ABORT')
        print('STOP private checkpoint, writer aborted before continuation',flush=True)
        raise
    docker('unpause',ident)
    confirm('false')


def run_cycle(directory, docs, run, c, r, rows, pg, sql, plan, n, writer):
    def query(db, text):
        return bench.run(['docker','exec','-i',pg,'psql','-XAtq','-v','ON_ERROR_STOP=1','-U',
                          'postgres','-h','/tmp',db],text.encode())
    with suspended(writer,c,pg) as check_writer:
        def capture():
            check_writer()
            database_quiet(query)
            return dict(pg=bench.pg_inventory(query, ROOT), mysql=mysql_state(sql), documents=documents(docs))
        states = [capture()]
        instances = []
        for role, image in [('C',c),('R',r),('C',c)]:
            print('CHECK physical',n,role,len(instances)+1,flush=True)
            instances.append(launch(pg,image,role,docs,plan,n,run))
            states.append(capture())
            need(states[-1]==states[0], 'STATE_DRIFT_'+role)
        row = dict(projected=n,states=states,instances=instances)
        rows.append(row)
        gate.seal(directory / f'gate-a-checkpoint-{n}.json',row)
    print('PASS physical C/R/C',n,states[0]['pg'],flush=True)


def main():
    directory, receipt = validate_build()
    c, r = receipt['candidate']['id'], receipt['privateReturn']['id']
    bench.CRM = c
    bench.PG, bench.SQL, bench.PHP = [docker('image','inspect','-f','{{.Id}}',ref)
                                      for ref in [gate.POSTGRES,gate.MYSQL,gate.WP]]
    rows = []
    with tempfile.TemporaryDirectory(dir=os.environ['RUNNER_TEMP']) as root:
        docs = Path(root)/'documents'
        (docs/'wp19').mkdir(parents=True)
        (docs/'wp19/fixture.txt').write_bytes(b'test')
        for f in [docs, docs/'wp19', docs/'wp19/fixture.txt']:
            f.chmod(0o755 if f.is_dir() else 0o444)
        backup = (docs/'wp19/fixture.txt').read_bytes()

        bench.bench(lambda pg,sql,plan,n,writer: run_cycle(
            directory,docs,receipt['run'],c,r,rows,pg,sql,plan,n,writer))
        validate_cycles(rows,c,r)
        restored = Path(root)/'restored'
        (restored/'wp19').mkdir(parents=True)
        (restored/'wp19/fixture.txt').write_bytes(backup)
        need(documents(restored) == documents(docs), 'RESTORE_DOCUMENT')
    gate.seal(directory/'gate-a-qualified.json',dict(protocol='WP19_SYNTHETIC_PHYSICAL_RETURN_V1',
              buildSha256=os.environ['GATE_A_SEAL'], head=receipt['source']['head'], run=receipt['run'],
              attempt=receipt['attempt'], checkpoints=rows, synthetic=True, productionAdmitted=False,
              liveWordPress=False, licensedTaskInCI=False, status='PASS'))


if __name__ == '__main__':
    main()
