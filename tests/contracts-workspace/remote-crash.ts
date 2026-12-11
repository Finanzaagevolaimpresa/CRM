// Separate process deliberately exits after the committed dispatch boundary.
// The payload and receipt are synthetic private fixtures, never CI artifacts.
import { readFile, writeFile } from 'node:fs/promises';
import { PrismaClient } from '@prisma/client';
import { transitionContractRemote } from '../../src/lib/contract-remote-journal';
async function main() {
  const input = JSON.parse(await readFile(process.argv[2], 'utf8'));
  const db = new PrismaClient();
  const result = await transitionContractRemote(db, input.actor, input.id, input.event,
    { ...input.runtime, encryptionKey: Buffer.from(input.runtime.encryptionKey, 'base64') });
  if (result.instructions.length !== 1 || result.instructions[0] !== 'SUBMIT_ONCE') throw new Error('CRASH_BOUNDARY_NOT_COMMITTED');
  if (input.acceptedBeforeCrash) await writeFile(input.receiptPath, JSON.stringify({ accepted: true, operationKey: result.operationKey }), { flag: 'wx' });
  process.exit(42);
}
void main().catch(() => { process.exitCode = 1; });
