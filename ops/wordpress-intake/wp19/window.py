"""Clock and receipt predicates for a single WP19 controller. No implicit start or review."""
from dataclasses import dataclass
from hashlib import sha256
import json
import math
import os
from pathlib import Path
import re

REVIEWER = '01a18882-09b4-7570-b879-cd0931809405'
DELIVERY = '01a2192f-6410-7ee1-b5c5-aea827ea2f29'
MANDATE = 'FAI-CRM-PR277-GATE-B-MERGE-RILASCIO-RECUPERO-20261228-R01'
SCOPES = {'DEFINITIVE': 600, 'PRE_T0': 120, 'BEFORE_RELEASE': 900, 'BEFORE_RECOVERY': 600}
CONTEXT = frozenset(('attempt','manifest','batch','session','observer','target','images','ddl','source'))
PROTOCOL = 'FAI_PR277_ADMISSION_V1'


def need(value, reason):
    if not value:
        raise ValueError(reason)


def digest(value):
    return sha256(json.dumps(value, sort_keys=True, separators=(',', ':'), allow_nan=False).encode()).hexdigest()


def pin(value):
    return isinstance(value, str) and bool(re.fullmatch('[a-f0-9]{64}', value))


def parse(raw):
    def pairs(items):
        need(len(dict(items)) == len(items), 'REPEATED_KEY')
        return dict(items)
    def invalid(_):
        raise ValueError('NON_FINITE')
    need(type(raw) is bytes and 0 < len(raw) <= 8192, 'SIZE')
    return json.loads(raw.decode('utf-8'), object_pairs_hook=pairs, parse_constant=invalid)


def number(n):
    return type(n) in (float, int) and 0 <= n < 10**12 and math.isfinite(n)


def once(folder, label, content):
    # Must reside in the existing protected directory for this one attempt. A partial write consumes it.
    need(folder.is_absolute() and folder.resolve(strict=True) == folder and folder.is_dir(), 'PATH')
    need(label in (*SCOPES, 'EXECUTE', 'RETURN', 'RELEASE', 'RECOVERY', 'TERMINAL'), 'EFFECT')
    path = folder / (label + '.json')
    try:
        fd = os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
    except FileExistsError as exc:
        raise ValueError('ALREADY_CONSUMED') from exc
    with os.fdopen(fd, 'wb') as f:
        f.write(json.dumps(content, sort_keys=True, separators=(',', ':'), allow_nan=False).encode() + b'\n')
        f.flush()
        os.fsync(f.fileno())
    if os.name == 'posix':
        fd = os.open(folder, os.O_DIRECTORY)
        try:
            os.fsync(fd)
        finally:
            os.close(fd)
    return sha256(path.read_bytes()).hexdigest()


@dataclass(frozen=True)
class Clock:
    """One clock origin per live process. Only elapsed durations cross a process boundary."""
    wall: float
    mono: float

    def elapsed(self, wall, mono):
        need(all(number(n) for n in (self.wall, self.mono, wall, mono)), 'CLOCK')
        need(wall >= self.wall and mono >= self.mono
             and abs((wall - self.wall) - (mono - self.mono)) <= 5, 'CLOCK_DRIFT')
        return max(wall - self.wall, mono - self.mono)


def before_effect(elapsed, cost, last_start=1500):
    need(number(elapsed) and number(cost) and cost > 0 and elapsed < min(last_start, 1500)
         and elapsed + cost < 1800, 'INSUFFICIENT_WINDOW')


def require_budget(drain, snapshot, release, ddl, recovery, batch, postflight, fallback):
    # Use measured upper bounds, including delivery/validation and both human decisions.
    terms = [drain, snapshot, release, ddl, recovery, batch, postflight, fallback]
    need(all(number(n) and n > 0 for n in terms), 'MISSING_MEASUREMENT')
    need(drain <= 120 and release + 5 < 900 and recovery + 5 < 600 and fallback <= 900, 'STAGE_LIMIT')
    before_effect(drain + snapshot + release + 5, ddl)
    before_effect(sum(terms[:5]) + 10, batch + postflight)


