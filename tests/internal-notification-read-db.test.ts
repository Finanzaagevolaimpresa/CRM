import assert from 'node:assert/strict';
import { before, after, test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { PrismaClient } from '@prisma/client';
import { prisma } from '../src/lib/prisma';
import { getInternalNotifications, getInternalNotificationCount, markInternalNotificationRead } from '../src/lib/internal-notifications';
import { assertAiOrchestratorEphemeralDatabaseIdentity } from './db/ai-orchestrator-db-test-guard';
import { syntheticPerson } from './selective-sharing/fixtures';

const enabled = process.env.RUN_DB_TESTS === '1';
const db = new PrismaClient(), blocker = new PrismaClient();
before(async () => {
  if (!enabled) return;
  await assertAiOrchestratorEphemeralDatabaseIdentity(db);
  assert.equal(process.env.APP_ENV, 'test');
});
after(async () => { await Promise.all([db.$disconnect(), blocker.$disconnect(), prisma.$disconnect()]); });

async function dueLead(ownerId: string) {
  return db.lead.create({ data: { firstName: 'Lettura', lastName: 'Sintetica', companyName: 'Contesto sintetico iniziale',
    assignedToId: ownerId, leadSource: 'manuale', nextActionDate: new Date(Date.now() - 3_600_000), setterNextKind: 'CALLBACK' } });
}

test('Concurrent notice clicks reach the physical insert together, commit one immutable receipt and tolerate a lost response', { skip: !enabled }, async () => {
  const owner = await syntheticPerson(db, 'Destinatario concorrente sintetico', 'commerciale');
  const lead = await dueLead(owner.user.id);
  const queueBefore = await db.lead.findUniqueOrThrow({ where: { id: lead.id } });
  const notice = (await getInternalNotifications(owner.session)).find(row => row.href === `/leads/${lead.id}`)!;
  assert(notice);
  const countBefore = await getInternalNotificationCount(owner.session);
  assert.equal(await db.internalNotificationRead.count({ where: { recipientId: owner.user.id, notificationId: notice.id } }), 0);

  // The barrier is inside PostgreSQL, after each real module call has resolved
  // authorization and reached INSERT. Both the old ORM upsert and the corrected
  // conflict-safe insert must cross it; no application method is mocked.
  await db.$executeRawUnsafe(`CREATE FUNCTION test_notice_insert_barrier() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN PERFORM pg_advisory_xact_lock(196275, 1); RETURN NEW; END; $$`);
  let triggerCreated = false;
  try {
    await db.$executeRawUnsafe('CREATE TRIGGER test_notice_insert_barrier BEFORE INSERT ON "InternalNotificationRead" FOR EACH ROW EXECUTE FUNCTION test_notice_insert_barrier()');
    triggerCreated = true;
    let unlock!: () => void, signalLocked!: () => void;
    const release = new Promise<void>(resolve => { unlock = resolve; });
    const locked = new Promise<void>(resolve => { signalLocked = resolve; });
    const holder = blocker.$transaction(async tx => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(196275, 1)`;
      signalLocked();
      await release;
    }, { timeout: 20_000 });
    await Promise.race([locked, holder.then(() => { throw new Error('Barrier did not acquire its lock'); })]);
    const participants = 4;
    const clicks = Promise.allSettled(Array.from({ length: participants }, () => markInternalNotificationRead(owner.session, notice.id)));
    let waiting = 0;
    try {
      const deadline = Date.now() + 10_000;
      while (Date.now() < deadline) {
        const [row] = await db.$queryRaw<Array<{ count: number }>>`
          SELECT count(*)::integer AS count FROM pg_locks
          WHERE locktype = 'advisory' AND classid = 196275 AND objid = 1 AND objsubid = 2 AND NOT granted`;
        waiting = row.count;
        if (waiting === participants) break;
        await delay(20);
      }
    } finally { unlock(); }
    await holder;
    const outcomes = await clicks;
    assert.equal(waiting, participants, 'Every click must reach the database insert barrier');
    for (const result of outcomes) {
      if (result.status === 'rejected') throw result.reason;
      assert.equal(result.value?.href, notice.href);
    }
  } finally {
    if (triggerCreated) await db.$executeRawUnsafe('DROP TRIGGER test_notice_insert_barrier ON "InternalNotificationRead"');
    await db.$executeRawUnsafe('DROP FUNCTION test_notice_insert_barrier()');
  }

  const receipts = await db.internalNotificationRead.findMany({ where: { recipientId: owner.user.id, notificationId: notice.id } });
  assert.equal(receipts.length, 1);
  assert.equal(await getInternalNotificationCount(owner.session), countBefore - 1);
  assert.deepEqual(await db.lead.findUniqueOrThrow({ where: { id: lead.id } }), queueBefore);
  // The first response may be lost. Reopening/reloading must preserve the first
  // receipt, timestamp and snapshot while retaining the notice under Read.
  await Promise.all(Array.from({ length: 6 }, () => markInternalNotificationRead(owner.session, notice.id)));
  assert.deepEqual(await db.internalNotificationRead.findMany({ where: { recipientId: owner.user.id, notificationId: notice.id } }), receipts);
  assert.equal(await getInternalNotificationCount(owner.session), countBefore - 1);
  assert.equal((await getInternalNotifications(owner.session)).some(row => row.id === notice.id), false);
  assert.equal((await getInternalNotifications(owner.session, { state: 'read' })).filter(row => row.id === notice.id).length, 1);
});

test('Read receipts are per recipient and continue enforcing current ownership after a reassignment', { skip: !enabled }, async () => {
  const owner = await syntheticPerson(db, 'Primo destinatario sintetico', 'commerciale');
  const other = await syntheticPerson(db, 'Secondo destinatario sintetico', 'commerciale');
  const admin = await syntheticPerson(db, 'Admin notifiche sintetico', 'admin');
  const lead = await dueLead(owner.user.id);
  const notice = (await getInternalNotifications(owner.session)).find(row => row.href === `/leads/${lead.id}`)!;
  assert(notice);
  const [ownerCount, adminCount] = await Promise.all([getInternalNotificationCount(owner.session), getInternalNotificationCount(admin.session)]);
  assert.equal(await markInternalNotificationRead(other.session, notice.id), null);
  assert.equal(await db.internalNotificationRead.count({ where: { recipientId: other.user.id, notificationId: notice.id } }), 0);
  await Promise.all([markInternalNotificationRead(owner.session, notice.id), markInternalNotificationRead(admin.session, notice.id)]);
  assert.equal(await getInternalNotificationCount(owner.session), ownerCount - 1);
  assert.equal(await getInternalNotificationCount(admin.session), adminCount - 1);
  assert.equal(await db.internalNotificationRead.count({ where: { notificationId: notice.id } }), 2);
  const original = await db.internalNotificationRead.findUniqueOrThrow({ where: { recipientId_notificationId: { recipientId: owner.user.id, notificationId: notice.id } } });

  await db.lead.update({ where: { id: lead.id }, data: { assignedToId: other.user.id, companyName: 'Nuovo contesto sintetico' } });
  assert.equal(await markInternalNotificationRead(owner.session, notice.id), null);
  assert.equal((await getInternalNotifications(owner.session, { state: 'read' })).some(row => row.id === notice.id), false);
  assert.equal((await getInternalNotifications(other.session)).filter(row => row.id === notice.id).length, 1);
  const otherCount = await getInternalNotificationCount(other.session);
  await Promise.all([markInternalNotificationRead(other.session, notice.id), markInternalNotificationRead(other.session, notice.id)]);
  assert.equal(await getInternalNotificationCount(other.session), otherCount - 1);
  assert.equal(await db.internalNotificationRead.count({ where: { notificationId: notice.id } }), 3);
  assert.deepEqual(await db.internalNotificationRead.findUniqueOrThrow({ where: { id: original.id } }), original);
  assert.equal((await getInternalNotifications(admin.session, { state: 'read' })).find(row => row.id === notice.id)?.title, 'Nuovo contesto sintetico');
});
