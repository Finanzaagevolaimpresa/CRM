import assert from 'node:assert/strict';
import { PrismaClient, type RoleCode } from '@prisma/client';
import { hash } from 'bcryptjs';
import { encryptCalendarSecret, calendarReadOnlyScopes } from '../../src/lib/google-calendar-oauth';
import { defaultCalendarAvailability } from '../../src/lib/personal-calendar-contract';
import { assertAiOrchestratorEphemeralDatabaseIdentity } from '../db/ai-orchestrator-db-test-guard';

export const extensionIds = { a: 'extension-owner-a', b: 'extension-owner-b', direzione: 'extension-direzione',
  revisore: 'extension-revisore', amministrazione: 'extension-amministrazione', backoffice: 'extension-backoffice',
  collaboratore_limitato: 'extension-collaboratore', disabled: 'extension-disabled' };
export async function provisionExtension(db: PrismaClient) {
  assert.equal(process.env.APP_ENV, 'test'); await assertAiOrchestratorEphemeralDatabaseIdentity(db);
  assert.deepEqual(JSON.parse(process.env.GOOGLE_CALENDAR_READONLY_USER_IDS!), [extensionIds.a, extensionIds.b]);
  const passwordHash = await hash('Synthetic-only-Extension-2030', 4);
  for (const [key, id] of Object.entries(extensionIds)) {
    const role: RoleCode = key === 'a' || key === 'disabled' ? 'commerciale' : key === 'b' ? 'consulente' : key as RoleCode;
    const user = await db.user.upsert({ where: { id }, create: { id, name: 'Agenda estesa ' + key + ' · sintetico',
      email: id + '@agenda.invalid.test', role, passwordHash, active: key !== 'disabled' }, update: {} });
    assert.equal(user.role, role);
    await db.personalCalendar.upsert({ where: { userId: id }, create: { userId: id, availability: defaultCalendarAvailability }, update: {} });
    if (!['a', 'disabled'].includes(key)) await db.userPermissionOverride.upsert({ where: { userId_permission: { userId: id, permission: 'lead.read' } },
      create: { userId: id, permission: 'lead.read', allowed: false }, update: {} });
    if (key === 'a' || key === 'b') {
      await db.personalCalendar.update({ where: { userId: id }, data: { mode: 'GOOGLE_READ_ONLY', googleCalendarId: 'primary-' + id,
        credentialReference: 'GOOGLE_CALENDAR:' + id, lastTestAt: new Date(), lastTestStatus: 'CONNECTED' } });
      await db.googleCalendarCredential.upsert({ where: { userId: id }, create: { userId: id, googleSubject: 'subject-' + id,
        accessTokenCiphertext: encryptCalendarSecret('access-' + id, 'access:' + id, Buffer.alloc(32)),
        refreshTokenCiphertext: encryptCalendarSecret('refresh-' + id, 'refresh:' + id, Buffer.alloc(32)),
        expiresAt: new Date(Date.now() + 86_400_000), scopes: calendarReadOnlyScopes.join(' ') }, update: {} });
    }
  }
  const calendar = await db.personalCalendar.findUniqueOrThrow({ where: { userId: extensionIds.a } });
  await db.lead.upsert({ where: { id: 'extension-local' }, create: { id: 'extension-local', firstName: 'Carla', lastName: 'Esempio locale',
    assignedToId: extensionIds.a, setterNextKind: 'VIDEO', nextActionDate: new Date('2030-06-03T08:00:00Z') }, update: {} });
  await db.leadAppointment.upsert({ where: { leadId: 'extension-local' }, create: { id: 'f0000000-2030-4000-8000-000000000081',
    leadId: 'extension-local', calendarId: calendar.id, startsAt: new Date('2030-06-03T08:00:00Z'), endsAt: new Date('2030-06-03T08:30:00Z'),
    status: 'BOOKED', syncState: 'LOCAL', createdById: extensionIds.a, updatedById: extensionIds.a }, update: {} });
}
