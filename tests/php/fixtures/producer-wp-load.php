<?php
declare(strict_types=1);

// The real wrapper and connector run unchanged. Only WordPress APIs and the
// remote HTTPS boundary are synthetic; queue/leases/dedup use real MySQL.
namespace {
    if (getenv('VNX02_MYSQL_TESTS_CONFIRMED') !== '1'
        || getenv('VNX02_MYSQL_HOST') !== '127.0.0.1'
        || getenv('VNX02_MYSQL_DATABASE') !== 'fai_vnx02_test'
        || !preg_match('/\Ar02_[0-9a-f]{12}_\z/D', (string) getenv('WRAPPER_TEST_PREFIX'))) {
        throw new \RuntimeException('SYNTHETIC_WRAPPER_GUARD_FAILED');
    }
    define('ABSPATH', '/var/www/html/');
    require_once '/repo/tests/php/vnx02-bootstrap.php';
    mysqli_report(MYSQLI_REPORT_ERROR | MYSQLI_REPORT_STRICT);

    final class ProducerSyntheticWpdb
    {
        public readonly \mysqli $connection;
        public readonly string $prefix;
        public array $last_result = [];
        public function __construct()
        {
            $this->prefix = (string) getenv('WRAPPER_TEST_PREFIX');
            $this->connection = new \mysqli('127.0.0.1', (string) getenv('VNX02_MYSQL_USER'),
                (string) getenv('VNX02_MYSQL_PASSWORD'), 'fai_vnx02_test', (int) getenv('VNX02_MYSQL_PORT'));
            $this->connection->set_charset('utf8mb4');
        }
        public function get_charset_collate(): string { return 'DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin'; }
        public function suppress_errors(bool $value): bool { return false; }
        public function prepare(string $sql, mixed ...$values): string
        {
            $index = 0;
            $prepared = preg_replace_callback('/%[ds]/', function ($match) use (&$index, $values): string {
                $value = $values[$index++];
                return $match[0] === '%d' ? (string) (int) $value
                    : "'" . $this->connection->real_escape_string((string) $value) . "'";
            }, $sql);
            if ($index !== count($values) || !is_string($prepared)) {
                throw new \RuntimeException('SYNTHETIC_PREPARE_INVALID');
            }
            return $prepared;
        }
        public function query(string $sql): int|false
        {
            try {
                $result = $this->connection->query($sql);
            } catch (\mysqli_sql_exception $error) {
                file_put_contents('/tmp/wrapper-db-errors.jsonl', json_encode(['pid' => getmypid(), 'code' => $error->getCode()], JSON_THROW_ON_ERROR) . "\n", FILE_APPEND | LOCK_EX);
                // wpdb with suppressed errors returns false, not an exception.
                $this->last_result = [];
                return false;
            }
            $this->last_result = [];
            if ($result instanceof \mysqli_result) {
                while ($row = $result->fetch_object()) { $this->last_result[] = $row; }
                $result->free();
                return count($this->last_result);
            }
            return $this->connection->affected_rows;
        }
        public function get_var(): mixed { return isset($this->last_result[0]) ? array_values(get_object_vars($this->last_result[0]))[0] : null; }
    }
    $GLOBALS['wpdb'] = new ProducerSyntheticWpdb();
    $syntheticConfig = vnx02_synthetic_config(getenv('WRAPPER_TEST_DISABLED') !== '1');
    $syntheticConfig['forms'] = [4 => $syntheticConfig['forms'][900001]];
    define('FAI_VNX02_CONNECTOR_CONFIG', $syntheticConfig);

    function get_posts(array $query): array
    {
        if (($query['post_type'] ?? '') !== 'wpforms' || ($query['post_status'] ?? '') !== 'publish') {
            throw new \RuntimeException('SYNTHETIC_INVENTORY_QUERY_INVALID');
        }
        $ids = json_decode((string) getenv('WRAPPER_TEST_FORMS'), true, flags: JSON_THROW_ON_ERROR);
        return array_map(static fn ($id) => (object) ['ID' => $id], array_slice($ids, 0, $query['numberposts']));
    }
    function get_option(string $key, mixed $default = false): mixed
    {
        if ($key === 'fai_vnx02_connector_schema_version' && getenv('WRAPPER_TEST_QUEUE_NOT_READY') === '1') { return ''; }
        $db = $GLOBALS['wpdb'];
        $db->query($db->prepare("SELECT option_value FROM {$db->prefix}options WHERE option_name=%s", $key));
        return $db->get_var() ?? $default;
    }
    function update_option(string $key, mixed $value, mixed $autoload = null): bool
    {
        $db = $GLOBALS['wpdb'];
        if ($key === 'fai_intake_native_retention_last_utc') {
            $db->query("UPDATE {$db->prefix}probe SET forbidden=forbidden+1");
            throw new \RuntimeException('SYNTHETIC_RETENTION_WRITE_FORBIDDEN');
        }
        $db->query($db->prepare("INSERT INTO {$db->prefix}options VALUES (%s,%s) ON DUPLICATE KEY UPDATE option_value=VALUES(option_value)", $key, (string) $value));
        return true;
    }
    function dbDelta(string $sql): array { $GLOBALS['wpdb']->query($sql); return ['synthetic-installed']; }
}

namespace WPForms\Pro\Tasks\Actions {
    final class PurgeEntriesTask
    {
        public function process(): never
        {
            $db = $GLOBALS['wpdb'];
            $db->query("UPDATE {$db->prefix}probe SET forbidden=forbidden+1");
            throw new \RuntimeException('SYNTHETIC_PURGE_FORBIDDEN');
        }
    }
}

namespace FAI\VNX02 {
    function curl_init(string $url): object
    {
        if ($url !== 'https://crm.synthetic.invalid/api/integrations/website/leads/v2') {
            throw new \RuntimeException('SYNTHETIC_EXTERNAL_NETWORK_FORBIDDEN');
        }
        return (object) ['options' => []];
    }
    function curl_setopt_array(object $handle, array $options): bool { $handle->options = $options; return true; }
    function curl_exec(object $handle): bool
    {
        $envelope = EventContract::parseAndVerify($handle->options[CURLOPT_POSTFIELDS]);
        if ($handle->options[CURLOPT_SSL_VERIFYPEER] !== true || $handle->options[CURLOPT_SSL_VERIFYHOST] !== 2) {
            throw new \RuntimeException('SYNTHETIC_TLS_GUARD_FAILED');
        }
        if (getenv('WRAPPER_TEST_GATEWAY') === 'error') { return false; }
        if (getenv('WRAPPER_TEST_GATEWAY') === 'terminal') {
            $handle->options[CURLOPT_WRITEFUNCTION]($handle, '{}');
            return true;
        }
        $db = $GLOBALS['wpdb'];
        $receipt = 'slg2_' . substr($envelope->businessKeyDigest, 0, 32);
        $inserted = $db->query($db->prepare("INSERT IGNORE INTO {$db->prefix}gateway VALUES (%s,%s)", $envelope->businessKeyDigest, $receipt));
        // The gateway accepts once; the first delivery response is lost.
        if ($inserted === 1 && getenv('WRAPPER_TEST_GATEWAY') === 'lost') { return false; }
        $body = json_encode(['ok' => true, 'receipt' => $receipt], JSON_THROW_ON_ERROR);
        return $handle->options[CURLOPT_WRITEFUNCTION]($handle, $body) === strlen($body);
    }
    function curl_getinfo(object $handle, int $option): int { return getenv('WRAPPER_TEST_GATEWAY') === 'terminal' ? 400 : 202; }
    function curl_close(object $handle): void {}
}
