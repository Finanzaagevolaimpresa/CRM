<?php
declare(strict_types=1);

use FAI\VNX02\{ConnectorConfig, EventContract, EventEnvelope, GatewayClient, GatewayTransport,
    QueueCipher, QueueStore, QueueWorker, TransportResponse, WordPressDatabase};

if (PHP_SAPI !== 'cli' || realpath(__FILE__) !== '/repo/tests/wp19/writer.php'
    || array_values(array_diff(scandir('/sys/class/net'), ['.', '..'])) !== ['lo']) {
    throw new RuntimeException('LOOPBACK_REQUIRED');
}
foreach (['VNX02_MYSQL_TESTS_CONFIRMED=1', 'VNX02_MYSQL_HOST=127.0.0.1', 'VNX02_MYSQL_DATABASE=fai_vnx02_test',
    'VNX02_MYSQL_USER=root', 'VNX02_MYSQL_PASSWORD=', 'VNX02_MYSQL_PORT=3306'] as $entry) {
    putenv($entry);
}
$child = ($argv[1] ?? '') === 'competing';
if (!$child) { putenv('WRAPPER_TEST_PREFIX=r02_' . bin2hex(random_bytes(6)) . '_'); }
require '/var/www/html/wp-load.php';
require __DIR__ . '/cases.php';

function exchange19(array $message): array
{
    echo json_encode($message, JSON_THROW_ON_ERROR), "\n";
    flush();
    $reply = json_decode((string) fgets(STDIN), true, flags: JSON_THROW_ON_ERROR);
    check19(($reply['ok'] ?? false) === true, 'REPLY');
    return $reply;
}

final class Pipe19 implements GatewayTransport
{
    public function __construct(private readonly string $op, private readonly string $expected) {}

    public function post(string $url, array $headers, string $body, int $timeoutMilliseconds): TransportResponse
    {
        check19($url === 'https://crm.synthetic.invalid/api/integrations/website/leads/v2', 'ENDPOINT');
        $envelope = EventContract::parseAndVerify($body);
        check19(hash_equals($this->expected, $envelope->businessKeyDigest), 'WRONG_CLAIM');
        $result = exchange19(['op' => $this->op, 'headers' => $headers, 'body' => $body]);
        if (($result['uncertain'] ?? false) === true) {
            // No second delivery. Require a matching N12 receipt and the same canonical payload.
            $result = exchange19(['op' => 'reconcile', 'body' => $body]);
        }
        return new TransportResponse(202, json_encode($result, JSON_THROW_ON_ERROR), null);
    }
}

function enqueue19(QueueStore $queue, EventEnvelope $envelope): bool
{
    $key = ConnectorConfig::load()->activeKeyId;
    $cipher = QueueCipher::encrypt($envelope->body, $envelope->businessKeyDigest, $envelope->bodyHash,
        $key, str_repeat('Q', 32));
    return $queue->enqueue($envelope, $key, $cipher)->inserted;
}

