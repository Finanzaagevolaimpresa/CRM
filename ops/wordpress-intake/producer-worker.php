<?php
declare(strict_types=1);

// Dedicated finite invocation of connector 1.4.0; never run general wp-cron.
if (PHP_SAPI !== 'cli') {
    exit(2);
}
$_SERVER['HTTP_HOST'] = 'richieste.finanzaagevolaimpresa.it';
$_SERVER['HTTPS'] = 'on';
$_SERVER['SERVER_PORT'] = '443';
require '/var/www/html/wp-load.php';

use FAI\VNX02\ConnectorConfig;
use FAI\VNX02\ConnectorException;
use FAI\VNX02\CurlGatewayTransport;
use FAI\VNX02\GatewayClient;
use FAI\VNX02\QueueStore;
use FAI\VNX02\QueueWorker;
use FAI\VNX02\WordPressDatabase;

// RETENTION_HELD_NO_DELETE: no purge, and no advancement of the retention marker.
// COMPLETE describes the acquisition cycle only. Retention has its own outcome.
$receipt = ['retention' => 'HELD_NO_DELETE', 'event' => 'ACQUISITION_FAIL_INVENTORY_NOT_CHECKED'];
try {
    $config = ConnectorConfig::load();
    if (!$config->enabled || array_keys($config->forms) !== [4]) {
        throw new RuntimeException('CONFIGURATION_NOT_ADMITTED');
    }
    $queue = new QueueStore(new WordPressDatabase($GLOBALS['wpdb']));
    if (!$queue->isReady()) {
        throw new RuntimeException('QUEUE_NOT_READY');
    }
    $summary = (new QueueWorker($queue, new GatewayClient(new CurlGatewayTransport())))->run($config, ABSPATH);
    $status = ($summary->terminal + $summary->exhausted) > 0 ? 'ATTENTION'
        : ($summary->retried > 0 ? 'RETRY_PENDING' : 'COMPLETE');
    $receipt += [
        'status' => $status, 'claimed' => $summary->claimed, 'delivered' => $summary->delivered,
        'retried' => $summary->retried, 'terminal' => $summary->terminal, 'exhausted' => $summary->exhausted,
    ];
    $acquisition = $status === 'COMPLETE' ? 'ACQUISITION_SUCCESS' : 'ACQUISITION_FAIL';
    $receipt['event'] = $acquisition . '_INVENTORY_MISMATCH';
    // Observe at least one extra form, so an added form cannot be truncated away.
    $forms = get_posts([
        'post_type' => 'wpforms', 'post_status' => 'publish', 'numberposts' => 4,
        'orderby' => 'ID', 'order' => 'ASC',
    ]);
    if (!is_array($forms)) {
        throw new RuntimeException('RETENTION_SCOPE_CHANGED');
    }
    $ids = [];
    foreach ($forms as $form) {
        if (!is_object($form) || !isset($form->ID)
            || (!is_int($form->ID) && !(is_string($form->ID) && ctype_digit($form->ID)))) {
            throw new RuntimeException('RETENTION_SCOPE_CHANGED');
        }
        $ids[] = (int) $form->ID;
    }
    sort($ids);
    if ($ids !== [4, 6, 19]) {
        throw new RuntimeException('RETENTION_SCOPE_CHANGED');
    }
    // Existing launcher retains the event field; no provider data is logged.
    $receipt['event'] = $acquisition . '_PUBLISHED_FORMS_4_6_19';
    echo json_encode($receipt, JSON_THROW_ON_ERROR), "\n";
    exit($status === 'COMPLETE' ? 0 : 2);
} catch (Throwable $error) {
    $receipt['status'] = 'STOP';
    $receipt['code'] = $error instanceof ConnectorException ? $error->safeCode
        : ($error instanceof RuntimeException && preg_match('/^[A-Z_]+$/D', $error->getMessage())
            ? $error->getMessage() : 'PRODUCER_WORKER_FAILED');
    echo json_encode($receipt, JSON_THROW_ON_ERROR), "\n";
    exit(2);
}
