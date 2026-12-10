# Finite WordPress producer: retention held

`producer-worker.php` is the separately deployed wrapper for the existing finite
producer. It is not a plugin update or an activation script. Connector 1.4.0,
the configured acquisition form 4, QueueWorker, gateway, encryption, retry policy,
receipts, deduplication and timer cadence remain unchanged.

The authorized `RETENTION_HELD_NO_DELETE` mode never calls native entry purge and
never advances `fai_intake_native_retention_last_utc`. Published forms must match
`[4,6,19]`; inspecting four sorted records also detects a fourth form. An inventory
mismatch is a negative result, even if acquisition already completed.

The existing launcher keeps one JSON message. `event` records acquisition
`SUCCESS` or `FAIL` and the inventory outcome; `status` and counters retain their
existing queue semantics. `retention: HELD_NO_DELETE` is independent of success.
Only `COMPLETE`, exit 0, the expected event, coherent counters and held retention
qualify a successful cycle. A lost gateway response stays `RETRY_PENDING` until
the existing idempotent retry reconciles it. No provider payload is logged.

The isolated test uses the actual wrapper, connector, encrypted queue and two
PHP worker processes against real MySQL. Only the WordPress API surface and HTTPS
response boundary are synthetic. It checks expected/old/unknown/inconsistent
inventories, replay, concurrency, queue errors and a lost response, including zero
purge calls and an unchanged retention marker. The database guard accepts only
the explicitly acknowledged loopback `fai_vnx02_test` database. CI uses the same
pinned WordPress/PHP image already used by VNX-03.

The direct-worker concurrency fault test deliberately bypasses the production
launcher's existing exclusion lock. MySQL can reject a concurrent transaction
with deadlock 1213: this remains a failed cycle with no fabricated counters,
and the test independently reconciles the physical queue and gateway receipts.
The unchanged launcher's real exclusion lock and safe receipt parser are also
qualified in the execution package before production admission.

Deployment requires the approved production plan and independent review. Pause
and drain the two existing writers, preserve the current file/configuration,
install the reviewed wrapper atomically, and update its existing digest binding.
Do not change the producer container identity, authority, cadence or intake
configuration. The consumer binding follows the separately qualified app.
Observe natural cycles; do not force a production test submission or cycle.

Application recovery preferably retains this non-destructive wrapper. If its
health is not qualified, restore the previous file and digest only while the
producer remains stopped: the old purge path must not be reactivated. Retention
resumption requires a separate decision. A stopped producer is an explicit
degradation and cannot be reported as a successful WordPress postflight.
