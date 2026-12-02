import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import bcrypt from 'bcryptjs';
import { PrismaClient } from '@prisma/client';
import { documentFixture } from '../operational-documents/fixture';
import { syntheticPerson } from '../selective-sharing/fixtures';
import { assertAiOrchestratorEphemeralDatabaseIdentity } from '../db/ai-orchestrator-db-test-guard';
const db = new PrismaClient();
async function main() {
  await assertAiOrchestratorEphemeralDatabaseIdentity(db);
  const password = process.env.CONTRACTS_BROWSER_PASSWORD; if (!password) throw new Error('SYNTHETIC_PASSWORD_REQUIRED');
  const passwordHash = await bcrypt.hash(password, 10), a = await documentFixture(db, passwordHash), b = await documentFixture(db, passwordHash);
  const accounting = await syntheticPerson(db, 'Amministrazione prova contratti', 'amministrazione', passwordHash);
  const backoffice = await syntheticPerson(db, 'Backoffice prova contratti', 'backoffice', passwordHash);
  const first = await a.create(), second = await b.create();
  const person = (p: typeof a.owner) => ({ id: p.user.id, email: p.user.email });
  const result = { first: first.id, second: second.id, titleA: a.company.name, titleB: b.company.name,
    ownerA: person(a.owner), ownerB: person(b.owner), admin: person(a.admin), technical: person(a.technical),
    accounting: person(accounting), backoffice: person(backoffice) };
  const root = process.env.CONTRACTS_BROWSER_FIXTURE_DIR; if (!root || !path.isAbsolute(root)) throw new Error('FIXTURE_ROOT_REQUIRED');
  await mkdir(root, { recursive: true }); await writeFile(path.join(root, 'fixture.json'), JSON.stringify(result));
  // Only the sentinel-protected synthetic database: close fixture sessions before
  // the first registry activation. Startup protection stays intact.
  await db.internalSession.updateMany({ where: { revokedAt: null }, data: { revokedAt: new Date(), revokedReason: 'INTERNAL_GLOBAL', revokedByUserId: a.admin.user.id } });
  console.log('SYNTHETIC_BROWSER_FIXTURE_READY');
}
main().catch(() => { console.error('SYNTHETIC_BROWSER_FIXTURE_FAILED'); process.exitCode = 1; }).finally(() => db.$disconnect());
