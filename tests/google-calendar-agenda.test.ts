import assert from 'node:assert/strict';
import { test } from 'node:test';
import { GoogleCalendarAdapter } from '../src/lib/google-calendar-adapter';
import { googleCalendarEventDetails, googleCalendarEventUrl, uncoveredGoogleBusy, calendarDetailLink } from '../src/lib/google-calendar-events';
import { calendarDaySlices, calendarWeek } from '../src/lib/calendar-week';
import { canReadOwnGoogleAgenda } from '../src/lib/personal-calendar-policy';

const week = calendarWeek('2030-06-03');
const auth = { userId: 'synthetic-pilot', calendarId: 'synthetic/calendar', accessToken: 'synthetic-only-token' };
const event = (overrides: Record<string, unknown> = {}) => ({ id: 'one', status: 'confirmed', summary: 'Incontro sintetico',
  start: { dateTime: '2030-06-03T09:30:00Z' }, end: { dateTime: '2030-06-03T10:30:00Z' }, ...overrides });
function fake(pages: unknown[], status = 200) {
  const calls: URL[] = [];
  const transport: typeof fetch = async (input, init) => {
    const url = new URL(String(input)); calls.push(url);
    assert.equal(url.origin, 'https://www.googleapis.com');
    assert.equal(url.pathname, '/calendar/v3/calendars/synthetic%2Fcalendar/events');
    assert.equal(init?.method ?? 'GET', 'GET'); assert.equal(init?.body, undefined);
    assert.equal(init?.redirect, 'error'); assert.equal(init?.cache, 'no-store');
    assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer synthetic-only-token');
    assert.equal(url.searchParams.get('timeMin'), week.from.toISOString());
    assert.equal(url.searchParams.get('timeMax'), week.until.toISOString());
    assert.equal(url.searchParams.get('singleEvents'), 'true'); assert.equal(url.searchParams.get('orderBy'), 'startTime');
    assert.equal(url.searchParams.get('showDeleted'), 'false'); assert.equal(url.searchParams.get('timeZone'), 'Europe/Rome');
    assert.equal(url.searchParams.get('showHiddenInvitations'), 'false');
    assert(url.searchParams.get('fields')?.includes('attendees(displayName,email,self,responseStatus)'));
    assert(!url.searchParams.get('fields')?.includes('extendedProperties'));
    return Response.json(pages[Math.min(calls.length - 1, pages.length - 1)], { status });
  };
  return { adapter: new GoogleCalendarAdapter(auth, transport), calls };
}
test('the owner agenda reads all pages, expands recurrences, removes cancellations and duplicate IDs, and projects only display fields', async () => {
  const first = event({ summary: '<b>Incontro &amp; prova</b>', description: '<p>Testo</p><img src="https://third.invalid/pixel">Solo testo',
    htmlLink: 'https://www.google.com/calendar/event?eid=c3ludGhldGlj&access_token=DROP#fragment',
    location: 'Sala test', attendees: [{ email: 'NEVER_EXPOSE' }], organizer: { email: 'NEVER_EXPOSE' },
    extendedProperties: { private: { secret: 'NEVER_EXPOSE' } } });
  const { adapter, calls } = fake([
    { accessRole: 'owner', items: [first, { id: 'cancelled', status: 'cancelled' }], nextPageToken: 'page-two' },
    { accessRole: 'owner', items: [first, event({ id: 'recurrence-two', start: { dateTime: '2030-06-04T09:30:00Z' },
      end: { dateTime: '2030-06-04T10:30:00Z' } }), event({ id: 'outside', start: { dateTime: '2030-06-10T09:30:00Z' },
      end: { dateTime: '2030-06-10T10:30:00Z' } })] },
  ]);
  const rows = await adapter.listAgenda(week.from, week.until);
  assert.equal(rows.length, 2); assert.equal(calls.length, 2); assert.equal(calls[1].searchParams.get('pageToken'), 'page-two');
  assert.equal(rows[0].title, 'Incontro & prova'); assert.equal(rows[0].description, 'Testo\nSolo testo');
  assert.equal(rows[0].url, 'https://www.google.com/calendar/event?eid=c3ludGhldGlj');
  const detail = googleCalendarEventDetails(rows[0]);
  assert(!('id' in detail)); assert(!JSON.stringify(detail).includes('NEVER_EXPOSE'));
  assert(!JSON.stringify(detail).includes('access_token')); assert(!JSON.stringify(detail).includes('<img'));
});
test('all-day end dates remain exclusive through spring and autumn DST, while timed events retain explicit offsets', async () => {
  for (const [date, next, hours] of [['2026-03-29', '2026-03-30', 23], ['2026-10-25', '2026-10-26', 25]] as const) {
    const range = calendarWeek(date);
    const adapter = new GoogleCalendarAdapter(auth, async () => Response.json({ accessRole: 'owner',
      items: [event({ start: { date }, end: { date: next }, summary: '' })] }));
    const [row] = await adapter.listAgenda(range.from, range.until);
    assert.equal((row.endsAt.getTime() - row.startsAt.getTime()) / 3_600_000, hours);
    assert.deepEqual(calendarDaySlices(range, row.startsAt, row.endsAt), [{ date, time: 'Tutto il giorno', continuation: false }]);
    assert.match(row.when, /Tutto il giorno/); assert.equal(row.title, 'Evento senza titolo');
  }
  const adapter = new GoogleCalendarAdapter(auth, async () => Response.json({ accessRole: 'owner',
    items: [event({ start: { dateTime: '2026-10-25T02:45:00+02:00' }, end: { dateTime: '2026-10-25T02:15:00+01:00' } })] }));
  const range = calendarWeek('2026-10-25'), [row] = await adapter.listAgenda(range.from, range.until);
  assert.equal((row.endsAt.getTime() - row.startsAt.getTime()) / 60_000, 30);
  assert.match(row.when, /CEST|GMT\+2/); assert.match(row.when, /CET|GMT\+1/);
});
test('unsafe or malformed Google links are never rendered and extra parameters cannot leak to the original event', () => {
  for (const url of [undefined, 'javascript:alert(1)', 'https://calendar.google.com.evil.invalid/calendar/event?eid=a',
    'https://evil.invalid/calendar/event?eid=a', 'https://u:p@calendar.google.com/calendar/event?eid=a',
    'http://calendar.google.com/calendar/event?eid=a', 'https://calendar.google.com/calendar/event?eid=a&eid=b',
    'https://calendar.google.com/calendar/event?eid=%0D%0A', 'https://calendar.google.com/calendar/other?eid=a',
    'https://calendar.google.com:8443/calendar/event?eid=a']) assert.equal(googleCalendarEventUrl(url), null, url);
  assert.equal(googleCalendarEventUrl('https://calendar.google.com/calendar/event?eid=c3ludGhldGlj==&secret=drop'),
    'https://calendar.google.com/calendar/event?eid=c3ludGhldGlj%3D%3D');
});
test('an incomplete or uncertain list fails as a whole without exposing provider errors or retrying writes', async () => {
  const cases = [
    [{ accessRole: 'freeBusyReader', items: [event()] }],
    [{ accessRole: 'owner', items: [event({ start: { date: '2030-02-30' }, end: { date: '2030-03-01' } })] }],
    [{ accessRole: 'owner', items: [event({ end: { dateTime: '2030-06-03T09:00:00Z' } })] }],
    [{ accessRole: 'owner', items: [event()], nextPageToken: 'loop' }],
    [{ accessRole: 'owner', items: [event()], nextPageToken: 'second' }, { accessRole: 'owner', items: [event({ summary: 'changed' })] }],
    [{ accessRole: 'owner', items: [event()], nextPageToken: 'second' }, { accessRole: 'owner', items: [{ id: 'one', status: 'cancelled' }] }],
    [{ accessRole: 'owner', items: [event()], nextPageToken: 'second' }, { accessRole: 'owner', items: [event({
      start: { dateTime: '2030-06-10T09:30:00Z' }, end: { dateTime: '2030-06-10T10:30:00Z' } })] }],
    [{ error: { message: 'PROVIDER_SECRET_ERROR' } }],
  ];
  for (const pages of cases) {
    const { adapter, calls } = fake(pages);
    await assert.rejects(adapter.listAgenda(week.from, week.until), { message: 'UNCERTAIN' });
    assert(calls.length <= 2);
  }
  for (const status of [401, 403, 429, 503]) await assert.rejects(fake([{ error: 'PROVIDER_SECRET_ERROR' }], status).adapter.listAgenda(week.from, week.until), { message: status === 401 || status === 403 ? 'UNCONNECTED' : 'UNCERTAIN' });
  const many = fake(Array.from({ length: 11 }, (_, i) => ({ accessRole: 'owner', items: [event()], nextPageToken: 'page-' + i })));
  await assert.rejects(many.adapter.listAgenda(week.from, week.until), { message: 'UNCERTAIN' }); assert.equal(many.calls.length, 10);
  const malformed = new GoogleCalendarAdapter(auth, async () => new Response('not json PROVIDER_SECRET_ERROR'));
  await assert.rejects(malformed.listAgenda(week.from, week.until), { message: 'UNCERTAIN' });
});
test('unknown free/busy portions remain anonymous and transparent events never subtract busy time', async () => {
  const rows = await fake([{ accessRole: 'owner', items: [event()] }]).adapter.listAgenda(week.from, week.until);
  const merged = [{ startsAt: new Date('2030-06-03T09:00:00Z'), endsAt: new Date('2030-06-03T11:00:00Z') }];
  const result = uncoveredGoogleBusy(merged, rows);
  assert.equal(result.length, 2);
  assert.equal(result[0].endsAt.toISOString(), '2030-06-03T09:30:00.000Z');
  assert.equal(result[1].startsAt.toISOString(), '2030-06-03T10:30:00.000Z');
  assert.deepEqual(uncoveredGoogleBusy(merged, [{ ...rows[0], availability: 'free' }]), merged);
  assert.deepEqual(uncoveredGoogleBusy([{ startsAt: rows[0].startsAt, endsAt: rows[0].endsAt }], rows), []);
});
test('Google event details belong only to the active configured commercial pilot viewing their own calendar', () => {
  const actor = { userId: auth.userId, role: 'commerciale' as const, active: true, permissionOverrides: [] };
  assert(canReadOwnGoogleAgenda(actor, actor.userId, auth.userId));
  assert(!canReadOwnGoogleAgenda(actor, 'another-calendar', auth.userId));
  assert(!canReadOwnGoogleAgenda({ ...actor, userId: 'setter' }, auth.userId, auth.userId));
  assert(!canReadOwnGoogleAgenda({ ...actor, role: 'admin' }, auth.userId, auth.userId));
  assert(!canReadOwnGoogleAgenda({ ...actor, role: 'consulente' }, auth.userId, auth.userId));
  assert(!canReadOwnGoogleAgenda({ ...actor, active: false }, auth.userId, auth.userId));
  assert(!canReadOwnGoogleAgenda({ ...actor, technicalRestricted: true }, auth.userId, auth.userId));
  assert(!canReadOwnGoogleAgenda({ ...actor, permissionOverrides: [{ permission: 'lead.read', allowed: false }] }, auth.userId, auth.userId));
  assert(!canReadOwnGoogleAgenda(actor, auth.userId, undefined));
});