def challenge(context, stage, package, opened, nonce):
    # 'opened' is the actual package completion instant (challenge issue for PRE_T0).
    need(set(context) == CONTEXT and all(map(pin, context.values())), 'BINDING')
    need(stage in SCOPES and pin(package) and pin(nonce) and number(opened), 'CHALLENGE')
    return dict(protocol=PROTOCOL, reviewer=REVIEWER, delivery=DELIVERY, mandate=MANDATE,
                stage=stage, context=dict(context), package=package, opened=opened,
                expires=opened + SCOPES[stage], nonce=nonce)


def verify(req, raw, evidence, *, elapsed, now, since_t0=None, definitive_age=None):
    """The channel adapter must independently authenticate the original message and its bytes."""
    need(req == challenge(req['context'], req['stage'], req['package'], req['opened'], req['nonce']),
         'REQUEST_DRIFT')
    status = ('REHEARSAL_ONLY' if req['stage'] == 'DEFINITIVE' else
              'READY_PRE_T0' if req['stage'] == 'PRE_T0' else 'PASS_FOR_QUALIFIED_EXECUTION')
    response = parse(raw)
    need(isinstance(response, dict) and 'issued' in response and number(response['issued']), 'FORMAT')
    need(response == dict(request=digest(req), stage=req['stage'], status=status, issued=response['issued'],
                          reviewer=REVIEWER, session=req['context']['session']), 'REVIEW_DENIED')
    need(evidence['thread'] == REVIEWER and pin(evidence['message']) and pin(evidence['turn'])
         and evidence['observer'] == req['context']['observer'] and evidence['active'] is True
         and evidence['bytes'] == len(raw) and evidence['sha'] == sha256(raw).hexdigest(), 'PROVENANCE')
    times = [req['opened'], response['issued'], evidence['read'], evidence['recorded'], evidence['validated'], now]
    need(all(map(number, times + [elapsed])) and times == sorted(times), 'ORDER')
    need(abs(now - req['opened'] - elapsed) <= 5, 'CLOCK_DRIFT')
    spent = max(now - req['opened'], elapsed) + 5
    need(spent < SCOPES[req['stage']], 'EXPIRED')
    if req['stage'] == 'PRE_T0':
        need(spent <= 90 and number(definitive_age) and definitive_age + 5 <= 900, 'PRE_T0_MARGIN')
    if req['stage'] in ('BEFORE_RELEASE', 'BEFORE_RECOVERY'):
        need(number(since_t0) and since_t0 >= elapsed and since_t0 + 5 < 1500, 'T0_DEADLINE')
    return dict(request=digest(req), response=sha256(raw).hexdigest(), evidence=digest(evidence),
                now=now, elapsed=elapsed, remaining=SCOPES[req['stage']]-spent)


def consume(folder: Path, req, raw, evidence, sample):
    # The caller must reconstruct the expected challenge from the sealed package, not the reply.
    # Recheck after the durable write too. Failure there is terminal, never a new deadline.
    need(not (folder/'TERMINAL.json').exists(), 'TERMINAL')
    receipt = verify(req, raw, evidence, **sample())
    marker = once(folder, req['stage'], receipt)
    final = verify(req, raw, evidence, **sample())
    need(final['elapsed'] >= receipt['elapsed'] and final['now'] >= receipt['now'], 'CLOCK_DRIFT')
    return marker, final


def containment(committed, recovered, mutated, known):
    need(all(type(v) is bool for v in (committed, recovered, mutated, known)), 'UNKNOWN')
    if not known or recovered and not committed or committed and not mutated:
        return 'ISOLATE_STOP'
    if committed:
        return 'PRIVATE_ONLY'
    return 'EXACT_BASELINE' if mutated else 'NO_RETURN'
