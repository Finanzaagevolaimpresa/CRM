<?php
declare(strict_types=1);

namespace FAI\WP19;

use RuntimeException;

// One closed Linux fixture namespace. No hook installer or production entry point.
// File descriptors live for the complete invocation, including the wait for any child.
final class Barrier
{
    public const SOURCES = [
        'web', 'ajax', 'recoverQueue', 'wpforms_process_complete', 'fai_vnx02_secure_lead_queue',
        'wp-cron.php', 'manual-php', 'producer-trigger', 'consumer-trigger', 'manual-consumer',
        'native-purge-action', 'native-purge-direct', 'purge-scheduling',
    ];
    private const PATH = '/tmp/wp19-control/';
    private mixed $owner = null;
    private mixed $lease = null;
    private ?array $expected = null;

    public function __construct(private readonly string $plan)
    {
        if (PHP_SAPI !== 'cli' || !defined('FAI_WP19_SYNTHETIC') || FAI_WP19_SYNTHETIC !== true
            || !preg_match('/\A[0-9a-f]{64}\z/D', $plan)
            || array_values(array_diff(scandir('/sys/class/net'), ['.', '..'])) !== ['lo']) {
            throw new RuntimeException('DISCONNECTED_FIXTURE_ONLY');
        }
    }

    private function handle(string $name, int $lock, bool $create = false): mixed
    {
        $path = self::PATH . $name;
        $f = @fopen($path, $create ? 'x+b' : 'r+b');
        if (!$f || !flock($f, $lock | LOCK_NB)) {
            throw new RuntimeException('NOT_QUIET');
        }
        $this->checkFile($name, $f);
        return $f;
    }

    private function checkFile(string $name, mixed $f): void
    {
        $path = self::PATH . $name;
        clearstatcache(true);
        $stat = is_resource($f) ? fstat($f) : false;
        if (!$stat || $stat['nlink'] !== 1 || !is_file($path) || is_link($path)
            || fileinode($path) !== $stat['ino'] || stat($path)['dev'] !== $stat['dev']
            || realpath($path) !== $path) {
            throw new RuntimeException('CONTROL_LOST');
        }
    }

    private function state(): array
    {
        $file = $this->handle('state', LOCK_SH);
        $data = json_decode(stream_get_contents($file), true, flags: JSON_THROW_ON_ERROR);
        if (!is_array($data) || ($data['plan'] ?? null) !== $this->plan) {
            throw new RuntimeException('WRONG_PLAN');
        }
        return $data;
    }

    private function store(array $state, bool $first = false): void
    {
        $file = $this->handle('state', LOCK_EX, $first);
        if (!$first && json_decode(stream_get_contents($file), true, flags: JSON_THROW_ON_ERROR) !== $this->expected) {
            throw new RuntimeException('CONTROL_LOST');
        }
        $bytes = json_encode($state, JSON_THROW_ON_ERROR);
        if (!rewind($file) || !ftruncate($file, 0) || fwrite($file, $bytes) !== strlen($bytes)
            || !fflush($file) || !fsync($file)) {
            throw new RuntimeException('STATE_WRITE');
        }
        $this->expected = $state;
    }

    public function initialize(): void
    {
        if (!@mkdir(self::PATH, 0700)) {
            throw new RuntimeException('ALREADY_BOUND');
        }
        $this->handle('owner', LOCK_EX, true);
        $this->handle('lease', LOCK_EX, true);
        $this->store(['plan' => $this->plan, 'phase' => 'BASE'], true);
    }

    public function enter(string $source): mixed
    {
        if (!in_array($source, self::SOURCES, true)) {
            throw new RuntimeException('UNKNOWN_ENTRY');
        }
        $lease = $this->handle('lease', LOCK_SH);
        $phase = $this->state()['phase'] ?? '';
        if ($phase === 'BASE' || ($phase === 'FORMS_ONLY' && in_array($source, ['web', 'ajax'], true))) {
            return $lease;
        }
        throw new RuntimeException('HELD');
    }

    public function close(int $milliseconds): void
    {
        if ($milliseconds < 1 || $milliseconds > 900000 || $this->owner !== null) {
            throw new RuntimeException('INVALID_DURATION');
        }
        $this->owner = $this->handle('owner', LOCK_EX);
        $this->expected = $this->state();
        if ($this->expected !== ['plan' => $this->plan, 'phase' => 'BASE']) {
            throw new RuntimeException('ALREADY_BOUND');
        }
        // Publish the fence first. Existing readers must leave by themselves.
        $this->store(['plan' => $this->plan, 'phase' => 'CLOSING', 'pid' => getmypid(),
            'invocation' => bin2hex(random_bytes(16)), 'until' => hrtime(true) + $milliseconds * 1000000]);
    }

    public function checkpoint(): string
    {
        $this->checkFile('owner', $this->owner);
        $state = $this->state();
        if ($state !== $this->expected || ($state['pid'] ?? null) !== getmypid()
            || ($state['until'] ?? 0) <= hrtime(true)) {
            throw new RuntimeException('CONTROL_LOST');
        }
        if ($state['phase'] !== 'CLOSING') {
            $this->checkFile('lease', $this->lease);
        }
        return $state['phase'];
    }

    public function isolate(): void
    {
        if ($this->checkpoint() !== 'CLOSING') {
            throw new RuntimeException('WRONG_PHASE');
        }
        $this->lease = $this->handle('lease', LOCK_EX);
        $this->checkpoint();
        $this->store(array_replace($this->expected, ['phase' => 'ISOLATED']));
    }

    public function transition(string $to): void
    {
        $from = $this->checkpoint();
        if (!in_array([$from, $to], [['ISOLATED','PRIVATE_RETURN'], ['PRIVATE_RETURN','RESUMED'],
            ['RESUMED','FORMS_ONLY']], true)) {
            throw new RuntimeException('WRONG_PHASE');
        }
        $this->store(array_replace($this->expected, ['phase' => $to]));
        if ($to === 'FORMS_ONLY') {
            fclose($this->lease);
            fclose($this->owner);
        }
    }
}
