"""Network-disconnected 79 -> 80 and C/private/C. Image and scope proofs never authorize production."""
import os
import json
from pathlib import Path
import re
import secrets
import sys
import subprocess as sp
import tempfile
import time
import bench
from bench import bind, require, run
import migration as ddl
import return_ci as old
from operational_ddl import psql, inventory, check_engine

HERE = 'ops/wordpress-intake/wp19'
LOCAL_C = 'sha256:26531979a944753f29440644b7dc9ad23b879615ac3f2558613e35543ff1b2c7'
docker = old.docker
DB = 'fai_crm'


def digest(obj):
    return ddl.sha(json.dumps(obj, ensure_ascii=False, separators=(',', ':')).encode())


def settings(role):
    env = old.environment(role == 'R')
    url = env['DATABASE_URL'].replace('wp19_gate_a', DB)
    if role == 'R':
        return dict(DATABASE_URL=url)
    env.update(DATABASE_URL=url)
    return env


def read(pg, text):
    return psql(pg, DB, text).decode()


def private_snapshot(pg, pins, plan, n, admission):
    rows = lambda query: [json.loads(x) for x in read(pg, query).splitlines()]
    migrated = rows('SELECT json_build_array(migration_name,checksum) FROM "_prisma_migrations" ORDER BY migration_name COLLATE "C"')
    allowed = rows("""SELECT json_build_array(submission,plan,digest,payload)
        FROM "Wp19RecoveryAdmission" ORDER BY submission COLLATE "C" """)
    journal = rows("""SELECT json_build_array(e."keyDigest",e."recordHash",r.id,e.state,l.state,l."leadId")
        FROM "BusinessInboxEvent" e LEFT JOIN "SecureLeadGatewayReceipt" r ON r."inboxEventId"=e.id
        LEFT JOIN "LeadProjectionLedger" l ON l."inboxEventId"=e.id
        WHERE e."envelopeJson"::jsonb #>> '{source,formCode}'='WP19RECOVERY' ORDER BY e."keyDigest" COLLATE "C" """)
    expected = 0 if n < 0 else 24
    require(len(migrated)==80 and len(journal)==len(allowed)==expected
            and sum(r[3]=='PROCESSED' for r in journal)==max(n,0), 'JOURNAL')
    if expected:
        require(digest(allowed)==admission, 'BATCH_CHANGED')
    return dict(protocol='WP19_PRIVATE_V1', stage='BEFORE_RELEASE', database=DB, target=digest('synthetic'),
                catalog=pins.after, ddl=ddl.SQL_SHA, attempt=pins.attempt, cluster=pins.cluster,
                oid=pins.database_oid, issuer=pins.issuer, plan=plan, admission=admission,
                phase='ADMITTED' if expected else 'EMPTY', review=digest('disconnected-only'),
                manifest=digest([pins.attempt,'fixture']), source=digest(plan),
                ledger=digest(dict(migrated)), preserved=digest(journal))


