<?php
declare(strict_types=1);

use FAI\WP19\Barrier;
require_once __DIR__ . '/../../ops/wordpress-intake/wp19/barrier.php';
if (!defined('FAI_WP19_SYNTHETIC')) { define('FAI_WP19_SYNTHETIC', true); }

function insist19(bool $ok, string $test): void
{
    if (!$ok) { throw new RuntimeException($test); }
}

function denied19(callable $fn, string $reason): void
{
    try { $fn(); } catch (RuntimeException $e) {
        insist19($e->getMessage() === $reason, 'EXPECTED_' . $reason . '_GOT_' . $e->getMessage());
        return;
    }
    throw new RuntimeException('MISSING_' . $reason);
}

function child19(string $action, string $plan): array
{
    $args = $action === 'request' ? [PHP_BINARY, __DIR__ . '/composition.php', 'inflight', $plan, 'BASE']
        : [PHP_BINARY, __FILE__, $action, $plan];
    $child = proc_open($args, [['pipe','r'], ['pipe','w'], STDERR], $pipes);
    insist19(is_resource($child), 'SPAWN');
    $pid = proc_get_status($child)['pid'];
    insist19(trim((string) fgets($pipes[1])) === 'READY', 'READY');
    return [$child, $pipes, $pid];
}

function finish19(array $parts, int $exit = 0): void
{
    [$child, $pipes] = $parts;
    fwrite($pipes[0], "CONTINUE\n");
    fclose($pipes[0]);
    insist19(trim(stream_get_contents($pipes[1])) === 'CHECKED', 'CHILD');
    fclose($pipes[1]);
    insist19(proc_close($child) === $exit, 'EXIT');
}

function group19(): array
{
    $file = '/sys/fs/cgroup/cgroup.procs';
    insist19(is_readable($file), 'CGROUP_V2_REQUIRED');
    $members = array_map('intval', file($file, FILE_SKIP_EMPTY_LINES));
    insist19(in_array(getmypid(), $members, true), 'CGROUP_UNOBSERVED');
    return $members;
}

function acquire19(string $plan): Barrier
{
    $gate = new Barrier($plan);
    $gate->initialize();
    denied19(fn() => $gate->initialize(), 'ALREADY_BOUND');
    denied19(fn() => $gate->enter('unlisted'), 'UNKNOWN_ENTRY');
    denied19(fn() => (new Barrier(hash('sha256','wrong')))->enter('web'), 'WRONG_PLAN');
    $pending = child19('pending', $plan);
    $writer = child19('inflight', $plan);
    $request = is_file('/input/source.zip') ? child19('request', $plan) : null;
    insist19(count(array_intersect(group19(), [$writer[2], $pending[2]])) === 2, 'GROUP');
    $children = explode(' ', trim(file_get_contents('/proc/self/task/' . getmypid() . '/children')));
    insist19(in_array((string) $writer[2], $children, true), 'DESCENDANT');
    $gate->close(900000);
    denied19(fn() => (new Barrier($plan))->close(1), 'NOT_QUIET');
    denied19(fn() => $gate->isolate(), 'NOT_QUIET');
    finish19($pending);
    denied19(fn() => $gate->isolate(), 'NOT_QUIET');
    finish19($writer, 2);
    if ($request) {
        denied19(fn() => $gate->isolate(), 'NOT_QUIET');
        finish19($request);
    }
    insist19(!array_intersect(group19(), [$writer[2],$pending[2]]), 'IN_FLIGHT');
    $gate->isolate();
    denied19(fn() => $gate->transition('FORMS_ONLY'), 'WRONG_PHASE');
    return $gate;
}

function verify19(Barrier $gate, string $plan, string $phase): void
{
    insist19($gate->checkpoint() === $phase, 'CHECKPOINT');
    $one = child19('blocked', $plan);
    $two = child19('blocked', $plan);
    finish19($one);
    finish19($two);
    composition19($phase, $plan);
    insist19($gate->checkpoint() === $phase, 'RECHECK');
}

