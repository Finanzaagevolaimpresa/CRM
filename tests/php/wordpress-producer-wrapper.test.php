<?php
declare(strict_types=1);

use FAI\VNX02\ConnectorConfig;
use FAI\VNX02\EventContract;
use FAI\VNX02\QueueCipher;
use FAI\VNX02\QueueStore;
use FAI\VNX02\WordPressDatabase;

// Run in a disposable PHP container, mounting the two fixture WordPress files
// read-only at their real paths. No WordPress installation or external provider.
putenv('WRAPPER_TEST_PREFIX=r02_' . bin2hex(random_bytes(6)) . '_');
putenv('WRAPPER_TEST_FORMS=[4,6,19]');
require '/var/www/html/wp-load.php';

function expect(bool $condition, string $reason): void
{
    if (!$condition) { throw new RuntimeException('SYNTHETIC_WRAPPER_' . $reason); }
}
function scalar(string $sql): mixed
{
    $GLOBALS['wpdb']->query($sql);
    return $GLOBALS['wpdb']->get_var();
}
function startWrapper(array $environment = []): array
{
    $env = array_merge(getenv(), $environment);
    $pipes = [];
    $process = proc_open([PHP_BINARY, '/repo/ops/wordpress-intake/producer-worker.php'],
        [0 => ['pipe', 'r'], 1 => ['pipe', 'w'], 2 => ['pipe', 'w']], $pipes, '/repo', $env);
    expect(is_resource($process), 'PROCESS_START');
    fclose($pipes[0]);
    return [$process, $pipes];
}
function finishWrapper(array $running): array
{
    [$process, $pipes] = $running;
    $stdout = stream_get_contents($pipes[1]);
    $stderr = stream_get_contents($pipes[2]);
    fclose($pipes[1]); fclose($pipes[2]);
    $code = proc_close($process);
    expect($stderr === '', 'UNEXPECTED_STDERR');
    $lines = explode("\n", trim($stdout));
    expect(count($lines) === 1, 'ONE_NATIVE_RECEIPT');
    $receipt = json_decode($lines[0], true, flags: JSON_THROW_ON_ERROR);
    expect($receipt['retention'] === 'HELD_NO_DELETE', 'RETENTION_NOT_HELD');
    // Same scalar whitelist as the pinned, unchanged production launcher.
    $allowed = ['event','status','failureCode','code','claimed','delivered','retried','terminal','exhausted','retention',
        'processed','completed','failed','skipped','recovered','projectedNew','reviewRequired','deadLettered'];
    foreach ($receipt as $key => $value) {
        expect(in_array($key, $allowed, true) && is_scalar($value), 'LAUNCHER_CONTRACT');
    }
    return [$code, $receipt];
}
function runWrapper(array $environment = []): array { return finishWrapper(startWrapper($environment)); }
function enqueue(int $entry): void
{
    $config = ConnectorConfig::load();
    $envelope = EventContract::create(vnx02_synthetic_fields(), 4, $entry, $config->form(4));
    $queue = new QueueStore(new WordPressDatabase($GLOBALS['wpdb']));
    $encrypted = QueueCipher::encrypt($envelope->body, $envelope->businessKeyDigest, $envelope->bodyHash,
        $config->activeKeyId, str_repeat('Q', 32));
    $first = $queue->enqueue($envelope, $config->activeKeyId, $encrypted);
    $repeated = $queue->enqueue($envelope, $config->activeKeyId, $encrypted);
    expect($first->inserted && !$repeated->inserted, 'ENQUEUE_DEDUPLICATION');
}