class Cycle:
    def __init__(self, path, candidate, standby, local):
        self.dir = path
        self.docs = path / 'documents'
        (self.docs / 'wp19').mkdir(parents=True)
        (self.docs / 'wp19/fixture.txt').write_bytes(b'test')
        self.c, self.r, self.local = candidate, standby, local
        self.rows = []
        self.pin = secrets.token_hex(32)
        self.m = None

    def mounts(self):
        return bind(HERE,'/app/'+HERE) if self.local else []

    def clone(self, pg):
        self.pg = pg
        require(docker('inspect','--format','{{.HostConfig.NetworkMode}}',pg)=='none','PG_SCOPE')
        docker('exec',pg,'createdb','-U','postgres','-h','/tmp','-T','wp19_gate_a',DB)
        read(pg, "COMMENT ON DATABASE fai_crm IS 'FAI_CRM_EPHEMERAL_TEST_ONLY_V1';")
        self.before = read(pg, ddl.CATALOG)
        require(read(pg, ddl.LEDGER)==ddl.PREFIX, 'CHECKSUM_PREFIX')

    def apply(self, pg):
        require(pg==self.pg and self.m and len(self.m)==24,'FIXTURE_SCOPE')
        self.admission = digest(sorted([[r[x] for x in ('submission','plan','digest','payload')] for r in self.m]))
        reference = psql(pg,'wp19_gate_a',ddl.CATALOG).decode()
        self.pins = ddl.Pins(*read(pg,ddl.INSTANCE).split('|'),self.pin,self.before,reference)
        q = lambda sql: psql(pg,DB,sql)
        require(q('SELECT count(*) FROM "SecureLeadGatewayReceipt"')==b'3', 'SEED_RECEIPTS')
        before = inventory(q)
        require(before == inventory(q), 'UNSTABLE')
        q(ddl.transaction(self.pins))
        require(inventory(q,True)==before and read(pg,ddl.CATALOG)==reference, 'POPULATED_DDL')
        proof = private_snapshot(pg,self.pins,self.m[0]['plan'],-1,self.admission)
        self.private(pg,proof,'noeffects')
        for k in ('target','cluster','attempt','catalog','ledger','ddl'):
            self.private(pg,dict(proof,**{k:'0'*64}),'denied-'+k,deny=True)
        require(inventory(q,True)==before, 'PRIVATE_DRIFT')
        print('PASS private return after commit before admission + 6 denials',flush=True)

    def private(self, pg, proof, checkpoint, deny=False):
        file = self.dir / (checkpoint+'.json')
        raw = json.dumps(proof,sort_keys=True,separators=(',',':')).encode()
        with file.open('xb') as f:
            f.write(raw)
        file.chmod(0o444)
        args = ['-e','DATABASE_URL='+settings('R')['DATABASE_URL'],
                '-e','WP19_RETURN_SHA256='+ddl.sha(raw),'-e','WP19_ATTEMPT='+self.pin,
                '-e','WP19_TARGET_SHA256='+digest('synthetic'),
                '--mount','type=bind,source='+str(file)+',target=/run/wp19/return.json,readonly']
        node = ['node','--import','tsx','/app/'+HERE+'/private.mjs']
        cmd = ['docker','run','--pull=never','--network=container:'+pg,'--read-only','--tmpfs','/tmp:rw,mode=1777',
               '-i',*self.mounts(),*args]
        if self.local:
            cmd.extend(['--entrypoint','node'])
        if deny:
            check = sp.run([*cmd,'--rm',self.r,*(node[1:] if self.local else []),'verify'],
                           capture_output=True,timeout=35)
            require(check.returncode==78 and check.stderr.strip().endswith(b'WP19_PRIVATE_DENIED'), 'UNSAFE_'+checkpoint)
            return
        cid = run([*cmd,'-d',self.r,*(node[1:] if self.local else [])]).decode()
        require(bool(re.fullmatch('[a-f0-9]{64}',cid)), 'CID')
        try:
            fmt='{{.Id}} {{.Image}} {{.HostConfig.NetworkMode}} {{.HostConfig.ReadonlyRootfs}} {{.State.Running}}'
            expected=f'{cid} {self.r} container:{pg} true true'
            require(docker('inspect','-f',fmt,cid)==expected, 'PRIVATE_INSTANCE')
            for _ in range(32):
                log = docker('logs',cid)
                if log=='WP19_PRIVATE_READY':
                    break
                require(docker('inspect','-f',fmt,cid)==expected,'PRIVATE_START')
                time.sleep(0.5)
            else:
                raise RuntimeError('PRIVATE_TIMEOUT')
            require(docker('exec',cid,*node,'verify')=='WP19_PRIVATE_OK','PRIVATE_RECHECK')
            require(docker('inspect','-f',fmt,cid)==expected, 'PRIVATE_DRIFT')
            require(docker('exec',cid,'node','-e',
                 "fetch('http://127.0.0.1:3000/api/health').then(()=>process.exit(1)).catch(e=>{if(e.cause.code!=='ECONNREFUSED')process.exit(2)})")=='','NO_LISTENER')
            return cid
        finally:
            if docker('inspect','-f','{{.State.Running}}',cid)=='true':
                old.stop_once(cid)
                require(docker('inspect','-f','{{.State.ExitCode}} {{.State.OOMKilled}}',cid)=='0 false',
                        'PRIVATE_ABNORMAL_EXIT')
                print('PASS private exit 0', checkpoint, flush=True)
            else:
                require(docker('inspect','-f','{{.State.Pid}}',cid)=='0','PRIVATE_STATE_LOST')
                raise RuntimeError('PRIVATE_EARLY_EXIT')

    def candidate(self, pg):
        env=settings('C')
        args=[item for k,v in env.items() for item in ('-e',k+'='+v)]
        cid=docker('run','--pull=never','--network=container:'+pg,'--read-only','--tmpfs','/tmp:rw,mode=1777',
                   '--mount','type=bind,source='+str(self.docs)+',target='+old.DOCUMENTS+',readonly','-d',
                   *args,'-e','AUTH_SECRET','-e','PRIVILEGED_STEP_UP_SECRET','--entrypoint','node',self.c,
                   'node_modules/next/dist/bin/next','start','-H','127.0.0.1')
        require(bool(re.fullmatch('[a-f0-9]{64}',cid)), 'CID')
        try:
            fmt='{{.Id}} {{.Image}} {{.HostConfig.NetworkMode}} {{.HostConfig.ReadonlyRootfs}} {{.State.Running}}'
            expected=f'{cid} {self.c} container:{pg} true true'
            for _ in range(45):
                require(docker('inspect','-f',fmt,cid)==expected, 'C_STATE')
                if sp.run(['docker','exec',cid,'node','-e',old.HEALTH],capture_output=True,timeout=8).returncode==0:
                    break
                time.sleep(0.5)
            else:
                raise RuntimeError('C_TIMEOUT')
            script="""fetch('http://127.0.0.1:3000/settings/account',{redirect:'manual'}).then(r=>{
              if (![303,307,308].includes(r.status)||new URL(r.headers.get('location'),'http://127.0.0.1').pathname!='/login')
                process.exit(1)})"""
            docker('exec',cid,'node','-e',script)
            require(docker('inspect','-f',fmt,cid)==expected,'C_ID')
            return cid
        finally:
            old.stop_once(cid)
            require(docker('inspect','-f','{{.State.ExitCode}} {{.State.OOMKilled}}',cid) in ('0 false','143 false'),
                    'C_ABNORMAL_EXIT')

    def checkpoint(self,pg,sql,plan,n,writer):
        def capture():
            require(read(pg,"""SELECT count(*) FROM pg_stat_activity WHERE datname=current_database()
                               AND pid<>pg_backend_pid()""")=='0','NOT_QUIET')
            return dict(pg=inventory(lambda stmt:psql(pg,DB,stmt)), mysql=old.mysql_state(sql),
                        docs=old.documents(self.docs))
        with old.suspended(writer,self.c,pg) as check_writer:
            proof=private_snapshot(pg,self.pins,plan,n,self.admission)
            states=[capture()]
            instances=[]
            for kind,image in [('C',self.c),('R',self.r),('C',self.c)]:
                check_writer()
                cid=self.candidate(pg) if kind=='C' else self.private(pg,proof,'projected-'+str(n))
                check_writer()
                instances.append(dict(role=kind,image=image,id=cid))
                states.append(capture())
                require(states[-1]==states[0],'PRESERVATION_'+kind)
                print('PASS physical checkpoint', n, kind, flush=True)
            self.rows.append(dict(projected=n,states=states,instances=instances))


def exercise(c, r, local, path):
    check_engine()
    require(local or c!=r,'IMAGES')
    for image in (c,r):
        require(docker('image','inspect','--format','{{.Id}}',image)==image, 'IMAGE')
    bootstrap = bench.CRM
    bench.CRM=c
    for name in ('AUTH_SECRET','PRIVILEGED_STEP_UP_SECRET'):
        os.environ[name]=secrets.token_hex(32)
    runner=Cycle(path,c,r,local)
    runner.prefix_image = bootstrap
    try:
        bench.bench(runner.checkpoint,runner)
    finally:
        bench.CRM = bootstrap
    require([v['projected'] for v in runner.rows]==[0,5,24],'MILESTONES')
    if not local:
        old.validate_cycles(runner.rows,c,r)
    print('PASS disconnected rehearsal', 'local development only' if local else 'sealed image pair',flush=True)
    return runner.rows


if __name__=='__main__':
    require(len(sys.argv)==1 or sys.argv[1:2]==['--wpforms-archive'],'DEVELOPMENT_ONLY')
    with tempfile.TemporaryDirectory() as tmp:
        exercise(LOCAL_C,LOCAL_C,True,Path(tmp))
