import dataclasses
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'ops/wordpress-intake/wp19'))
from control import INGRESS, Service, Stop, deadline, reconcile, require_quiet

OK = Service('inactive', 'inactive', 'success', 0, True, True, 0, 0, 0, 0, 0, 0, 0, 0)
FAILED = dataclasses.replace(OK, state='failed', result='RETENTION_SCOPE_CHANGED', status=2)
BARRIER = dict(fenced=INGRESS, retention_held=True, owner=True, no_send=True)


class Controller(unittest.TestCase):
    def test_terminal_is_not_sufficient(self):
        require_quiet(FAILED, OK, **BARRIER)
        require_quiet(OK, OK, **BARRIER)
        with self.assertRaises(Stop):
            require_quiet(OK, FAILED, **BARRIER)
        for key in ('main_pid', 'control_pid', 'descendants', 'cgroup_tasks', 'jobs',
                    'lock_holders', 'waiters', 'pre_lock_invocations'):
            for value in (None, 1, False, -1):
                for i in [0, 1]:
                    services = [FAILED, OK]
                    services[i] = dataclasses.replace(services[i], **{key: value})
                    with self.assertRaisesRegex(Stop, 'QUIESCENZA_NON_DIMOSTRATA'):
                        require_quiet(*services, **BARRIER)
        for change in (dict(timer='running'), dict(state='activating'), dict(ended=False),
                       dict(invocation_matches=False), dict(result='unknown'), dict(status=1)):
            with self.assertRaises(Stop):
                require_quiet(dataclasses.replace(FAILED, **change), OK, **BARRIER)

    def test_each_gate_required(self):
        for path in INGRESS:
            with self.assertRaises(Stop):
                require_quiet(FAILED, OK, **dict(BARRIER, fenced=INGRESS - {path}))
        for guard in ['owner', 'retention_held', 'no_send']:
            with self.assertRaises(Stop):
                require_quiet(FAILED, OK, **dict(BARRIER, **{guard: False}))

    def test_deadline_never_slides(self):
        deadline(0, 700, 1499)
        for args in [(0, 700, 1500), (0, 100, 1000), (0, 1, 0), (0, 0, float('nan'))]:
            with self.assertRaises(Stop):
                deadline(*args)

    def test_indeterminate_is_not_a_retry_permit(self):
        pair = ('a' * 64, 'b' * 64)
        receipt = 'slg2_' + 'd' * 32
        self.assertEqual(receipt, reconcile(pair, (*pair, receipt)))
        for observation in [None, (), (*pair, None), (*pair, 'invalid'), (*pair, True),
                            (*pair, receipt + '\n'), (*reversed(pair), receipt)]:
            with self.assertRaises(Stop):
                reconcile(pair, observation)


if __name__ == '__main__':
    unittest.main()