$db = $GLOBALS['wpdb'];
$prefix = $db->prefix;
$queueTable = $prefix . 'fai_vnx02_lead_queue';
$db->query("CREATE TABLE {$prefix}options (option_name varchar(80) PRIMARY KEY,option_value varchar(100) NOT NULL)");
$db->query("CREATE TABLE {$prefix}probe (forbidden int NOT NULL)");
$db->query("INSERT INTO {$prefix}probe VALUES (0)");
$db->query("CREATE TABLE {$prefix}gateway (business_key_digest char(64) PRIMARY KEY,receipt varchar(40) NOT NULL)");
$db->query("INSERT INTO {$prefix}options VALUES ('fai_intake_native_retention_last_utc','2026-01-01T00:00:00Z')");
foreach (['/tmp/vnx02-gateway.synthetic.key' => 'G', '/tmp/vnx02-queue.synthetic.key' => 'Q'] as $path => $byte) {
    expect(!file_exists($path), 'KEY_PATH_ALREADY_EXISTS');
    file_put_contents($path, base64_encode(str_repeat($byte, 32)) . "\n");
    chmod($path, 0600);
}
(new QueueStore(new WordPressDatabase($db)))->install();

enqueue(1);
[$code, $receipt] = runWrapper();
expect($code === 0 && $receipt['status'] === 'COMPLETE' && $receipt['claimed'] === 1 && $receipt['delivered'] === 1
    && $receipt['event'] === 'ACQUISITION_SUCCESS_PUBLISHED_FORMS_4_6_19', 'EXPECTED_INVENTORY_AND_DELIVERY');
[$code, $receipt] = runWrapper();
expect($code === 0 && $receipt['claimed'] === 0 && (int) scalar("SELECT count(*) FROM {$prefix}gateway") === 1, 'REPLAY_NO_DELIVERY');
echo "PASS acquisition, inventory [4,6,19], replay and one gateway receipt\n";

foreach (['[4,6]', '[4,6,19,999]', '[4,6,19,19]', '[4,6,"invalid"]', '[4,6,{}]', '[4,6,19.5]', '[]'] as $inventory) {
    [$code, $receipt] = runWrapper(['WRAPPER_TEST_FORMS' => $inventory]);
    expect($code === 2 && $receipt['status'] === 'STOP' && $receipt['code'] === 'RETENTION_SCOPE_CHANGED'
        && $receipt['event'] === 'ACQUISITION_SUCCESS_INVENTORY_MISMATCH', 'INVENTORY_DRIFT');
}
echo "PASS old, unknown, duplicate, inconsistent and empty inventories denied without purge\n";

for ($entry = 2; $entry <= 7; $entry++) { enqueue($entry); }
$first = startWrapper();
$second = startWrapper();
[$firstCode, $firstReceipt] = finishWrapper($first);
[$secondCode, $secondReceipt] = finishWrapper($second);
echo json_encode(['syntheticConcurrentReceipts' => [[$firstCode, $firstReceipt], [$secondCode, $secondReceipt]]], JSON_THROW_ON_ERROR), "\n";
$databaseErrors = file_exists('/tmp/wrapper-db-errors.jsonl')
    ? array_map(static fn ($line) => json_decode($line, true, flags: JSON_THROW_ON_ERROR), file('/tmp/wrapper-db-errors.jsonl', FILE_IGNORE_NEW_LINES)) : [];
foreach ($databaseErrors as $error) { expect($error['code'] === 1213, 'UNEXPECTED_DATABASE_FAILURE'); }
// Deliberately bypass the production launcher's exclusion lock here. MySQL may
// abort one transaction with a deadlock; that must remain a failed cycle, never
// fabricated success or counters. Reconcile physical effects independently.
foreach ([[$firstCode, $firstReceipt], [$secondCode, $secondReceipt]] as [$exit, $result]) {
    if ($exit === 0) {
        expect($result['status'] === 'COMPLETE' && $result['claimed'] === $result['delivered'], 'CONCURRENT_SUCCESS_COUNTERS');
    } else {
        expect($exit === 2 && count($databaseErrors) > 0 && $result['status'] === 'STOP'
            && $result['code'] === FAI\VNX02\ConnectorException::QUEUE_UNAVAILABLE
            && $result['event'] === 'ACQUISITION_FAIL_INVENTORY_NOT_CHECKED', 'CONCURRENT_FAILURE_NOT_MASKED');
    }
}
expect(($firstCode === 0 || $secondCode === 0)
    && (int) scalar("SELECT count(*) FROM {$prefix}gateway") === 7
    && (int) scalar("SELECT count(*) FROM {$queueTable} WHERE status='DELIVERED' AND attempt_count=1") === 7, 'CONCURRENT_REAL_QUEUE');
