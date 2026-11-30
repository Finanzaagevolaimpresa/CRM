import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { before, after, test } from 'node:test';
import { PrismaClient, type RoleCode } from '@prisma/client';
import { assertAiOrchestratorEphemeralDatabaseIdentity } from './db/ai-orchestrator-db-test-guard';
import { syntheticPerson, syntheticSession } from './selective-sharing/fixtures';
import { beginGoogleCalendarConnection, completeGoogleCalendarConnection, cancelGoogleCalendarConnection, connectedCalendarAdapter,
  disconnectReadOnlyGoogleCalendar, calendarReadOnlyScopes, type CalendarOAuthConfig } from '../src/lib/google-calendar-oauth';
import { saveCalendarAvailability, saveLeadAppointment, updateLocalCalendarAppointment, synchronizeLeadAppointment } from '../src/lib/personal-calendar';
import { defaultCalendarAvailability } from '../src/lib/personal-calendar-contract';

const db = new PrismaClient(), enabled = process.env.RUN_DB_TESTS === '1', options = { skip: !enabled };
before(async () => { if (enabled) { assert.equal(process.env.APP_ENV, 'test'); await assertAiOrchestratorEphemeralDatabaseIdentity(db); } });
after(async () => { await db.$disconnect(); });
type Person = Awaited<ReturnType<typeof syntheticPerson>>;
const roles: RoleCode[] = ['admin', 'direzione', 'commerciale', 'consulente', 'backoffice', 'amministrazione', 'revisore', 'collaboratore_limitato'];
async function fixture(rolesToCreate: RoleCode[] = ['commerciale', 'consulente']) {
  const people = await Promise.all(rolesToCreate.map(role => syntheticPerson(db, 'Calendar extension synthetic ' + role, role)));
  const config: CalendarOAuthConfig = { clientId: 'synthetic-extension', clientSecret: 'synthetic-only', key: randomBytes(32),
    redirectUri: 'http://localhost:3063/settings/integrations/google-calendar/callback', pilotUserId: 'unrelated-pilot-synthetic', readOnlyUserIds: people.map(p => p.user.id) };
  return { people, config };
}
async function start(person: Person, config: CalendarOAuthConfig) {
  const url = new URL(await beginGoogleCalendarConnection(db, person.session, config));
  assert.deepEqual(url.searchParams.get('scope')!.split(' '), [...calendarReadOnlyScopes]);
  assert.equal(url.searchParams.get('include_granted_scopes'), 'false');
  return { state: url.searchParams.get('state')!, code: 'synthetic-authorization-code', challenge: url.searchParams.get('code_challenge')! };
}
function fake(person: Person, settings: { subject?: string; scope?: string; onExchange?: () => Promise<void>; onRead?: () => Promise<void> } = {}) {
  const calls: { method: string; path: string; grant: string | null }[] = [];
  let revoked = false, busy = false, expectedChallenge: string | undefined;
  const calendarId = 'primary-' + person.user.id;
  const transport: typeof fetch = async (input, init) => {
    const url = new URL(String(input)), method = init?.method ?? 'GET', fields = new URLSearchParams(String(init?.body ?? ''));
    calls.push({ method, path: url.pathname, grant: fields.get('grant_type') });
    if (url.href === 'https://oauth2.googleapis.com/token') {
      if (fields.get('grant_type') === 'authorization_code' && expectedChallenge)
        assert.equal(createHash('sha256').update(fields.get('code_verifier') ?? '').digest('base64url'), expectedChallenge);
      await settings.onExchange?.();
      if (revoked) return Response.json({ error: 'invalid_grant' }, { status: 400 });
      return Response.json({ access_token: 'synthetic-access-' + person.user.id, refresh_token: 'synthetic-refresh-' + person.user.id,
        token_type: 'Bearer', expires_in: 3600, scope: settings.scope ?? calendarReadOnlyScopes.join(' ') });
    }
    if (url.href === 'https://openidconnect.googleapis.com/v1/userinfo') return Response.json({ sub: settings.subject ?? 'subject-' + person.user.id });
    if (url.href === 'https://www.googleapis.com/calendar/v3/users/me/calendarList/primary') return Response.json({ id: calendarId, primary: true, accessRole: 'owner' });
    assert.equal(url.hostname, 'www.googleapis.com');
    await settings.onRead?.();
    if (revoked) return Response.json({ error: 'SYNTHETIC_PROVIDER_ERROR_DO_NOT_EXPOSE' }, { status: 401 });
    if (url.pathname.endsWith('/freeBusy')) {
      assert.equal(method, 'POST'); const body = JSON.parse(String(init?.body)); assert.deepEqual(body.items, [{ id: calendarId }]);
      return Response.json({ calendars: { [calendarId]: { busy: busy ? [{ start: body.timeMin, end: body.timeMax }] : [] } } });
    }
    assert.equal(method, 'GET'); assert.equal(url.pathname, '/calendar/v3/calendars/' + calendarId + '/events');
    return Response.json({ accessRole: 'owner', items: [] });
  };
  return { calls, transport, calendarId, expectChallenge: (value: string) => { expectedChallenge = value; },
    revoke: () => { revoked = true; }, occupy: () => { busy = true; } };
}
async function connect(person: Person, config: CalendarOAuthConfig, google = fake(person)) {
  const { state, code, challenge } = await start(person, config); google.expectChallenge(challenge);
  await completeGoogleCalendarConnection(db, person.session, { state, code }, config, google.transport);
  return google;
}
function assertNoEventWrites(calls: ReturnType<typeof fake>['calls']) {
  assert(calls.every(c => c.method === 'GET' || c.method === 'POST' && ['/token', '/calendar/v3/freeBusy'].includes(c.path)));
}