$db = $GLOBALS['wpdb'];
$prefix = $db->prefix;
$table = $prefix . 'fai_vnx02_lead_queue';
$queue = new QueueStore(new WordPressDatabase($db));
$config = ConnectorConfig::load();
check19(array_keys($config->forms) === [4] && !$config->form(6) && !$config->form(19), 'CONTINUOUS_SCOPE');
$manifest = fixtures19(false);
$finite = getenv('WP19_LOOPBACK_80') === '1';
$records = $versions = [];
$privacy = privacy19(false);
if ($finite) {
    define('FAI_WP19_SYNTHETIC', true);
    $lines=$keys=[];
    foreach (range(FIRST,LAST) as $n) {
        $r=fixture19($n,false);
        // Match the source representation before calculating any admission digest.
        $r['date'].='.000000';
        $r['modified']=$r['date'];
        $r['decision']=$n===LAST?'QUARANTINE':'ADMIT';
        $r['rawDigest']=hash('sha256',json_encode($r['fields'],JSON_THROW_ON_ERROR));
        $records[$n]=$r;
        $pairs=[];
        $fields=$r['fields'];
        ksort($fields,SORT_NUMERIC);
        foreach ($fields as $id=>$item) { $pairs[]=[$id,$item['value']]; }
        $keys[]=$k=SITE.'|WPFORM:19:ENTRY:'.$n;
        $versions[$n]=hash('sha256',json_encode(
            [$k,$r['date'],$r['modified'],$r['rawDigest'],$pairs],
            JSON_THROW_ON_ERROR | JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES));
        $lines[]=$k.'|'.$r['decision'].'|'.$versions[$n];
    }
    $pin=hash('sha256',implode("\n",$keys));
    $plan=hash('sha256',implode("\n",$lines));
    $ack='SYNTHETIC_SERVICE_ACCEPTED';
    $privacy['service']['accepted_values']=[$ack];
    $admit=static fn(array $rows)=>\FAI\WP19\Admission::finite(array_values($rows),$pin,$plan,$ack);
    $manifest=$admit($records);
    check19($manifest->prepare($records[FIRST],$privacy)->event['occurredAt']==='2026-12-10T08:00:00.000Z','SQL_UTC');
    $seconds=$records;
    $seconds[FIRST]['date']=substr($seconds[FIRST]['date'],0,-7);
    rejects19(fn()=>$admit($seconds),'BATCH_DRIFT');
    rejects19(fn()=>$manifest->prepare($seconds[FIRST],$privacy),'SOURCE_DRIFT');
    foreach (['.000001','.123456','.000','.0000000'] as $suffix) {
        $invalid=$records;
        $invalid[FIRST]['date']=$seconds[FIRST]['date'].$suffix;
        $invalidLines=$lines;
        $row=$invalid[FIRST];
        $values=[];
        foreach ($row['fields'] as $n=>$field) { $values[]=[$n,$field['value']]; }
        $version=hash('sha256',json_encode(
            [$keys[0],$row['date'],$row['modified'],$row['rawDigest'],$values],
            JSON_THROW_ON_ERROR | JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES));
        $invalidLines[0]=$keys[0].'|'.$row['decision'].'|'.$version;
        $refused=\FAI\WP19\Admission::finite(array_values($invalid),$pin,hash('sha256',implode("\n",$invalidLines)),$ack);
        rejects19(fn()=>$refused->prepare($row,$privacy),'SOURCE_DATE');
    }
    $bad=$records;
    $bad[LAST]['decision']='ADMIT';
    rejects19(fn()=>$admit($bad),'BATCH_DRIFT');
    $bad[FIRST]['decision']='QUARANTINE';
    rejects19(fn()=>$admit($bad),'BATCH_DRIFT');
    $bad=$records;
    $bad[FIRST]['rawDigest']=str_repeat('f',64);
    rejects19(fn()=>$admit($bad),'BATCH_DRIFT');
    rejects19(fn()=>$manifest->prepare($records[FIRST],privacy19(true)),'UNQUALIFIED_PROFILE');
    $bad[LAST]['origin']='https://richieste.finanzaagevolaimpresa.it';
    rejects19(fn()=>$admit($bad),'BATCH_ITEM');
    rejects19(fn()=>$admit(array_reverse($records)),'BATCH_ITEM');
}
$recordFor=static fn(int $id)=>$records[$id]??fixture19($id,false);
if ($child) {
    echo "READY\n";
    $event = EventContract::parseAndVerify(trim((string) fgets(STDIN)));
    check19(hash_equals($event->submissionContentDigest,
        $manifest->prepare($recordFor(FIRST), $privacy)->submissionContentDigest), 'CHILD_SCOPE');
    echo enqueue19($queue, $event) ? "1\n" : "0\n";
    exit(0);
}

