<?php
declare(strict_types=1);

use FAI\VNX02\EventContract;
use FAI\WP19\Admission;

require_once __DIR__ . '/../../ops/wordpress-intake/wp19/admission.php';
if (PHP_SAPI !== 'cli') { throw new RuntimeException('CLI_ONLY'); }
require_once __DIR__ . '/../php/vnx02-bootstrap.php';

const SITE = 'https://wp19.synthetic.invalid';
const FIRST = 910001;
const LAST = FIRST + 23;
function check19(bool $ok, string $label): void
{
    if (!$ok) { throw new RuntimeException('WP19_' . $label); }
}
function rejects19(callable $fn, string $label): void
{
    try { $fn(); } catch (RuntimeException $e) { check19($e->getMessage() === $label, $label); return; }
    throw new RuntimeException('UNEXPECTED_ACCEPT_' . $label);
}

function fixture19(int $id, bool $explicit): array
{
    $values = [
        1 => 'Test ' . $id, 2 => "case$id@example.invalid", 3 => '+3900000' . $id,
        5 => 'Comune sintetico', 6 => 'XX', 7 => 'Progetto ' . $id, 8 => 'Settore prova',
        9 => 'In valutazione', 10 => 'Da decidere', 11 => 'Ideazione', 12 => 'In seguito',
        13 => 'Richiesta sintetica', 15 => 'Fascia non puntuale',
        16 => 'OMITTED_16', 17 => 'OMITTED_17', 18 => 'SYNTHETIC_SERVICE_ACCEPTED', 20 => 'Test',
    ];
    // Structural counterfactual, never imputed to an entry. Absent in the observed form.
    if ($explicit) { $values[9019] = 'SYNTHETIC_MARKETING_DENIED'; }
    return ['origin' => SITE, 'form_id' => 19, 'entry_id' => $id,
        'date' => '2026-12-10 08:00:00', 'fields' => array_map(fn($v) => ['value' => $v], $values)];
}

function privacy19(bool $explicit = true): array
{
    $p = vnx02_synthetic_config()['forms'][900001]['privacy'];
    $p['service']['field_id'] = 18;
    $p['marketing']['field_id'] = 9019;
    if (!$explicit) { $p['marketing'] = ['decision' => 'NOT_COLLECTED']; }
    return $p;
}

function fixtures19(bool $explicit = true, ?array $replacement = null, ?int $hold = null): Admission
{
    $rows = $keys = $decisions = [];
    foreach (range(FIRST, LAST) as $id) {
        $record = ($replacement['entry_id'] ?? null) === $id ? $replacement : fixture19($id, $explicit);
        $fp = Admission::fingerprint($record);
        $key = SITE . '|WPFORM:19:ENTRY:' . $id;
        $decision = $hold === $id ? 'HOLD' : 'ADMIT';
        $rows[$id] = ['decision' => $decision, 'fingerprint' => $fp];
        $keys[] = $key;
        $decisions[] = $key . '|' . $decision . '|' . $fp;
    }
    $set = hash('sha256', implode("\n", $keys));
    $plan = hash('sha256', implode("\n", $decisions));
    if ($hold !== null) {
        $modified = $rows;
        $modified[$hold]['decision'] = 'ADMIT';
        rejects19(fn() => Admission::freeze(SITE, $modified, $set, $plan), 'BATCH_DRIFT');
        rejects19(fn() => Admission::freeze(SITE, $rows, str_repeat('0', 64), $plan), 'BATCH_DRIFT');
        rejects19(fn() => Admission::freeze(SITE, array_slice($rows, 1, null, true), $set, $plan), 'BATCH_SCOPE');
    }
    return Admission::freeze(SITE, $rows, $set, $plan);
}

