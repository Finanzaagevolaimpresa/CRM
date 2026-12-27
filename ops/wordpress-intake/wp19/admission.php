<?php
declare(strict_types=1);

namespace FAI\WP19;

use FAI\VNX02\EventContract;
use FAI\VNX02\EventEnvelope;

// Offline qualification only. No plugin registration, HTTP endpoint, CLI entrypoint or config change.
final class Admission
{
    public const BATCH_SIZE = 24;
    public const FORM = 19;
    public const INVENTORY = [4, 6, 19];
    public const CONTINUOUS = [4];

    private const MAP = [
        'firstName' => 1, 'lastName' => 20, 'email' => 2, 'phone' => 3,
        'city' => 5, 'province' => 6, 'companyName' => 7, 'interestText' => 8,
        'message' => ['parts' => [
            ['label' => 'Attività avviata', 'field_id' => 9],
            ['label' => 'Forma dichiarata o prevista', 'field_id' => 10],
            ['label' => 'Fase', 'field_id' => 11],
            ['label' => 'Tempistica', 'field_id' => 12],
            ['label' => 'Progetto', 'field_id' => 13],
            ['label' => 'Budget indicativo', 'field_id' => 15],
        ]],
    ];

    private function __construct(private readonly string $origin, private readonly array $rows,
        private readonly string $planPin) {}

    /** Hashes must come from the independently frozen set and admission decisions, never from a POST. */
    public static function freeze(string $origin, array $rows, string $setPin, string $planPin): self
    {
        if (!preg_match('~\Ahttps://[a-z0-9.-]+\z~D', $origin) || count($rows) !== self::BATCH_SIZE) {
            throw new \RuntimeException('BATCH_SCOPE');
        }
        ksort($rows, SORT_NUMERIC);
        $keys = $decisions = [];
        foreach ($rows as $id => $row) {
            if (!is_int($id) || $id <= 0 || !is_array($row)
                || !in_array($row['decision'] ?? null, ['ADMIT', 'HOLD'], true)
                || !is_string($row['fingerprint'] ?? null)
                || !preg_match('/\A[a-f0-9]{64}\z/D', $row['fingerprint'])) {
                throw new \RuntimeException('BATCH_ITEM');
            }
            $key = $origin . '|WPFORM:19:ENTRY:' . $id;
            $keys[] = $key;
            $decisions[] = $key . '|' . $row['decision'] . '|' . $row['fingerprint'];
        }
        if (!hash_equals($setPin, hash('sha256', implode("\n", $keys)))
            || !hash_equals($planPin, hash('sha256', implode("\n", $decisions)))) {
            throw new \RuntimeException('BATCH_DRIFT');
        }
        return new self($origin, $rows, $planPin);
    }

    /** Source-side content binding. Never persist the input or expose the individual fingerprint. */
    public static function fingerprint(array $record): string
    {
        return hash('sha256', json_encode($record, JSON_THROW_ON_ERROR | JSON_UNESCAPED_UNICODE));
    }

    public function prepare(array $record, array $privacy): EventEnvelope
    {
        $id = $record['entry_id'] ?? null;
        if (($record['origin'] ?? null) !== $this->origin || ($record['form_id'] ?? null) !== self::FORM
            || !is_int($id) || !isset($this->rows[$id]) || $this->rows[$id]['decision'] !== 'ADMIT') {
            throw new \RuntimeException('OUT_OF_SCOPE');
        }
        if (!hash_equals($this->rows[$id]['fingerprint'], self::fingerprint($record))) {
            throw new \RuntimeException('SOURCE_DRIFT');
        }
        $date = $record['date'] ?? null;
        $utc = is_string($date) ? \DateTimeImmutable::createFromFormat('!Y-m-d H:i:s', $date,
            new \DateTimeZone('UTC')) : false;
        if (!$utc || $utc->format('Y-m-d H:i:s') !== $date) {
            throw new \RuntimeException('SOURCE_DATE');
        }
        $fields = $record['fields'] ?? null;
        $ids = [1, 2, 3, 5, 6, 7, 8, 9, 10, 11, 12, 13, 15, 16, 17, 18, 20];
        foreach ($ids as $key) {
            $value = $fields[$key]['value'] ?? null;
            if (!is_string($value) || trim($value) === '') {
                throw new \RuntimeException('SOURCE_FIELD');
            }
        }
        if (!filter_var(trim($fields[2]['value']), FILTER_VALIDATE_EMAIL)
            || !preg_match('/\A\+?[0-9]{7,15}\z/D', str_replace([' ','.','(',')','-'], '', $fields[3]['value']))) {
            throw new \RuntimeException('CONTACT_INVALID');
        }

        if ($this->origin !== 'https://wp19.synthetic.invalid' || PHP_SAPI !== 'cli'
            || ($privacy['service']['field_id'] ?? null) !== 18) {
            throw new \RuntimeException('UNQUALIFIED_PROFILE');
        }
        // A missing answer on a form that did ask is never evidence of non-collection.
        $actual = array_keys($fields);
        sort($actual, SORT_NUMERIC);
        if ($actual === $ids && ($privacy['marketing'] ?? null) === ['decision' => 'NOT_COLLECTED']) {
            $decision = 'NOT_COLLECTED';
        } elseif ($actual === [...$ids, 9019] && ($privacy['marketing']['field_id'] ?? null) === 9019
            && !array_key_exists('decision', $privacy['marketing'])) {
            $decision = match ($fields[9019]['value'] ?? null) {
                'SYNTHETIC_MARKETING_GRANTED' => 'GRANTED',
                'SYNTHETIC_MARKETING_DENIED' => 'DENIED',
                default => throw new \RuntimeException('UNQUALIFIED_PROFILE'),
            };
        } else {
            throw new \RuntimeException('SEPARATE_MARKETING_EVIDENCE_MISSING');
        }
        $envelope = EventContract::create($fields, self::FORM, $id, [
            'form_code' => 'WP19RECOVERY', 'form_version' => 'r1.' . $this->planPin,
            'field_map' => self::MAP, 'privacy' => $privacy, 'catalog_reference' => null,
        ], $utc);
        $parsed = EventContract::parseAndVerify($envelope->body);
        if ($parsed->event['privacy']['marketing']['decision'] !== $decision) {
            throw new \RuntimeException('UNQUALIFIED_DECISION');
        }
        return $parsed;
    }
}