test('own event details include sanitized people, Meet and reminders without granting booking authority', async () => {
  const [row] = await fake([{ accessRole: 'owner', items: [event({
    description: '<script>UNTRUSTED_SCRIPT</script><a href="https://msgsndr.com/widget/booking/synthetic?event_id=example">Sposta</a>',
    hangoutLink: 'https://meet.google.com/abc-defg-hij?authuser=1',
    organizer: { displayName: '<b>Organizzatore</b>', email: 'owner@example.test' },
    attendees: [{ displayName: 'Ospite', email: 'guest@example.test', responseStatus: 'accepted' },
      { email: 'evil\r\n@example.test', responseStatus: 'declined' }],
    attendeesOmitted: true, reminders: { useDefault: false, overrides: [{ method: 'popup', minutes: 30 }] },
  })] }]).adapter.listAgenda(week.from, week.until);
  assert.equal(row.meet, 'https://meet.google.com/abc-defg-hij');
  assert.equal(row.organizer, 'Organizzatore');
  assert.deepEqual(row.attendees[0], { name: 'Ospite', email: 'guest@example.test', self: false, response: 'Confermato' });
  assert.equal(row.attendees[1].email, null); assert.equal(row.attendeesOmitted, true);
  assert.deepEqual(row.reminders, ['Notifica · 30 minuti prima']);
  assert(!row.description?.includes('UNTRUSTED_SCRIPT'));
  assert(row.description?.includes('https://msgsndr.com/widget/booking/synthetic?event_id=example'));
  for (const raw of ['javascript:alert(1)', 'https://meet.google.com.evil.test/abc-defg-hij',
    'https://u:p@meet.google.com/abc-defg-hij', 'https://msgsndr.com/widget/cancel-booking?event_id=one&event_id=two',
    'https://msgsndr.com/widget/cancel-booking?event_id=one&token=private', 'https://msgsndr.com/other?event_id=one',
    'https://msgsndr.com/widget/booking/synthetic?event_id=one#fragment', 'https://msgsndr.com:8443/widget/cancel-booking?event_id=one'])
    assert.equal(calendarDetailLink(raw), null, raw);
  assert.equal(calendarDetailLink('https://msgsndr.com/widget/cancel-booking?event_id=synthetic'),
    'https://msgsndr.com/widget/cancel-booking?event_id=synthetic');
});
