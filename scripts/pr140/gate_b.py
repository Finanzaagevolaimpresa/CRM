"""Build the two WP19 images from the same verified PR140 source. No registry upload or release."""
import io
import json
import os
from pathlib import Path
import subprocess as sp
import sys
import tarfile
import tempfile

import gate_a as gate
from gate_a import git, blob, need, sha
sys.path.insert(0,str(Path(__file__).resolve().parents[2]/'tests/wp19'))
import operational_cycle as flow
import operational_ddl
import migration as ddl
import return_ci as old
import bench

BASE = '291d5d30f6c21cade5ee85b44a97f88248a70141'
SCOPE = 'ops/wordpress-intake/wp19/'
C = 'scripts/pr140/GateB.Dockerfile'
R = 'scripts/pr140/GateBReturn.Dockerfile'
SOURCES = [SCOPE+x for x in (ddl.NAME+'/migration.sql', 'operational-journal.ts', 'journal.ts',
                             'admission.prisma','catalog.sql','private.mjs','finite.ts')] + ['src/lib/lead-projection.ts']
RECIPES = {C:'193f2b6e80e46a76fbcf6a86fbb0e437dfbf2f228144acf5802c3815e3a5207a',
           R:'1a2147d0f16f62878f3ea245a653c8b0243996cdc7ca9e1b434c9812298449f1'}
ARCHIVE = 'gate-b-images.tar.gz'


def derive(head, tmp):
    need(git('rev-parse','HEAD')==head and git('rev-parse',BASE+'^{tree}')==
         'fd79126b79823fabf02ba67088acc49f236e3125','SOURCE')
    git('merge-base','--is-ancestor',BASE,head)
    need(not git('diff','--name-only',BASE,head,'--','prisma','package.json','package-lock.json'),'PREFIX79')
    need(ddl.verified_fragment()==blob(head,SOURCES[0]),'DDL')
    need(blob(head,SCOPE+'catalog.sql').decode().strip()==ddl.CATALOG,'CATALOG')
    need(sha(blob(head,SCOPE+'admission.prisma'))=='5ea627c0486699a79559a9027bd21ef8ec74a0c3e80cfc645be28d5cb4094da2','PRISMA')
    for f in RECIPES:
        need(sha(blob(head,f))==RECIPES[f],'RECIPE')
    # Preserve the exact controller-independent reader and containment policy in a derived Git tree.
    env=dict(os.environ,GIT_INDEX_FILE=str(tmp/'return-index'))
    git('read-tree',head,env=env)
    oid=git('rev-parse',head+':'+R)
    git('update-index','--cacheinfo','100644,'+oid+','+gate.DOCKERFILE,env=env)
    tree=git('write-tree',env=env)
    need(git('diff','--name-only',head,tree)==gate.DOCKERFILE,'RETURN_CHANGE')
    for who in ('AUTHOR','COMMITTER'):
        for name,value in [('NAME','FAI CI'),('EMAIL','gate-b@example.invalid'),('DATE','2026-12-29T00:00:00Z')]:
            env['GIT_'+who+'_'+name]=value
    commit=git('-c','commit.gpgSign=false','commit-tree',tree,'-p',head,env=env,
               input=b'PR277 private preservation entrypoint\n')
    return dict(head=head,tree=git('rev-parse',head+'^{tree}'),returnCommit=commit,returnTree=tree,
                sourcePins={f:sha(blob(head,f)) for f in SOURCES+[C,R,SCOPE+'migration.py','scripts/pr140/gate_b.py']},
                ddlSha256=ddl.SQL_SHA,reference=ddl.REF_SHA,prefix=ddl.PREFIX,
                schemaSha256=sha(blob(head,'prisma/schema.prisma')+blob(head,SCOPE+'admission.prisma')))


def assemble(files):
    stream=io.BytesIO()
    with tarfile.open(fileobj=stream,mode='w') as archive:
        for path, data in files.items():
            obj=tarfile.TarInfo(path)
            obj.size=len(data)
            obj.mode=0o644
            archive.addfile(obj,io.BytesIO(data))
    return stream.getvalue()


