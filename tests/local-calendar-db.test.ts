import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { PrismaClient } from '@prisma/client';
import { assertAiOrchestratorEphemeralDatabaseIdentity } from './db/ai-orchestrator-db-test-guard';
import { syntheticPerson } from './selective-sharing/fixtures';
import { saveCalendarAvailability, saveLeadAppointment, updateLocalCalendarAppointment } from '../src/lib/personal-calendar';
import { defaultCalendarAvailability, type AppointmentCommand } from '../src/lib/personal-calendar-contract';

const db = new PrismaClient(), options = { skip: process.env.RUN_DB_TESTS !== '1' };
let calls = 0;
const originalFetch = globalThis.fetch;
before(async () => {
  if (options.skip) return;
  assert.equal(process.env.APP_ENV, 'test'); await assertAiOrchestratorEphemeralDatabaseIdentity(db);
  globalThis.fetch = async () => { calls++; throw new Error('LOCAL_AGENDA_EXTERNAL_HTTP_FORBIDDEN'); };
});
after(async () => { globalThis.fetch = originalFetch; assert.equal(calls, 0); await db.$disconnect(); });
async function fixture() {
  const owner = await syntheticPerson(db, 'Agenda locale · sintetico', 'commerciale');
  const calendarId = await saveCalendarAvailability(db, owner.session, defaultCalendarAvailability);
  const lead = await db.lead.create({ data: { firstName: 'Evento', lastName: 'Locale sintetico', assignedToId: owner.user.id } });
  const input: AppointmentCommand = { id: randomUUID(), leadId: lead.id, calendarId, expectedVersion: 0,
    leadVersion: lead.updatedAt.toISOString(), operation: 'BOOK', startLocal: '2030-06-03T10:00', durationMinutes: 30 };
  const appointment = await saveLeadAppointment(db, owner.session, input);
  const command = async (patch: Partial<AppointmentCommand> = {}): Promise<AppointmentCommand> => {
    const [row, record] = await Promise.all([db.leadAppointment.findUniqueOrThrow({ where: { id: appointment.id } }), db.lead.findUniqueOrThrow({ where: { id: lead.id } })]);
    return { ...input, leadVersion: record.updatedAt.toISOString(), expectedVersion: row.version, startLocal: '2030-06-03T12:00', ...patch };
  };
  const state = async () => ({ lead: await db.lead.findUniqueOrThrow({ where: { id: lead.id } }),
    appointment: await db.leadAppointment.findUniqueOrThrow({ where: { id: appointment.id } }),
    audits: await db.auditLog.count({ where: { entityType: 'Lead', entityId: lead.id } }) });
  return { owner, lead, calendarId, appointment, input, command, state };
}

test('Local agenda moves and cancels the same CRM event, preserves history and makes replay harmless without any provider', options, async () => {
  const f = await fixture(), move = await f.command();
  const moved = await updateLocalCalendarAppointment(db, f.owner.session, move);
  assert.equal(moved.id, f.appointment.id); assert.equal(moved.generation, f.appointment.generation);
  assert.equal(moved.version, 2); assert.equal(moved.startsAt.toISOString(), '2030-06-03T10:00:00.000Z');
  const afterMove = await f.state();
  await updateLocalCalendarAppointment(db, f.owner.session, move); assert.deepEqual(await f.state(), afterMove);
  const cancel = await f.command({ operation: 'CANCEL' });
  await updateLocalCalendarAppointment(db, f.owner.session, cancel);
  const afterCancel = await f.state();
  assert.equal(afterCancel.appointment.status, 'CANCELLED'); assert.equal(afterCancel.appointment.syncState, 'LOCAL');
  assert.equal(afterCancel.appointment.version, 3); assert.equal(afterCancel.lead.nextActionDate, null);
  await updateLocalCalendarAppointment(db, f.owner.session, cancel); assert.deepEqual(await f.state(), afterCancel);
  assert.equal(await db.leadAppointment.count({ where: { leadId: f.lead.id } }), 1);
  await assert.rejects(updateLocalCalendarAppointment(db, f.owner.session, await f.command()), { message: 'DENIED' });
});

