"""Exercise the actual build reader and transition barriers without contacting an engine."""
from copy import deepcopy
import io
import json
from pathlib import Path
import subprocess as sp
import tarfile
import tempfile
import unittest
from unittest.mock import Mock, patch

import return_ci as run

gate = run.gate
C, R = ['sha256:' + s * 64 for s in 'ab']


def metadata(head, image):
    return {'Id': image, 'Os': 'linux', 'Architecture': 'amd64',
            'Config': {'Labels': {'org.opencontainers.image.revision': head,
                                  'it.finanzaagevolaimpresa.source-tree': 'e'*40}},
            'RootFS': {'Layers': [C]}}


class Build(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.head = gate.git('rev-parse', 'HEAD')
        with tempfile.TemporaryDirectory() as tmp:
            cls.src = gate.derive(cls.head, Path(tmp))

    def test_derivation(self):
        with tempfile.TemporaryDirectory() as tmp:
            self.assertEqual(self.src, gate.derive(self.head, Path(tmp)))
        self.assertEqual(gate.git('rev-parse', self.src['returnCommit'] + '^'), gate.BASE)
        self.assertEqual(self.src['returnTree'], '26d6d3b4ba5a1de8e1b726fd22bb524652ff7682')
        self.assertEqual(self.src['recipeSha256'], gate.sha(gate.blob(self.head, gate.RECIPE)))
        self.assertIn(b'pg_read_all_data', gate.blob(self.src['returnCommit'], 'src/instrumentation.ts'))
        self.assertIn(b'status: 423', gate.blob(self.src['returnCommit'], 'src/middleware.ts'))
        self.assertEqual(set(self.src['admittedBlobs']),
                         set(gate.inputs(gate.blob(self.head, gate.INVENTORY))) |
                         {'src/middleware.ts', 'src/instrumentation.ts', 'src/app/layout.tsx'})
        private = gate.blob(self.src['returnCommit'], 'src/app/layout.tsx')
        public = gate.blob(self.head, 'src/app/layout.tsx')
        for component in (b'getInternalNotificationCount(session)', b'<LiveNotifications '):
            self.assertIn(component, public)
            self.assertNotIn(component, private)
        for reader in (b'getSession()', b'getEffectivePermissions(session)', b'{children}'):
            self.assertIn(reader, private)
        self.assertIn(b'data-fai-private-return="readonly"',private)
        self.assertNotIn(b'data-fai-private-return', public)
        self.assertEqual(gate.blob(self.src['returnCommit'],'src/lib/internal-session-registry.ts'),
                         gate.blob(gate.BASE,'src/lib/internal-session-registry.ts'))

    def test_provenance_and_guard_required(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            with self.assertRaisesRegex(ValueError, 'HEAD'):
                gate.derive('0'*40, root)
            for key, value, reason in [('TREE', '0'*40, 'BASE'), ('SQL', '0'*64, 'DDL'),
                                       ('PRIVATE', '', 'PRIVATE_TREE'), ('READONLY', '', 'PRIVATE_TREE')]:
                with self.subTest(key), patch.object(gate, key, value), self.assertRaisesRegex(ValueError, reason):
                    gate.derive(self.head, root)
            raw = gate.blob(self.head, gate.INVENTORY)
            with self.assertRaisesRegex(ValueError, 'INVENTORY'):
                gate.inputs(raw[:-1])
            selected = gate.inputs(raw)
            selected['src/lib/lead-event-contract.ts'] = '0'*40
            with patch.object(gate, 'inputs', return_value=selected):
                with self.assertRaisesRegex(ValueError, 'SOURCE_PIN'):
                    gate.derive(self.head, root)

    def test_incompatible_receipts(self):
        original = dict(protocol=gate.TYPE, privateOnly=True, productionAdmitted=False,
                        run='123', attempt='1', source=self.src, candidate={'id': C}, privateReturn={'id': R})
        gate.validate(original, original)
        for key in ['base','baseTree','head','tree','returnTree','returnCommit','admittedBlobs',
                    'prefix','ddlSha256','inputsSha256','diffSha256','lockSha256','recipeSha256','dockerfileSha256']:
            bad = deepcopy(original)
            bad['source'][key] = 'invalid'
            with self.subTest(key), self.assertRaises(ValueError):
                gate.validate(bad, original)
        for override in [dict(protocol='PR140_RELEASE_R05'), dict(productionAdmitted=True), dict(privateOnly=False),
                         dict(run='124'), dict(attempt='2'), dict(privateReturn={'id': C})]:
            with self.subTest(override), self.assertRaises(ValueError):
                gate.validate({**original, **override}, original)

    def test_loaded_image(self):
        info = metadata(self.head, C)
        with patch.object(gate, 'cmd', return_value=json.dumps([info])):
            self.assertEqual(gate.image(C, self.head, 'e'*40)['id'], C)
            for args in [(R,self.head,'e'*40), (C,self.head,'f'*40), (C,gate.BASE,'e'*40)]:
                with self.assertRaisesRegex(ValueError, 'IMAGE_SOURCE'):
                    gate.image(*args)

    def test_file_tampering(self):
        with tempfile.TemporaryDirectory() as tmp:
            path, receipt = Path(tmp)/gate.ARCHIVE, Path(tmp)/gate.RECEIPT
            with self.assertRaisesRegex(ValueError, 'REGULAR_ONLY'):
                gate.authenticate(receipt, '0'*64, {})
            path.write_bytes(b'abcdefgh')
            row = dict(protocol=gate.TYPE, privateOnly=True, productionAdmitted=False, source=self.src,
                       candidate={'id': C}, privateReturn={'id': R}, archive=gate.file_info(path))
            pin = gate.seal(receipt,row)
            gate.authenticate(receipt,pin,row)
            for data in [b'abcdEfgh', b'abc']:
                path.write_bytes(data)
                with self.assertRaisesRegex(ValueError, 'BUILD_RECEIPT'):
                    gate.authenticate(receipt, pin, dict(row, archive=gate.file_info(path)))
            receipt.write_bytes(b'{}')
            with self.assertRaisesRegex(ValueError, 'BUILD_SEAL'):
                gate.authenticate(receipt, pin, row)

    def test_saved_config_and_layers(self):
        def put(t, name, data):
            entry = tarfile.TarInfo(name)
            entry.size = len(data)
            t.addfile(entry, io.BytesIO(data))
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp)/gate.ARCHIVE
            rows = []
            with tarfile.open(path,'w:gz') as t:
                put(t, 'layer', b'fixture')
                for prefix, ref in [('r05-candidate-', self.head), ('gate-a-private-', self.src['returnCommit'])]:
                    raw = json.dumps(dict(config=metadata(ref,C)['Config'], architecture='amd64', os='linux',
                                          rootfs=dict(diff_ids=[C]))).encode()
                    name = 'blobs/sha256/' + gate.sha(raw)
                    put(t, name, raw)
                    rows.append(dict(Config=name, Layers=['layer'], RepoTags=['fai-crm:'+prefix+ref]))
                put(t, 'manifest.json', json.dumps(rows).encode())
            c, r = dict(id=C,layers=[C]), dict(id=R,layers=[C])
            self.assertEqual(len(gate.distribution(path,self.src,c,r)),2)
            with self.assertRaisesRegex(ValueError, 'SAVED_IMAGE'):
                gate.distribution(path,self.src,c,dict(r,layers=[R]))


class Transition(unittest.TestCase):
    def test_lost_stop_requires_persistent_state(self):
        for state, error in [('true 21','UNCERTAIN_STOP'), ('false 0','LOST_STOP_REPLY')]:
            with patch.object(run.sp,'run',side_effect=sp.TimeoutExpired('stop',40)) as once, \
                    patch.object(run,'docker',return_value=state) as inspect:
                with self.assertRaisesRegex(ValueError,error):
                    run.stop_once('1'*64)
                once.assert_called_once()
                inspect.assert_called_once()

    def test_exact_stop_acknowledgement(self):
        cid = 'c'*64
        for prefix in [b'',b'Flag --time has been deprecated, use --timeout instead\n',b'other\n']:
            result = sp.CompletedProcess([],0,stdout=prefix+cid.encode()+b'\n')
            with patch.object(run.sp,'run',return_value=result) as once, \
                    patch.object(run,'docker',return_value='false 0'):
                if prefix:
                    with self.assertRaisesRegex(ValueError,'LOST_STOP_REPLY'):
                        run.stop_once(cid)
                else:
                    run.stop_once(cid)
                self.assertEqual(once.call_args.args[0],['docker','stop','--timeout','15',cid])
                once.assert_called_once()

    def test_abort_before_thaw(self):
        name='wp19-synthetic-'+'d'*16
        cid='1'*64
        pg='2'*64
        state=[False]
        p=Mock()
        p.poll.return_value=None
        p.wait.return_value=75
        p.stdout.readline.return_value=b'ABORTED\n'
        def engine(*args):
            if args[0]=='inspect':
                if args[-1]==name:return cid
                self.assertEqual(args[-1],cid)
                return f'{cid} /{name} {C} container:{pg} true '+str(state[0]).lower()
            self.assertEqual(args[-1],cid)
            if args[0]=='pause':
                state[0]=True
            elif args[0]=='unpause':
                p.stdin.write.assert_called_once_with(b'ABORT\n')
                p.stdin.close.assert_called_once()
                state[0]=False
            else:
                self.fail('unexpected control operation')
        with patch.object(run,'docker',side_effect=engine), self.assertRaisesRegex(ValueError,'LOST_STOP_REPLY'):
            with run.suspended((name,p),C,pg) as check:
                check()
                raise ValueError('LOST_STOP_REPLY')
        p.wait.assert_called_once_with(timeout=45)
        self.assertFalse(state[0])

    def test_unknown_activity(self):
        for observed in [b'1',b'2',b'',b'0\n1']:
            with self.assertRaisesRegex(ValueError,'WRITER_OR_LOCK'):
                run.database_quiet(lambda *_: observed)

    def test_physical_instances(self):
        rows = [dict(projected=n, states=[{'hash':'stable'} for _ in range(4)],
                     instances=[dict(id=f'{n*3+j:064x}', role=k,image=C if k=='C' else R)
                                for j,k in enumerate('CRC')]) for n in (0,5,24)]
        run.validate_cycles(rows,C,R)
        with self.assertRaisesRegex(ValueError,'MILESTONES'):
            run.validate_cycles(rows[1:],C,R)
        for key, value in [('image',C),('id',rows[0]['instances'][0]['id'])]:
            bad = deepcopy(rows)
            bad[1]['instances'][1][key] = value
            with self.assertRaises(ValueError):
                run.validate_cycles(bad,C,R)
        rows[1]['states'][2]['hash'] = 'changed'
        with self.assertRaisesRegex(ValueError,'STATE_CHANGED'):
            run.validate_cycles(rows,C,R)


if __name__ == '__main__':
    unittest.main()