def build(src,role,base_tag,base):
    frozen=src['head']
    recipe,rev,tree,tag=(
        (C,frozen,src['tree'],'fai-crm:pr277-c-'+frozen) if role=='candidate' else
        (R,src['returnCommit'],src['returnTree'],'fai-crm:pr277-r-'+src['returnCommit']))
    need(old.docker('image','inspect','--format','{{.Id}}',base_tag)==base['id'],'BASE_IMAGE')
    files={f:blob(frozen,f) for f in [recipe]+(SOURCES if recipe==C else [])}
    context=assemble(files)
    cmd=['docker','build','--platform','linux/amd64','--network=none','--pull=false','--provenance=false',
         '--sbom=false','--build-arg','QUALIFIED_BASE='+base_tag,'--build-arg','SOURCE_COMMIT='+rev,
         '--build-arg','SOURCE_TREE='+tree,'-t',tag,'-f',recipe]
    if recipe==C:
        cmd+=['--build-arg','DDL_SHA='+ddl.SQL_SHA]
    sp.run([*cmd,'-'],input=context,check=True,timeout=420)
    image=gate.image(old.docker('image','inspect','--format','{{.Id}}',tag),rev,tree)
    need(base['layers']==image['layers'][:len(base['layers'])] and base['id']!=image['id'],'LAYER_CHAIN')
    return tag,dict(**image,contextSha256=sha(context))


def verify_pair(c,r,schema):
    for image in (c,r):
        cmd=['docker','run','--rm','--network=none','--pull=never','--read-only','--entrypoint','sha256sum',
             image['id'],'/app/prisma/schema.prisma','/app/prisma/migrations/'+ddl.NAME+'/migration.sql']
        need([l.split()[0] for l in bench.run(cmd).decode().splitlines()]==[schema,ddl.SQL_SHA],'PACKAGED_SCHEMA')
        closed=sp.run(['docker','run','--rm','--network=none','--pull=never','--read-only',
                       '--tmpfs','/tmp:rw,mode=1777','--entrypoint','node','-e','VNX01_LEAD_INTAKE_CONSUMER_ENABLED=1',
                       image['id'],'--import','tsx','scripts/vnx01-lead-intake-consumer.ts'],
                       capture_output=True,timeout=30)
        need(closed.returncode==78 and not closed.stdout and closed.stderr==b'WP19_ORDINARY_INTAKE_HELD',
             'ORDINARY_CONSUMER')
    need(c['id']!=r['id'] and c['layers']==r['layers'],'SAME_APPLICATION')
    cmd=json.loads(old.docker('image','inspect','--format','{{json .Config.Entrypoint}}',r['id']))
    need(cmd==['node','--import','tsx','/app/'+SCOPE+'private.mjs'],'ENTRYPOINT')


def main():
    directory, parent = old.validate_build()
    head = parent['source']['head']
    need(head==os.environ['GATE_A_HEAD'],'BINDING')
    with tempfile.TemporaryDirectory(dir=os.environ['RUNNER_TEMP']) as scratch:
        tmp=Path(scratch)
        src=derive(head,tmp)
        ctag,c=build(src,'candidate','fai-crm:r05-candidate-'+head,parent['candidate'])
        rtag,r=build(src,'conservative',ctag,c)
        verify_pair(c,r,src['schemaSha256'])
        paths=directory/ARCHIVE
        with paths.open('xb') as f,sp.Popen(['docker','save',ctag,rtag],stdout=sp.PIPE) as saved:
            sp.run(['gzip','-1'],stdin=saved.stdout,stdout=f,check=True,timeout=300)
            need(saved.wait(timeout=30)==0,'SAVE')
        receipt=dict(protocol='PR277_GATE_B_V1',source=src,run=parent['run'],attempt=parent['attempt'],
                     candidate=c,privateReturn=r,baseImage=parent['candidate']['id'],archive=gate.file_info(paths),
                     distribution=gate.archive_images(paths,{ctag:c,rtag:r}),synthetic=True,productionAdmitted=False)
        seal=gate.seal(directory/'gate-b-build.json',receipt)
        need(gate.file_info(paths)==receipt['archive'],'ARCHIVE_CHANGED')
        sp.run(['docker','load','-i',str(paths)],check=True,timeout=260)
        for tag,i in [(ctag,c),(rtag,r)]:
            need(old.docker('image','inspect','-f','{{.Id}}',tag)==i['id'],'LOAD')
        verify_pair(c,r,src['schemaSha256'])
        bench.CRM=parent['candidate']['id']
        bench.PG,bench.SQL,bench.PHP=[old.docker('image','inspect','-f','{{.Id}}',ref)
                                    for ref in [gate.POSTGRES,gate.MYSQL,gate.WP]]
        operational_ddl.check_engine()
        with bench.database(bench.PG,'postgres',bench.PG_INIT) as pg, \
                bench.database(bench.PG,'postgres',bench.PG_INIT) as ref:
            operational_ddl.populated(pg,ref)
        rows=flow.exercise(c['id'],r['id'],False,tmp)
        need(gate.file_info(paths)==receipt['archive'] and git('rev-parse','HEAD')==head,'DRIFT')
        gate.seal(directory/'gate-b-qualified.json',dict(head=head,tree=src['tree'],synthetic=True,build=seal,
                  checkpoints=rows,ddl=ddl.SQL_SHA,productionAdmitted=False,licensedTaskInCI=False))


if __name__=='__main__':
    main()