test('Local agenda refuses provider bindings, residual credentials and unknown sync states before saving', options, async () => {
  for (const kind of ['mode', 'calendar', 'reference', 'event', 'etag', 'pending', 'credential']) {
    const f = await fixture();
    if (kind === 'mode') await db.personalCalendar.update({ where: { id: f.calendarId }, data: { mode: 'GOOGLE' } });
    if (kind === 'calendar') await db.personalCalendar.update({ where: { id: f.calendarId }, data: { googleCalendarId: 'synthetic-external' } });
    if (kind === 'reference') await db.personalCalendar.update({ where: { id: f.calendarId }, data: { credentialReference: 'synthetic-reference' } });
    if (kind === 'event') await db.leadAppointment.update({ where: { id: f.appointment.id }, data: { externalEventId: 'synthetic-external-event' } });
    if (kind === 'etag') await db.leadAppointment.update({ where: { id: f.appointment.id }, data: { externalEtag: 'synthetic-etag' } });
    if (kind === 'pending') await db.leadAppointment.update({ where: { id: f.appointment.id }, data: { syncState: 'PENDING' } });
    if (kind === 'credential') await db.googleCalendarCredential.create({ data: { userId: f.owner.user.id, googleSubject: 'synthetic-' + f.owner.user.id,
      accessTokenCiphertext: 'unusable-synthetic-only', refreshTokenCiphertext: 'unusable-synthetic-only', expiresAt: new Date(0), scopes: 'synthetic-only' } });
    const before = await f.state();
    for (const operation of ['BOOK', 'CANCEL'] as const)
      await assert.rejects(updateLocalCalendarAppointment(db, f.owner.session, await f.command({ operation })), { message: 'DENIED' });
    assert.deepEqual(await f.state(), before);
  }
});

test('Local agenda rechecks actual owner access, technical restriction, explicit denial, expired and revoked sessions', options, async () => {
  const f = await fixture(), other = await syntheticPerson(db, 'Altro referente · sintetico', 'commerciale');
  const input = await f.command(), before = await f.state();
  await assert.rejects(updateLocalCalendarAppointment(db, other.session, input));
  await assert.rejects(updateLocalCalendarAppointment(db, { ...f.owner.session, expiresAt: 0 }, input));
  await db.userPermissionOverride.create({ data: { userId: f.owner.user.id, permission: 'lead.write', allowed: false } });
  await assert.rejects(updateLocalCalendarAppointment(db, f.owner.session, input));
  const readDenied = await fixture();
  await db.userPermissionOverride.create({ data: { userId: readDenied.owner.user.id, permission: 'lead.read', allowed: false } });
  await assert.rejects(updateLocalCalendarAppointment(db, readDenied.owner.session, await readDenied.command()));
  const tech = await fixture();
  await db.userPermissionOverride.create({ data: { userId: tech.owner.user.id, permission: 'technical.write', allowed: true } });
  await assert.rejects(updateLocalCalendarAppointment(db, tech.owner.session, await tech.command()));
  const revoked = await fixture();
  await db.internalSession.update({ where: { id: revoked.owner.session.sessionId! }, data: { revokedAt: new Date() } });
  await assert.rejects(updateLocalCalendarAppointment(db, revoked.owner.session, await revoked.command()));
  assert.deepEqual(await f.state(), before);
});

test('Local agenda preserves slot checks, stale versions and single-winner concurrency without creating appointments', options, async () => {
  const f = await fixture();
  const other = await db.lead.create({ data: { firstName: 'Secondo', lastName: 'Sintetico', assignedToId: f.owner.user.id } });
  await saveLeadAppointment(db, f.owner.session, { ...f.input, id: randomUUID(), leadId: other.id,
    leadVersion: other.updatedAt.toISOString(), startLocal: '2030-06-03T11:00' });
  const before = await f.state();
  await assert.rejects(updateLocalCalendarAppointment(db, f.owner.session, await f.command({ startLocal: '2030-06-03T11:00' })), { message: 'BUSY' });
  for (const startLocal of ['2030-03-31T02:30', '2030-10-27T02:30', '2030-02-30T10:00'])
    await assert.rejects(updateLocalCalendarAppointment(db, f.owner.session, await f.command({ startLocal })), { message: 'INVALID' });
  await assert.rejects(updateLocalCalendarAppointment(db, f.owner.session, await f.command({ startLocal: '2030-06-03T06:00' })), { message: 'OUTSIDE_HOURS' });
  assert.deepEqual(await f.state(), before);
  const input = await f.command();
  const results = await Promise.allSettled([updateLocalCalendarAppointment(db, f.owner.session, input),
    updateLocalCalendarAppointment(db, f.owner.session, { ...input, startLocal: '2030-06-03T14:00' })]);
  assert.equal(results.filter(row => row.status === 'fulfilled').length, 1);
  assert.equal((await f.state()).appointment.version, 2);
  await assert.rejects(updateLocalCalendarAppointment(db, f.owner.session, { ...input, startLocal: '2030-06-03T15:00' }), { message: 'STALE' });
  const fresh = await db.lead.create({ data: { firstName: 'Senza appuntamento', lastName: 'Sintetico', assignedToId: f.owner.user.id } });
  await assert.rejects(updateLocalCalendarAppointment(db, f.owner.session, { ...f.input, id: randomUUID(), leadId: fresh.id, leadVersion: fresh.updatedAt.toISOString() }), { message: 'DENIED' });
  assert.equal(await db.leadAppointment.count({ where: { leadId: fresh.id } }), 0);
});