function composition19(string $phase, string $plan): void
{
    if (!is_file('/input/source.zip')) { return; }
    $running = [];
    foreach (($phase === 'BASE' ? ['baseline'] : ['forms','cron','purge','purge']) as $mode) {
        $process = proc_open([PHP_BINARY, __DIR__ . '/composition.php', $mode, $plan, $phase],
            [['pipe','r'],['pipe','w'],STDERR], $pipes);
        insist19(is_resource($process), 'NATIVE');
        fclose($pipes[0]);
        $running[] = [$process, $pipes[1], $mode];
    }
    foreach ($running as [$process, $output, $mode]) {
        $result = stream_get_contents($output);
        fclose($output);
        insist19(proc_close($process) === 0 && trim($result) === 'CHECKED', 'COMPOSITION_' . $mode);
    }
}

if (realpath($_SERVER['SCRIPT_FILENAME']) !== __FILE__) { return; }
$action = $argv[1] ?? 'test';
$plan = $argv[2] ?? hash('sha256', 'synthetic-only');
if ($action === 'test' || $action === 'coordinator') {
    if (getenv('WP19_DISPOSABLE') === '1') {
        insist19(is_file('/input/source.zip'), 'ARCHIVE_REQUIRED');
    }
    composition19('BASE', $plan);
    $gate = acquire19($plan);
    foreach (['ISOLATED', 'PRIVATE_RETURN', 'RESUMED'] as $phase) {
        if ($phase !== 'ISOLATED') { $gate->transition($phase); }
        verify19($gate, $plan, $phase);
        if ($action === 'coordinator') {
            echo "OK $phase\n";
            while (($command = fgets(STDIN)) === "CHECK\n") {
                insist19($gate->checkpoint() === $phase, 'OWNER');
                echo "OK $phase\n";
            }
            insist19($command === "NEXT\n", 'ABORT');
        }
    }
    $gate->transition('FORMS_ONLY');
    finish19(child19('reopen', $plan));
    composition19('FORMS_ONLY', $plan);
    $coverage = is_file('/input/source.zip') ? 'forms+cron+tasks' : 'locks';
    echo "PASS barrier $coverage cgroup, pending, exit 2, concurrent lease, private return, forms only\n";
    exit;
}
$gate = new Barrier($plan);
if ($action === 'abandon' || $action === 'expiry') {
    $gate->initialize();
    $gate->close($action === 'expiry' ? 100 : 60000);
    $gate->isolate();
    if ($action === 'expiry') {
        usleep(125000);
        denied19(fn() => $gate->transition('PRIVATE_RETURN'), 'CONTROL_LOST');
    }
    // The operator exits without releasing admission. Another process must not reopen.
    exit;
}
if ($action === 'orphan') {
    denied19(fn() => $gate->enter('web'), 'HELD');
    denied19(fn() => $gate->close(60000), 'ALREADY_BOUND');
    echo "PASS orphan and new owner denied\n";
    exit;
}
if ($action === 'inflight') { $lease = $gate->enter('producer-trigger'); }
echo "READY\n";
insist19(fgets(STDIN) === "CONTINUE\n", 'SIGNAL');
if ($action === 'inflight') {
    insist19(is_resource($lease), 'LEASE');
    echo "CHECKED\n";
    exit(2);
}
insist19(in_array($action, ['pending','blocked','reopen'], true), 'ACTION');
foreach (Barrier::SOURCES as $source) {
    if ($action === 'reopen' && in_array($source, ['web','ajax'], true)) {
        insist19(is_resource($gate->enter($source)), 'REOPEN');
    } else {
        denied19(fn() => $gate->enter($source), $action === 'blocked' ? 'NOT_QUIET' : 'HELD');
    }
}
echo "CHECKED\n";
