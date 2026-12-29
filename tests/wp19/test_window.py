"""Synthetic only. No external thread, business DB, scheduler or production clock."""
import concurrent.futures
import json
from hashlib import sha256
from pathlib import Path
import sys
import tempfile
import unittest

sys.path.insert(0,str(Path(__file__).resolve().parents[2]/'ops/wordpress-intake/wp19'))
import window as w


def packet(stage):
    context = {k:w.digest(['fictional',k]) for k in w.CONTEXT}
    req = w.challenge(context, stage, w.digest('test'), 100, w.digest('challenge'))
    status = dict(DEFINITIVE='REHEARSAL_ONLY',PRE_T0='READY_PRE_T0').get(stage, 'PASS_FOR_QUALIFIED_EXECUTION')
    raw = json.dumps(dict(request=w.digest(req),stage=stage,issued=105,session=context['session'],
                          reviewer=w.REVIEWER,status=status)).encode()
    src = dict(thread=w.REVIEWER,message=w.digest('message'),turn=w.digest('turn'),
               observer=context['observer'],active=True,bytes=len(raw),sha=sha256(raw).hexdigest(),
               read=109,recorded=110,validated=112)
    return req,raw,src


def timepoint(t):
    return dict(elapsed=t,now=t+100,since_t0=t+200,definitive_age=t+70)


class Window(unittest.TestCase):
    def test_deadlines(self):
        for stage, limit in [('DEFINITIVE',595), ('PRE_T0',85.01),
                             ('BEFORE_RELEASE',895), ('BEFORE_RECOVERY',595)]:
            p = packet(stage)
            self.assertTrue(w.verify(*p,**timepoint(limit-1))['remaining'] > 0)
            with self.assertRaises(ValueError):
                w.verify(*p,**timepoint(limit))
        w.verify(*packet('PRE_T0'), **timepoint(85))
        for kw in [dict(definitive_age=896), dict(elapsed=31), dict(now=float('nan'))]:
            with self.assertRaises(ValueError):
                w.verify(*packet('PRE_T0'), **(timepoint(20)|kw))
        for stage in ['BEFORE_RECOVERY','BEFORE_RELEASE']:
            with self.assertRaises(ValueError):
                w.verify(*packet(stage), **(timepoint(19)|dict(since_t0=1495)))
        w.before_effect(1499,300)
        for t, cost in [(1500,1),(1499,301),(1000,800)]:
            with self.assertRaises(ValueError):
                w.before_effect(t,cost)
        w.require_budget(120,250,300,150,200,210,90,899)
        for pos,n in [(0,121),(1,900),(2,896),(3,800),(4,596),(5,900),(6,700),(7,901),(4,None)]:
            terms=[120,250,300,150,200,210,90,899]
            terms[pos]=n
            with self.assertRaises(ValueError):
                w.require_budget(*terms)

    def test_source_and_order(self):
        req,raw,src=packet('PRE_T0')
        for change in [dict(active=False),dict(observer=w.digest('x')),dict(thread=w.DELIVERY),
                       dict(message=''),dict(sha=w.digest('other')),dict(read=103),dict(recorded=115)]:
            with self.assertRaises(ValueError):
                w.verify(req,raw,src|change,**timepoint(30))
        for key in w.CONTEXT:
            bad=req|{'context':req['context']|{key:w.digest('different')}}
            with self.assertRaises(ValueError):
                w.verify(bad,raw,src,**timepoint(30))
        for bad in [req|{'expires':222},req|{'nonce':w.digest('another')},packet('BEFORE_RELEASE')[0]]:
            with self.assertRaises(ValueError):
                w.verify(bad,raw,src,**timepoint(30))
        for bad in [b'',raw.replace(b'READY_PRE_T0',b'DENIED'),b'{"issued":105,'+raw[1:]]:
            with self.assertRaises(ValueError):
                w.verify(req,bad,src|dict(bytes=len(bad),sha=sha256(bad).hexdigest()),**timepoint(30))

    def test_race_and_delayed_delivery(self):
        with tempfile.TemporaryDirectory() as temp:
            path=Path(temp).resolve()
            def apply(_):
                try:
                    w.consume(path,*packet('BEFORE_RELEASE'),lambda:timepoint(30))
                    return 'accepted'
                except ValueError as e:
                    return str(e)
            with concurrent.futures.ThreadPoolExecutor(2) as pool:
                self.assertEqual(sorted(pool.map(apply,range(2))),['ALREADY_CONSUMED','accepted'])
            times=iter([80,86])
            with self.assertRaisesRegex(ValueError,'PRE_T0_MARGIN'):
                w.consume(path,*packet('PRE_T0'),lambda:timepoint(next(times)))
            with self.assertRaisesRegex(ValueError,'ALREADY_CONSUMED'):
                w.consume(path,*packet('PRE_T0'),lambda:timepoint(75))
            w.once(path,'TERMINAL',{})
            with self.assertRaisesRegex(ValueError,'TERMINAL'):
                w.consume(path,*packet('BEFORE_RECOVERY'),lambda:timepoint(75))

    def test_containment_and_clock(self):
        self.assertEqual(w.Clock(100,10999).elapsed(120,11018),20)
        with self.assertRaises(ValueError):
            w.Clock(100,10999).elapsed(120,11199)
        for state,expected in [((False,False,False,True),'NO_RETURN'),((False,False,True,True),'EXACT_BASELINE'),
                               ((True,False,True,True),'PRIVATE_ONLY'),((True,True,True,True),'PRIVATE_ONLY'),
                               ((False,False,False,False),'ISOLATE_STOP'),((False,True,True,True),'ISOLATE_STOP')]:
            self.assertEqual(w.containment(*state),expected)


if __name__ == '__main__':
    unittest.main()
