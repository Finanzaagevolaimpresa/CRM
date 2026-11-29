import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isLocalCalendarAppointment } from '../src/lib/personal-calendar-contract';

test('Agenda editing requires a wholly local appointment, not just a LOCAL label', () => {
  const calendar = { mode: 'LOCAL', googleCalendarId: null, credentialReference: null };
  const appointment = { syncState: 'LOCAL', externalEventId: null, externalEtag: null };
  assert(isLocalCalendarAppointment(calendar, appointment));
  for (const patch of [{ mode: 'GOOGLE' }, { mode: 'unknown' }, { googleCalendarId: 'synthetic-external' }, { credentialReference: 'synthetic-reference' }])
    assert.equal(isLocalCalendarAppointment({ ...calendar, ...patch }, appointment), false);
  for (const patch of [{ syncState: 'PENDING' }, { syncState: 'SYNCED' }, { syncState: 'UNCERTAIN' },
    { externalEventId: 'synthetic-event' }, { externalEtag: 'synthetic-version' }])
    assert.equal(isLocalCalendarAppointment(calendar, { ...appointment, ...patch }), false);
});