test('Every operational role can save its own bands and consent independently of Lead permission', options, async () => {
  const { people, config } = await fixture(roles);
  for (const person of people) {
    await db.userPermissionOverride.create({ data: { userId: person.user.id, permission: 'lead.read', allowed: false } });
    const calendarId = await saveCalendarAvailability(db, person.session, defaultCalendarAvailability);
    const google = await connect(person, config);
    const calendar = await db.personalCalendar.findUniqueOrThrow({ where: { id: calendarId } });
    assert.equal(calendar.mode, 'GOOGLE_READ_ONLY'); assert.equal(calendar.userId, person.user.id);
    const adapter = await connectedCalendarAdapter(db, person.user.id, config, google.transport);
    assert(!adapter.canSynchronize()); assert(adapter.owns(person.user.id, google.calendarId));
    assertNoEventWrites(google.calls);
  }
});

test('Two owners retain separate consent, state/session bindings, credentials and revocation', options, async () => {
  const { people: [a, b], config } = await fixture(), ga = fake(a), gb = fake(b);
  const attempt = await start(a, config), otherSession = await syntheticSession(db, a.user);
  ga.expectChallenge(attempt.challenge);
  const payload = { state: attempt.state, code: attempt.code };
  await assert.rejects(completeGoogleCalendarConnection(db, b.session, payload, config, gb.transport));
  await assert.rejects(completeGoogleCalendarConnection(db, otherSession.session, payload, config, ga.transport));
  assert.equal(ga.calls.length + gb.calls.length, 0);
  await completeGoogleCalendarConnection(db, a.session, payload, config, ga.transport);
  await assert.rejects(completeGoogleCalendarConnection(db, a.session, payload, config, ga.transport));
  await connect(b, config, gb);
  const beforeB = await db.googleCalendarCredential.findUniqueOrThrow({ where: { userId: b.user.id } });
  const adapterA = await connectedCalendarAdapter(db, a.user.id, config, ga.transport);
  const adapterB = await connectedCalendarAdapter(db, b.user.id, config, gb.transport);
  assert(!adapterA.owns(b.user.id, gb.calendarId));
  await disconnectReadOnlyGoogleCalendar(db, a.session);
  await disconnectReadOnlyGoogleCalendar(db, a.session); // idempotent, one audit
  await assert.rejects(adapterA.freeBusy(new Date(), new Date()), { message: 'UNCONNECTED' });
  await assert.rejects(connectedCalendarAdapter(db, a.user.id, config, ga.transport), { message: 'UNCONNECTED' });
  assert.deepEqual(await adapterB.freeBusy(new Date(), new Date()), []);
  assert.deepEqual(await db.googleCalendarCredential.findUniqueOrThrow({ where: { userId: b.user.id } }), beforeB);
  const disconnected = await db.googleCalendarCredential.findUniqueOrThrow({ where: { userId: a.user.id } });
  assert.equal(disconnected.accessTokenCiphertext, ''); assert.equal(disconnected.refreshTokenCiphertext, '');
  assert.equal(disconnected.googleSubject, 'subject-' + a.user.id);
  assert.equal(await db.auditLog.count({ where: { actorId: a.user.id, event: 'google_calendar_disconnected' } }), 1);
  await connect(a, config, ga);
  assert.deepEqual(await (await connectedCalendarAdapter(db, a.user.id, config, ga.transport)).freeBusy(new Date(), new Date()), []);
  assertNoEventWrites([...ga.calls, ...gb.calls]);
});

