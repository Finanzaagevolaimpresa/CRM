/* Isolated test preload: no real provider request may leave this process. */
/* eslint-disable @typescript-eslint/no-require-imports -- Node --require entry point. */
const assert = require('node:assert/strict');
const { appendFileSync } = require('node:fs');
const { join } = require('node:path');
assert.equal(process.env.APP_ENV, 'test');
assert.equal(process.env.RUN_DB_TESTS, '1');
assert.equal(process.env.AI_ORCHESTRATOR_DB_TEST_SENTINEL, 'FAI_CRM_EPHEMERAL_TEST_ONLY_V1');
assert.equal(process.env.GOOGLE_CALENDAR_PILOT_USER_ID, 'f0000000-2026-4000-8000-000000000301');
assert(['localhost','127.0.0.1'].includes(new URL(process.env.DATABASE_URL).hostname));
assert.equal(new URL(process.env.DATABASE_URL).pathname, '/fai_crm_test');
assert(['localhost','127.0.0.1'].includes(new URL(process.env.APP_ORIGIN).hostname));
assert(process.env.AGENDA_EVIDENCE);
const record = event => appendFileSync(join(process.env.AGENDA_EVIDENCE, 'provider-boundary.jsonl'), JSON.stringify({ event }) + '\n');
const original = globalThis.fetch;
const sampleEvents = [
  { id: 'agenda-linked-crm', status: 'confirmed', summary: 'Appuntamento CRM collegato',
    start: { dateTime: '2030-06-03T07:00:00Z' }, end: { dateTime: '2030-06-03T07:45:00Z' } },
  { id: 'google-named', status: 'confirmed', summary: 'Incontro Google dimostrativo',
    description: '<p>Agenda sintetica <b>verificata</b>.</p><img src="https://third.invalid/pixel">Testo sicuro\nEmail: ospite@example.test\nSposta: https://msgsndr.com/widget/booking/synthetic-calendar?event_id=synthetic-booking\nAnnulla: https://msgsndr.com/widget/cancel-booking?event_id=synthetic-booking',
    hangoutLink: 'https://meet.google.com/abc-defg-hij',
    organizer: { displayName: 'Referente dimostrativo', email: 'pilota@example.test' },
    attendees: [{ displayName: 'Ospite di prova', email: 'ospite@example.test', responseStatus: 'accepted' },
      { displayName: 'Referente dimostrativo', email: 'pilota@example.test', self: true, responseStatus: 'accepted' }],
    reminders: { useDefault: false, overrides: [{ method: 'popup', minutes: 30 }] },
    location: 'Sala dimostrativa', htmlLink: 'https://www.google.com/calendar/event?eid=c3ludGhldGlj&provider_secret=DROP',
    start: { dateTime: '2030-06-03T09:30:00Z' }, end: { dateTime: '2030-06-03T10:30:00Z' } },
  { id: 'google-all-day', status: 'confirmed', summary: 'Giornata dimostrativa',
    start: { date: '2030-06-05' }, end: { date: '2030-06-06' } },
  { id: 'google-recurring-instance', status: 'confirmed', summary: 'Riunione ricorrente',
    start: { dateTime: '2030-06-07T08:00:00Z' }, end: { dateTime: '2030-06-07T08:30:00Z' } },
  { id: 'google-transparent', status: 'tentative', summary: 'Promemoria Google', transparency: 'transparent',
    start: { dateTime: '2030-06-07T12:00:00Z' }, end: { dateTime: '2030-06-07T12:15:00Z' } },
  { id: 'google-overlap', status: 'confirmed', summary: 'Incontro contemporaneo',
    start: { dateTime: '2030-06-03T10:00:00Z' }, end: { dateTime: '2030-06-03T11:00:00Z' } },
  { id: 'google-midnight', status: 'confirmed', summary: 'Chiusura giornata', transparency: 'transparent',
    start: { dateTime: '2030-06-07T21:59:00Z' }, end: { dateTime: '2030-06-07T22:00:00Z' } },
];
globalThis.fetch = async (input, init) => {
  const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
  const authorization = new Headers(init?.headers).get('authorization');
  const owner = ['extension-owner-a', 'extension-owner-b'].find(id => authorization === 'Bearer access-' + id);
  if (url.origin === 'https://www.googleapis.com' && owner) {
    const calendarId = 'primary-' + owner, events = url.pathname === '/calendar/v3/calendars/' + calendarId + '/events';
    assert(events || url.pathname === '/calendar/v3/freeBusy');
    assert.equal(init.method ?? 'GET', events ? 'GET' : 'POST');
    const body = events ? null : JSON.parse(init.body);
    if (body) assert.deepEqual(body.items, [{ id: calendarId }]);
    const timeMin = events ? url.searchParams.get('timeMin') : body.timeMin;
    if (timeMin === '2030-06-16T22:00:00.000Z') {
      record('EXTENSION_REVOKED'); return Response.json({ error: 'SYNTHETIC_REVOCATION_PRIVATE' }, { status: 401 });
    }
    if (events) {
      record('EXTENSION_EVENTS_READ_ONLY');
      return Response.json({ accessRole: 'owner', items: timeMin === '2030-06-02T22:00:00.000Z' ? [{
        id: 'private-event-' + owner, status: 'confirmed', summary: 'Incontro riservato titolare ' + (owner.endsWith('-a') ? 'A' : 'B'),
        description: 'Contenuto esclusivo ' + owner, location: 'Sala ' + owner,
        hangoutLink: owner.endsWith('-a') ? 'https://meet.google.com/aaa-bbbb-ccc' : 'https://meet.google.com/ddd-eeee-fff',
        htmlLink: 'https://www.google.com/calendar/event?eid=' + (owner.endsWith('-a') ? 'b3duZXJh' : 'b3duZXJi'),
        start: { dateTime: '2030-06-03T13:00:00Z' }, end: { dateTime: '2030-06-03T14:00:00Z' }
      }] : [] });
    }
    record('EXTENSION_FREEBUSY');
    return Response.json({ calendars: { [calendarId]: { busy: [{ start: '2030-06-03T13:00:00Z', end: '2030-06-03T14:00:00Z' }]
      .filter(row => row.start < body.timeMax && row.end > body.timeMin) } } });
  }
  if (url.origin === 'https://www.googleapis.com' && url.pathname === '/calendar/v3/calendars/agenda-synthetic-primary/events') {
    assert.equal(init.method ?? 'GET', 'GET'); assert.equal(init.body, undefined);
    assert.equal(new Headers(init.headers).get('authorization'), 'Bearer agenda-synthetic-access');
    for (const [key, value] of Object.entries({ singleEvents: 'true', orderBy: 'startTime', showDeleted: 'false',
      showHiddenInvitations: 'false', timeZone: 'Europe/Rome', maxResults: '250',
      fields: 'accessRole,nextPageToken,items(id,status,summary,description,location,htmlLink,transparency,start,end,hangoutLink,organizer(displayName,email),attendees(displayName,email,self,responseStatus),attendeesOmitted,reminders)' }))
      assert.equal(url.searchParams.get(key), value);
    if (['2030-06-16T22:00:00.000Z', '2030-06-23T22:00:00.000Z'].includes(url.searchParams.get('timeMin'))) {
      record('SYNTHETIC_EVENTS_UNAVAILABLE'); return Response.json({ error: 'PROVIDER_SECRET_NOT_FOR_UI' }, { status: 503 });
    }
    record('SYNTHETIC_EVENTS_READ_ONLY');
    if (url.searchParams.get('timeMin') !== '2030-06-02T22:00:00.000Z') return Response.json({ accessRole: 'owner', items: [] });
    const next = url.searchParams.get('pageToken');
    assert(next === null || next === 'synthetic-second-page');
    return Response.json({ accessRole: 'owner', items: next ? sampleEvents.slice(2) : sampleEvents.slice(0, 2),
      ...(next ? {} : { nextPageToken: 'synthetic-second-page' }) });
  }
  if (url.origin === 'https://www.googleapis.com' && url.pathname === '/calendar/v3/freeBusy' && !url.search) {
    assert.equal(init.method, 'POST'); assert.equal(new Headers(init.headers).get('authorization'), 'Bearer agenda-synthetic-access');
    const body = JSON.parse(init.body);
    assert.deepEqual(body.items, [{ id: 'agenda-synthetic-primary' }]); assert.equal(body.timeZone, 'Europe/Rome');
    assert(Number.isFinite(Date.parse(body.timeMin)) && Number.isFinite(Date.parse(body.timeMax)));
    if (body.timeMin === '2030-06-16T22:00:00.000Z') {
      record('SYNTHETIC_FREEBUSY_UNAVAILABLE'); return Response.json({}, { status: 503 });
    }
    const intervals = [{ start: '2030-06-03T07:00:00Z', end: '2030-06-03T07:45:00Z' },
      { start: '2030-06-03T09:30:00Z', end: '2030-06-03T11:00:00Z' },
      { start: '2030-06-04T07:00:00Z', end: '2030-06-04T07:15:00Z' },
      { start: '2030-06-04T22:00:00Z', end: '2030-06-05T22:00:00Z' },
      { start: '2030-06-07T08:00:00Z', end: '2030-06-07T08:30:00Z' },
      { start: '2030-06-24T10:00:00Z', end: '2030-06-24T11:00:00Z' }];
    record('SYNTHETIC_FREEBUSY');
    return Response.json({ calendars: { 'agenda-synthetic-primary': { busy: intervals.filter(row => row.start < body.timeMax && row.end > body.timeMin) } } });
  }
  if (!['localhost','127.0.0.1','[::1]'].includes(url.hostname)) {
    record('EXTERNAL_REQUEST_BLOCKED'); throw new Error('AGENDA_REAL_NETWORK_FORBIDDEN');
  }
  return original(input, init);
};
record('INSTALLED');
