import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { createHash } from 'node:crypto';
import { GoogleCalendarAdapter } from '../src/lib/google-calendar-adapter';

const source = readFileSync(join(process.cwd(), 'tests/personal-calendar/google-transport-guard.cjs'), 'utf8');
test('The CI server guard blocks Google before fetch, records no OAuth data and cannot load outside the test perimeter', async () => {
  const records: Record<string, unknown>[] = [];
  let delegated = 0;
  const environment = { APP_ENV: 'test', RUN_DB_TESTS: '1', AI_ORCHESTRATOR_DB_TEST_SENTINEL: 'FAI_CRM_EPHEMERAL_TEST_ONLY_V1',
    APP_ORIGIN: 'http://localhost:3059', FLOW_EVIDENCE: '/synthetic-guard-only' };
  const world = (env = environment) => ({ process: { env, pid: 123 }, URL,
    fetch: (async () => { delegated++; return new Response('synthetic-only'); }) as typeof fetch,
    require: (name: string) => {
      if (name === 'node:assert/strict') return assert;
      if (name === 'node:path') return { join };
      if (name === 'node:fs') return { appendFileSync: (_path: string, text: string) => { records.push(JSON.parse(text)); } };
      throw new Error('UNEXPECTED_GUARD_IMPORT');
    } });
  const context = world(); runInNewContext(source, context);
  for (const host of ['accounts.google.com', 'oauth2.googleapis.com', 'openidconnect.googleapis.com', 'www.googleapis.com'])
    await assert.rejects(context.fetch(new URL('https://' + host + '/secret-code-synthetic?code=DO_NOT_RECORD'), { headers: { Authorization: 'DO_NOT_RECORD' } }), /SYNTHETIC_GOOGLE_HTTP_FORBIDDEN/);
  assert.equal(delegated, 0);
  assert.equal(records.filter(row => row.event === 'GOOGLE_HTTP_BLOCKED').length, 4);
  assert(!JSON.stringify(records).includes('DO_NOT_RECORD'));
  assert(!JSON.stringify(records).includes('secret-code-synthetic'));
  await context.fetch(new URL('http://localhost:3059/api/health'));
  assert.equal(delegated, 1);
  for (const env of [{ ...environment, APP_ENV: 'production' }, { ...environment, RUN_DB_TESTS: '0' },
    { ...environment, APP_ORIGIN: 'https://real.invalid' }, { ...environment, AI_ORCHESTRATOR_DB_TEST_SENTINEL: 'wrong' }])
    assert.throws(() => runInNewContext(source, world(env)));
});

test('The callback simulator admits only a read-only agenda for its synthetic calendar and still blocks external access', async () => {
  const records: Record<string, unknown>[] = [];
  let delegated = 0;
  const environment = { APP_ENV: 'test', RUN_DB_TESTS: '1', AI_ORCHESTRATOR_DB_TEST_SENTINEL: 'FAI_CRM_EPHEMERAL_TEST_ONLY_V1',
    APP_ORIGIN: 'http://localhost:3061', DATABASE_URL: 'postgresql://synthetic:synthetic@localhost:15479/fai_crm_test',
    FLOW_EVIDENCE: '/synthetic-only', GOOGLE_CALENDAR_OAUTH_CLIENT_ID: 'synthetic-calendar-ci-client',
    GOOGLE_CALENDAR_OAUTH_CLIENT_SECRET: 'synthetic-calendar-ci-secret', GOOGLE_CALENDAR_TOKEN_KEY: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
    GOOGLE_CALENDAR_PILOT_USER_ID: 'f0000000-2026-4000-8000-000000000101' };
  const context = { process: { env: environment }, URL, URLSearchParams, Headers, Response,
    fetch: (async () => { delegated++; return new Response('synthetic-only'); }) as typeof fetch,
    require: (name: string) => {
      if (name === 'node:assert/strict') return assert;
      if (name === 'node:crypto') return { createHash };
      if (name === 'node:path') return { join };
      if (name === 'node:fs') return { appendFileSync: (_path: string, text: string) => { records.push(JSON.parse(text)); } };
      throw new Error('UNEXPECTED_GUARD_IMPORT');
    } };
  runInNewContext(readFileSync(join(process.cwd(), 'tests/calendar-callback/google-simulator.cjs'), 'utf8'), context);
  const adapter = new GoogleCalendarAdapter({ userId: environment.GOOGLE_CALENDAR_PILOT_USER_ID,
    calendarId: 'synthetic-calendar@invalid.test', accessToken: 'SYNTHETIC_ACCESS' }, context.fetch);
  assert.deepEqual(await adapter.listAgenda(new Date('2030-06-02T22:00:00Z'), new Date('2030-06-09T22:00:00Z')), []);
  assert.equal(records.filter(row => row.event === 'AGENDA_READ').length, 1);
  await assert.rejects(context.fetch('https://www.googleapis.com/calendar/v3/calendars/synthetic-calendar%40invalid.test/events', { method: 'POST' }));
  await assert.rejects(context.fetch('https://www.googleapis.com/calendar/v3/calendars/foreign/events'), /SYNTHETIC_EXTERNAL_REQUEST_FORBIDDEN/);
  await assert.rejects(context.fetch('https://third.invalid/event?code=DO_NOT_RECORD'), /SYNTHETIC_EXTERNAL_REQUEST_FORBIDDEN/);
  assert.equal(delegated, 0); assert(!JSON.stringify(records).includes('DO_NOT_RECORD'));
});