test('Duplicate Google identity cannot be assigned to two CRM users, including concurrent callbacks or after disconnect', options, async () => {
  const { people: [a, b], config } = await fixture(), ga = fake(a, { subject: 'shared-' + a.user.id }), gb = fake(b, { subject: 'shared-' + a.user.id });
  const results = await Promise.allSettled([connect(a, config, ga), connect(b, config, gb)]);
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
  const winner = results[0].status === 'fulfilled' ? a : b, loser = winner === a ? b : a;
  await disconnectReadOnlyGoogleCalendar(db, winner.session);
  await assert.rejects(connect(loser, config, loser === a ? ga : gb));
  assert.equal(await db.googleCalendarCredential.count({ where: { googleSubject: 'shared-' + a.user.id } }), 1);
  await assert.rejects(connect(winner, config, fake(winner, { subject: 'different-' + winner.user.id })), { message: 'STALE' });
  assertNoEventWrites([...ga.calls, ...gb.calls]);
});

test('No consent, refusal, expired attempt, disabled profile and overbroad scope all deny provider data', options, async () => {
  const { people: [a, b], config } = await fixture(), ga = fake(a);
  await assert.rejects(connectedCalendarAdapter(db, a.user.id, config, ga.transport)); assert.equal(ga.calls.length, 0);
  const denied = await start(a, config);
  await cancelGoogleCalendarConnection(db, a.session, denied.state, config);
  await assert.rejects(completeGoogleCalendarConnection(db, a.session, { state: denied.state, code: denied.code }, config, ga.transport));
  const expired = await start(a, config);
  await db.googleCalendarOAuthState.update({ where: { stateHash: createHash('sha256').update(expired.state).digest('hex') }, data: { expiresAt: new Date(0) } });
  await assert.rejects(completeGoogleCalendarConnection(db, a.session, { state: expired.state, code: expired.code }, config, ga.transport));
  const disabled = await start(a, config); await db.user.update({ where: { id: a.user.id }, data: { active: false } });
  await assert.rejects(beginGoogleCalendarConnection(db, a.session, config));
  await assert.rejects(saveCalendarAvailability(db, a.session, defaultCalendarAvailability));
  await assert.rejects(completeGoogleCalendarConnection(db, a.session, { state: disabled.state, code: disabled.code }, config, ga.transport));
  assert.equal(ga.calls.length, 0);
  const broad = fake(b, { scope: calendarReadOnlyScopes.join(' ') + ' https://www.googleapis.com/auth/calendar.events' });
  await assert.rejects(connect(b, config, broad));
  assert.equal(await db.googleCalendarCredential.count({ where: { userId: { in: [a.user.id, b.user.id] } } }), 0);
  assert.equal(broad.calls.length, 1);
});

