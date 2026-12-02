import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { ContractWorkflowError } from './contract-workspace-policy';
import { simulatedSignature, type ContractSigningRuntime, type ContractMail } from './contract-signing-adapter';

/** No SMTP, provider SDK, fetch, or real credential is reachable from this adapter.
 * The outbox is private test data, deliberately excluded from CI artifacts. */
export function contractSigningRuntime(): ContractSigningRuntime {
  const root = process.env.CONTRACT_SIGNING_TEST_OUTBOX;
  if (process.env.CONTRACT_SIGNING_SIMULATION !== '1' || process.env.APP_ENV !== 'test'
    || process.env.NODE_ENV === 'production' || !root || !path.isAbsolute(root)) throw new ContractWorkflowError('UNAVAILABLE');
  return { adapter: {
    async sendMail(mail: ContractMail) {
      if (!/^[a-f0-9-]{36}$/.test(mail.id) || !mail.recipient.endsWith('.invalid.test')) throw new ContractWorkflowError('UNAVAILABLE');
      await mkdir(root, { recursive: true, mode: 0o700 });
      const target = path.join(root, mail.id + '.json'), payload = JSON.stringify(mail);
      try { await writeFile(target, payload, { flag: 'wx', mode: 0o600 }); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST' || await readFile(target, 'utf8') !== payload) throw error;
      }
      return { outcome: 'SIMULATED_ACCEPTED', receipt: 'simulated:' + mail.id };
    },
    async reconcileMail(id: string) {
      if (!/^[a-f0-9-]{36}$/.test(id)) throw new ContractWorkflowError('DENIED');
      try {
        const saved = JSON.parse(await readFile(path.join(root, id + '.json'), 'utf8'));
        return saved.id === id ? { outcome: 'SIMULATED_ACCEPTED', receipt: 'simulated:' + id } : null;
      } catch { return null; }
    },
    async sign(request) { return simulatedSignature(request); },
  } };
}
