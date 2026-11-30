import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { RoleCode } from '@prisma/client';
import { canUsePersonalCalendar, calendarReadOnlyUserIds, canReadOwnGoogleAgenda, canViewAllCalendars } from '../src/lib/personal-calendar-policy';
import { calendarOAuthConfig, canConnectGoogleCalendar, calendarReadOnlyScopes, validReadOnlyCalendarScopes } from '../src/lib/google-calendar-oauth';
import { GoogleCalendarAdapter } from '../src/lib/google-calendar-adapter';
import { isLocalCalendarAppointment } from '../src/lib/personal-calendar-contract';
import { operationalNavigationAllows } from '../src/lib/operational-role-view';

const roles: RoleCode[] = ['admin', 'direzione', 'commerciale', 'consulente', 'backoffice', 'amministrazione', 'revisore', 'collaboratore_limitato'];
const actor = (role: RoleCode, userId = 'named-owner') => ({ userId, role, active: true, permissionOverrides: [{ permission: 'lead.read', allowed: false }] });
const environment = { FEATURE_INTEGRATIONS_ENABLED: 'true', GOOGLE_CALENDAR_INTEGRATION_MODE: 'enabled', GOOGLE_CALENDAR_PILOT_USER_ID: 'pilot',
  GOOGLE_CALENDAR_READONLY_USER_IDS: '["named-owner"]', GOOGLE_CALENDAR_OAUTH_CLIENT_ID: 'synthetic', GOOGLE_CALENDAR_OAUTH_CLIENT_SECRET: 'synthetic',
  APP_ORIGIN: 'http://localhost:3063', GOOGLE_CALENDAR_OAUTH_REDIRECT_URI: 'http://localhost:3063/settings/integrations/google-calendar/callback',
  GOOGLE_CALENDAR_TOKEN_KEY: Buffer.alloc(32).toString('base64') };

test('All eight active roles can use their personal agenda without granting Lead access or peer details', () => {
  for (const role of roles) {
    const user = actor(role);
    assert(canUsePersonalCalendar(user), role);
    assert(operationalNavigationAllows(role, '/calendars'), role);
    assert(canConnectGoogleCalendar(user, calendarOAuthConfig(environment)), role);
    assert(canReadOwnGoogleAgenda(user, user.userId, 'pilot', [user.userId]), role);
    assert(!canReadOwnGoogleAgenda(user, 'another-owner', 'pilot', [user.userId, 'another-owner']), role);
    assert(!canUsePersonalCalendar({ ...user, active: false }), role);
    assert(!canConnectGoogleCalendar({ ...user, active: false }, calendarOAuthConfig(environment)), role);
    assert(!canViewAllCalendars(user, { CALENDAR_SETTER_USER_ID: 'setter' }), role);
  }
  assert(canConnectGoogleCalendar({ ...actor('commerciale'), technicalRestricted: true }, calendarOAuthConfig(environment)));
  assert(!canUsePersonalCalendar({ ...actor('commerciale'), role: 'foreign' as RoleCode }));
});

test('Rollout is nominative, explicit and separate from pilot and Setter authorizations', () => {
  for (const value of ['*', 'named-owner', '[null]', '[12]', '["x","x"]', '[" x"]', '["x,y"]', '{}', '["pilot"]'])
    assert.equal(calendarOAuthConfig({ ...environment, GOOGLE_CALENDAR_READONLY_USER_IDS: value }), null, value);
  assert.deepEqual(calendarReadOnlyUserIds(undefined), []);
  assert.deepEqual(calendarReadOnlyUserIds('[]'), []);
  assert(!canConnectGoogleCalendar(actor('commerciale'), calendarOAuthConfig({ ...environment, GOOGLE_CALENDAR_READONLY_USER_IDS: undefined })));
  assert(!canConnectGoogleCalendar(actor('admin', 'not-nominated'), calendarOAuthConfig(environment)));
  assert(!canConnectGoogleCalendar(actor('commerciale', 'pilot'), calendarOAuthConfig(environment))); // original explicit Lead denial still applies to pilot
  const setter = { ...actor('commerciale', 'setter'), permissionOverrides: [] };
  assert(canViewAllCalendars(setter, { CALENDAR_SETTER_USER_ID: 'setter' }));
  assert(!canReadOwnGoogleAgenda(setter, 'named-owner', 'pilot', ['named-owner']));
});