test('Provider revocation and in-flight local disconnect require fresh individual consent', options, async () => {
  const { people: [a, b], config } = await fixture(), ga = await connect(a, config);
  ga.revoke();
  const adapter = await connectedCalendarAdapter(db, a.user.id, config, ga.transport);
  await assert.rejects(adapter.freeBusy(new Date(), new Date()), { message: 'UNCONNECTED' });
  await db.googleCalendarCredential.update({ where: { userId: a.user.id }, data: { expiresAt: new Date(0) } });
  await assert.rejects(connectedCalendarAdapter(db, a.user.id, config, ga.transport), { message: 'UNCONNECTED' });
  await connect(a, config); // explicit new OAuth attempt, never a refresh retry
  await connect(b, config);
  const during = fake(b, { onExchange: () => disconnectReadOnlyGoogleCalendar(db, b.session) });
  await assert.rejects(connect(b, config, during), { message: 'STALE' });
  assert.equal((await db.personalCalendar.findUniqueOrThrow({ where: { userId: b.user.id } })).lastTestStatus, 'DISCONNECTED');
  const revokeOwner = fake(a, { onRead: async () => { await db.user.update({ where: { id: a.user.id }, data: { active: false } }); } });
  const inFlight = await connectedCalendarAdapter(db, a.user.id, config, revokeOwner.transport);
  await assert.rejects(inFlight.freeBusy(new Date(), new Date()), { message: 'UNCONNECTED' });
  assertNoEventWrites([...ga.calls, ...during.calls, ...revokeOwner.calls]);
});

test('New read-only consent preserves local appointments; move/cancel remain local and busy or unavailable Google blocks booking', options, async () => {
  const { people: [a], config } = await fixture(['commerciale']);
  const calendarId = await saveCalendarAvailability(db, a.session, defaultCalendarAvailability);
  const lead = await db.lead.create({ data: { firstName: 'Synthetic', lastName: 'Local extension', assignedToId: a.user.id } });
  const input = { id: randomUUID(), leadId: lead.id, calendarId, expectedVersion: 0, leadVersion: lead.updatedAt.toISOString(),
    operation: 'BOOK' as const, startLocal: '2030-06-03T10:00', durationMinutes: 30 };
  const appointment = await saveLeadAppointment(db, a.session, input);
  const google = await connect(a, config);
  assert.deepEqual(await db.leadAppointment.findUniqueOrThrow({ where: { id: appointment.id } }), appointment);
  const adapter = await connectedCalendarAdapter(db, a.user.id, config, google.transport);
  const version = (await db.lead.findUniqueOrThrow({ where: { id: lead.id } })).updatedAt.toISOString();
  const move = { ...input, expectedVersion: 1, leadVersion: version, startLocal: '2030-06-03T11:00' };
  await assert.rejects(synchronizeLeadAppointment(db, a.session, appointment.id, adapter), { message: 'DENIED' });
  const moved = await updateLocalCalendarAppointment(db, a.session, move, adapter);
  assert.equal(moved.syncState, 'LOCAL'); assert.equal(moved.externalEventId, null);
  google.occupy();
  const next = { ...move, expectedVersion: moved.version, leadVersion: (await db.lead.findUniqueOrThrow({ where: { id: lead.id } })).updatedAt.toISOString(), startLocal: '2030-06-03T12:00' };
  await assert.rejects(updateLocalCalendarAppointment(db, a.session, next, adapter), { message: 'BUSY' });
  await disconnectReadOnlyGoogleCalendar(db, a.session);
  await assert.rejects(updateLocalCalendarAppointment(db, a.session, next), { message: 'UNCONNECTED' });
  const cancelled = await updateLocalCalendarAppointment(db, a.session, { ...next, operation: 'CANCEL' });
  assert.equal(cancelled.syncState, 'LOCAL'); assert.equal(cancelled.status, 'CANCELLED');
  assertNoEventWrites(google.calls);
});