function cases19(): void
{
    $absent = fixtures19(false);
    $positive = fixtures19();
    $held = fixtures19(true, null, LAST);
    $p = privacy19();
    foreach (range(FIRST, LAST) as $id) {
        rejects19(fn() => $absent->prepare(fixture19($id, false), $p), 'SEPARATE_MARKETING_EVIDENCE_MISSING');
        $plain = $absent->prepare(fixture19($id, false), privacy19(false));
        check19($plain->event['privacy']['marketing'] === ['decision' => 'NOT_COLLECTED'], 'ABSENCE');
        rejects19(fn() => $positive->prepare(fixture19($id, true), privacy19(false)), 'SEPARATE_MARKETING_EVIDENCE_MISSING');
        $item = $positive->prepare(fixture19($id, true), $p);
        $data = $item->event['payload'];
        check19($item->event['source']['submissionId'] === 'WPFORM:19:ENTRY:' . $id
            && $item->event['occurredAt'] === '2026-12-10T08:00:00.000Z'
            && $data['firstName'] === 'Test ' . $id && $data['lastName'] === 'Test'
            && $data['companyName'] === 'Progetto ' . $id && $data['province'] === 'XX'
            && $data['city'] === 'Comune sintetico' && $data['interestText'] === 'Settore prova'
            && $data['email'] === "case$id@example.invalid" && $data['phone'] === '+3900000' . $id
            && str_contains($data['message'], 'Fascia non puntuale')
            && !str_contains($item->body, 'OMITTED_') && !isset($data['requestedAmount'])
            && !isset($data['campaignPlatform']), 'MAP');
    }
    rejects19(fn() => $held->prepare(fixture19(LAST, true), $p), 'OUT_OF_SCOPE');
    $f = fixture19(FIRST, true);
    foreach ([['form_id', 4], ['form_id', 6], ['origin', 'https://other.invalid'],
        ['entry_id', 0], ['entry_id', (string) FIRST], ['entry_id', LAST + 1]] as [$field, $bad]) {
        $r = $f;
        $r[$field] = $bad;
        rejects19(fn() => $positive->prepare($r, $p), 'OUT_OF_SCOPE');
    }
    foreach (array_keys($f['fields']) as $field) {
        $r = $f;
        unset($r['fields'][$field]);
        rejects19(fn() => fixtures19(true, $r)->prepare($r, $p),
            $field === 9019 ? 'SEPARATE_MARKETING_EVIDENCE_MISSING' : 'SOURCE_FIELD');
    }
    foreach ([2, 3] as $idx) {
        $r = $f;
        $r['fields'][$idx]['value'] = 'bad';
        rejects19(fn() => $positive->prepare($r, $p), 'SOURCE_DRIFT');
        rejects19(fn() => fixtures19(true, $r)->prepare($r, $p), 'CONTACT_INVALID');
    }
    $r = $f;
    $r['date'] = '2026-02-31 00:00:00';
    rejects19(fn() => fixtures19(true, $r)->prepare($r, $p), 'SOURCE_DATE');
    $r = $f;
    $r['fields'][18]['value'] = 'SYNTHETIC_SERVICE_REFUSED';
    rejects19(fn() => fixtures19(true, $r)->prepare($r, $p), 'VNX02_PRIVACY_MAPPING_INVALID');
    $r = $f;
    $r['fields'][9019]['value'] = 'SYNTHETIC_MARKETING_GRANTED';
    check19(fixtures19(true, $r)->prepare($r, $p)->event['privacy']['marketing']['decision'] === 'GRANTED', 'GRANT');
    $r['fields'][9019]['value'] = 'unknown';
    rejects19(fn() => fixtures19(true, $r)->prepare($r, $p), 'UNQUALIFIED_PROFILE');
    $p['marketing']['field_id'] = 18;
    rejects19(fn() => $positive->prepare($f, $p), 'SEPARATE_MARKETING_EVIDENCE_MISSING');
    $v4 = EventContract::create(vnx02_synthetic_fields(), 4, FIRST, vnx02_synthetic_config()['forms'][900001]);
    check19($v4->businessKeyDigest !== $positive->prepare($f, privacy19())->businessKeyDigest, 'COLLISION');
    echo "PASS 24 NOT_COLLECTED, documented choices, missing answer denied, drift, hold and collisions\n";
}
if (realpath($_SERVER['SCRIPT_FILENAME']) === __FILE__) { cases19(); }