test('Read-only scopes reject any extra write scope, missing scope or ambiguous duplicate', () => {
  assert(validReadOnlyCalendarScopes(calendarReadOnlyScopes.join(' ')));
  assert(validReadOnlyCalendarScopes([...calendarReadOnlyScopes].reverse().join(' ')));
  for (const value of ['', calendarReadOnlyScopes.slice(1).join(' '), calendarReadOnlyScopes.join(' ') + ' https://www.googleapis.com/auth/calendar.events',
    calendarReadOnlyScopes.join(' ') + ' openid']) assert(!validReadOnlyCalendarScopes(value));
});

test('A read-only adapter refuses synchronization before all provider requests, including reads', async () => {
  let calls = 0;
  const adapter = new GoogleCalendarAdapter({ userId: 'named-owner', calendarId: 'primary', accessToken: 'synthetic', readOnly: true }, async () => { calls++; throw new Error('Unexpected'); });
  for (const cancelled of [false, true]) await assert.rejects(adapter.synchronize({ id: 'synthetic', startsAt: new Date(), endsAt: new Date(), cancelled }), { message: 'DENIED' });
  assert.equal(calls, 0);
});

test('Revocation while a provider read is in flight prevents data from being returned', async () => {
  let active = true, calls = 0;
  const adapter = new GoogleCalendarAdapter({ userId: 'named-owner', calendarId: 'primary', accessToken: 'synthetic', readOnly: true,
    assertAuthorized: async () => { if (!active) throw new (await import('../src/lib/personal-calendar-contract')).CalendarError('UNCONNECTED'); } }, async () => {
    calls++; active = false; return Response.json({ calendars: { primary: { busy: [] } } });
  });
  await assert.rejects(adapter.freeBusy(new Date(), new Date()), { message: 'UNCONNECTED' });
  await assert.rejects(adapter.freeBusy(new Date(), new Date()), { message: 'UNCONNECTED' });
  assert.equal(calls, 1);
});

test('Revocation while the response body is read is checked before returning details or availability', async () => {
  for (const details of [false, true]) {
    let active = true;
    const adapter = new GoogleCalendarAdapter({ userId: 'named-owner', calendarId: 'primary', accessToken: 'synthetic', readOnly: true,
      assertAuthorized: async () => { if (!active) throw new (await import('../src/lib/personal-calendar-contract')).CalendarError('UNCONNECTED'); } }, async () => {
      const response = Response.json(details ? { accessRole: 'owner', items: [] } : { calendars: { primary: { busy: [] } } });
      const read = response.json.bind(response);
      response.json = async () => { const body = await read(); active = false; return body; };
      return response;
    });
    const from = new Date('2030-06-03T00:00:00Z'), until = new Date('2030-06-04T00:00:00Z');
    await assert.rejects(details ? adapter.listAgenda(from, until) : adapter.freeBusy(from, until), { message: 'UNCONNECTED' });
  }
});

test('Read-only Google consultation does not relabel a wholly local appointment as a synced event', () => {
  const calendar = { mode: 'GOOGLE_READ_ONLY', googleCalendarId: 'primary', credentialReference: 'GOOGLE_CALENDAR:named-owner' };
  const local = { syncState: 'LOCAL', externalEventId: null, externalEtag: null };
  assert(isLocalCalendarAppointment(calendar, local));
  assert(!isLocalCalendarAppointment({ ...calendar, mode: 'GOOGLE' }, local));
  assert(!isLocalCalendarAppointment(calendar, { ...local, externalEventId: 'linked-event' }));
  assert(!isLocalCalendarAppointment(calendar, { ...local, syncState: 'PENDING' }));
});