$db->query("CREATE TABLE {$prefix}options (option_name varchar(80) PRIMARY KEY,option_value varchar(100) NOT NULL)");
$queue->install();
foreach ([$config->gatewayKeyFile($config->activeKeyId) => 'G', $config->queueKeyFile => 'Q'] as $path => $byte) {
    $handle = fopen($path, 'x');
    check19($handle !== false && chmod($path, 0600), 'FIXTURE_KEY');
    fwrite($handle, base64_encode(str_repeat($byte, 32)) . "\n");
    fclose($handle);
}

// Pre-existing receipts are not part of the finite writer's queue.
foreach ([4, 4, 19] as $idx => $form) {
    $seed = EventContract::create(vnx02_synthetic_fields(), $form,
        $form === 4 ? FIRST + $idx : 920001, $config->form(4));
    $gateway = new GatewayClient(new Pipe19('seed', $seed->businessKeyDigest));
    $gateway->deliver($config->gatewayUrl, $config->activeKeyId, str_repeat('G', 32), $seed->body);
}
$approved = $events = [];
foreach (range(FIRST, LAST) as $id) {
    $event = $manifest->prepare($recordFor($id), $privacy);
    $events[$id] = $event;
    $approved[] = ['submission' => $event->event['source']['submissionId'],
        'plan' => $event->event['source']['formVersion'], 'digest' => $event->businessKeyDigest,
        'payload' => $event->event['idempotency']['payloadHash']]
        + ($finite ? ['version'=>$versions[$id],'decision'=>$records[$id]['decision']] : []);
}
exchange19(['op' => 'freeze', 'approved' => $approved]);
$competitors = [];
foreach ([1, 2] as $num) {
    $proc = proc_open([PHP_BINARY, __FILE__, 'competing'], [
        ['pipe', 'r'], ['pipe', 'w'], STDERR,
    ], $pipes);
    check19(is_resource($proc) && trim((string) fgets($pipes[1])) === 'READY', 'COMPETITOR');
    $competitors[] = [$proc, $pipes];
}
foreach ($competitors as [, $pipes]) { fwrite($pipes[0], $events[FIRST]->body . "\n"); fclose($pipes[0]); }
$wins = [];
foreach ($competitors as [$proc, $pipes]) {
    $wins[] = trim((string) fgets($pipes[1]));
    fclose($pipes[1]);
    check19(proc_close($proc) === 0, 'COMPETITOR_FAILED');
}
sort($wins);
check19($wins === ['0', '1'], 'CONCURRENT_KEY');
foreach (range(FIRST, LAST) as $id) {
    $record = $recordFor($id);
    $item = $events[$id];
    check19(enqueue19($queue, $item) === ($id !== FIRST), 'SINGLE_INSERT');
    check19(!enqueue19($queue, $item), 'DEDUP');
    if ($id === FIRST) {
        $changed = $record;
        $changed['fields'][8]['value'] = 'Altro settore di prova';
        rejects19(fn() => $manifest->prepare($changed, $privacy), 'SOURCE_DRIFT');
        $conflict = EventContract::create($changed['fields'], 19, $id, [
            'form_code'=>'WP19RECOVERY', 'form_version'=>$item->event['source']['formVersion'],
            'privacy'=>privacy19(false), 'catalog_reference'=>null,
            'field_map'=>['firstName'=>1,'email'=>2,'phone'=>3,'interestText'=>8],
        ]);
        rejects19(fn() => enqueue19($queue, $conflict), 'VNX02_IDEMPOTENCY_CONFLICT');
    }
    $client = new GatewayClient(new Pipe19('accept', $item->businessKeyDigest));
    $summary = (new QueueWorker($queue, $client))->run($config, ABSPATH);
    check19($summary->claimed === 1 && $summary->delivered === 1 && !$summary->retried, 'DELIVERY');
    check19(!enqueue19($queue, $item), 'ALREADY_DELIVERED');
}
check19($db->query("SELECT count(*) FROM {$table} WHERE status='DELIVERED' AND attempt_count=1") === 1
    && (int) $db->get_var() === 24, 'FINAL_COUNT');
check19($db->query("SELECT count(*) FROM {$table}") === 1 && (int) $db->get_var() === 24, 'NO_EXTRA');
echo "DONE\n";