if ($firstCode === 0 && $secondCode === 0) {
    expect($firstReceipt['claimed'] + $secondReceipt['claimed'] === 6, 'CONCURRENT_TOTAL_COUNTERS');
}
echo "PASS concurrent workers reconciled: one receipt per item; any database abort remains a failed cycle\n";

enqueue(8);
[$code, $receipt] = runWrapper(['WRAPPER_TEST_GATEWAY' => 'lost']);
expect($code === 2 && $receipt['status'] === 'RETRY_PENDING' && $receipt['retried'] === 1
    && $receipt['delivered'] === 0 && $receipt['event'] === 'ACQUISITION_FAIL_PUBLISHED_FORMS_4_6_19'
    && (int) scalar("SELECT count(*) FROM {$prefix}gateway") === 8, 'LOST_RESPONSE_NOT_SUCCESS');
$db->query("UPDATE {$queueTable} SET available_at=UTC_TIMESTAMP(6) WHERE status='PENDING'");
[$code, $receipt] = runWrapper(['WRAPPER_TEST_GATEWAY' => 'lost']);
expect($code === 0 && $receipt['delivered'] === 1
    && (int) scalar("SELECT count(*) FROM {$prefix}gateway") === 8, 'LOST_RESPONSE_RECONCILED_ONCE');
echo "PASS lost response reconciled with the original gateway receipt\n";

enqueue(9);
[$code, $receipt] = runWrapper(['WRAPPER_TEST_GATEWAY' => 'error']);
expect($code === 2 && $receipt['status'] === 'RETRY_PENDING' && $receipt['retried'] === 1
    && (int) scalar("SELECT count(*) FROM {$prefix}gateway") === 8, 'QUEUE_ERROR_NOT_MASKED');
$db->query("UPDATE {$queueTable} SET available_at=UTC_TIMESTAMP(6) WHERE status='PENDING'");
[$code, $receipt] = runWrapper(['WRAPPER_TEST_GATEWAY' => 'terminal']);
expect($code === 2 && $receipt['status'] === 'ATTENTION' && $receipt['terminal'] === 1 && $receipt['delivered'] === 0, 'TERMINAL_NOT_MASKED');
enqueue(10);
$lastAttempt = FAI\VNX02\RetryPolicy::MAXIMUM_ATTEMPTS - 1;
$db->query("UPDATE {$queueTable} SET attempt_count={$lastAttempt},available_at=UTC_TIMESTAMP(6) WHERE status='PENDING'");
[$code, $receipt] = runWrapper(['WRAPPER_TEST_GATEWAY' => 'error']);
expect($code === 2 && $receipt['status'] === 'ATTENTION' && $receipt['exhausted'] === 1 && $receipt['delivered'] === 0, 'EXHAUSTION_NOT_MASKED');
foreach (['WRAPPER_TEST_QUEUE_NOT_READY' => 'QUEUE_NOT_READY', 'WRAPPER_TEST_DISABLED' => 'CONFIGURATION_NOT_ADMITTED'] as $env => $reason) {
    [$code, $receipt] = runWrapper([$env => '1']);
    expect($code === 2 && $receipt['status'] === 'STOP' && $receipt['code'] === $reason
        && $receipt['event'] === 'ACQUISITION_FAIL_INVENTORY_NOT_CHECKED', 'CONFIGURATION_OR_QUEUE_DENIAL');
}
expect((int) scalar("SELECT forbidden FROM {$prefix}probe") === 0, 'DESTRUCTIVE_PATH_INVOKED');
expect(get_option('fai_intake_native_retention_last_utc') === '2026-01-01T00:00:00Z', 'RETENTION_MARKER_CHANGED');
echo "PASS queue failures visible; zero purge/retention writes; retention marker preserved\n";
