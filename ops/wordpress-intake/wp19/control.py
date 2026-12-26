"""Gate A predicates. No discovery, service control, clock reset, or target access here."""
from dataclasses import dataclass
from math import isfinite
import re

INGRESS = frozenset({
    'producer-trigger', 'consumer-trigger', 'manual-php', 'manual-consumer',
    'wpforms-before-save', 'wpforms-complete', 'recover-queue', 'wp-cron-queue',
    'native-purge-action', 'native-purge-direct', 'purge-scheduling',
})


class Stop(Exception):
    pass


@dataclass(frozen=True)
class Service:
    timer: str
    state: str
    result: str
    status: int
    ended: bool
    invocation_matches: bool
    main_pid: int
    control_pid: int
    descendants: int
    cgroup_tasks: int
    jobs: int
    lock_holders: int
    waiters: int
    pre_lock_invocations: int


def require_quiet(producer: Service, consumer: Service, *, fenced, retention_held, owner, no_send):
    if (fenced != INGRESS or owner is not True or retention_held is not True or no_send is not True):
        raise Stop('INCOMPLETE_BARRIER')
    for role, svc in [('producer', producer), ('consumer', consumer)]:
        if not isinstance(svc, Service):
            raise Stop('QUIESCENZA_NON_DIMOSTRATA')
        terminal = (svc.state, svc.result, svc.status)
        if terminal != ('inactive', 'success', 0) and not (
            role == 'producer' and terminal == ('failed', 'RETENTION_SCOPE_CHANGED', 2)
        ):
            raise Stop('UNRECOGNIZED_EXIT')
        if (svc.timer != 'inactive' or type(svc.status) is not int
                or svc.ended is not True or svc.invocation_matches is not True):
            raise Stop('INVOCATION_NOT_CLOSED')
        for count in (svc.main_pid, svc.control_pid, svc.descendants, svc.cgroup_tasks, svc.jobs,
                      svc.lock_holders, svc.waiters, svc.pre_lock_invocations):
            if type(count) is not int or count != 0:
                raise Stop('QUIESCENZA_NON_DIMOSTRATA')


def deadline(t0, package_time, now):
    if not all(type(t) in (float, int) and isfinite(t) for t in (t0, package_time, now)):
        raise Stop('INVALID_TIME')
    if not t0 <= package_time <= now < min(t0 + 1500, package_time + 900):
        raise Stop('EXPIRED')


def reconcile(intent, actual):
    """Neither unknown outcomes nor missing effects authorize another delivery."""
    if not isinstance(intent, tuple) or len(intent) != 2 or not all(
        type(d) is str and len(d) == 64 and not set(d) - set('0123456789abcdef') for d in intent
    ):
        raise Stop('INVALID_INTENT')
    if actual is None:
        raise Stop('RECONCILE_ABSENT_NO_RETRY')
    if (not isinstance(actual, tuple) or len(actual) != 3 or actual[:2] != intent
            or type(actual[2]) is not str or not re.fullmatch(r'slg2_[0-9a-f]{32}', actual[2])):
        raise Stop('RECONCILE_CONFLICT')
    return actual[2]
