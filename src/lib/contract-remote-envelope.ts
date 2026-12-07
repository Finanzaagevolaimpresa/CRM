import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { z } from 'zod';
import { ContractWorkflowError } from './contract-workspace-policy';

const envelope = z.object({ version: z.literal(1), iv: z.string().regex(/^[a-f0-9]{24}$/),
  tag: z.string().regex(/^[a-f0-9]{32}$/), ciphertext: z.string().regex(/^[a-f0-9]+$/).max(262144) }).strict();
export type RemoteEnvelope = z.infer<typeof envelope>;
export function sealContractRemote(value: unknown, key: Uint8Array, binding: string): RemoteEnvelope {
  if (key.length !== 32) throw new ContractWorkflowError('UNAVAILABLE');
  const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(binding));
  const bytes = Buffer.from(JSON.stringify(value));
  if (bytes.length > 131072) throw new ContractWorkflowError('INCOMPLETE');
  const ciphertext = Buffer.concat([cipher.update(bytes), cipher.final()]).toString('hex');
  return { version: 1, iv: iv.toString('hex'), ciphertext, tag: cipher.getAuthTag().toString('hex') };
}
export function openContractRemote(value: unknown, key: Uint8Array, binding: string): unknown {
  try {
    const sealed = envelope.parse(value);
    if (key.length !== 32) throw new Error('key');
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(sealed.iv, 'hex'));
    decipher.setAAD(Buffer.from(binding)); decipher.setAuthTag(Buffer.from(sealed.tag, 'hex'));
    return JSON.parse(Buffer.concat([decipher.update(Buffer.from(sealed.ciphertext, 'hex')), decipher.final()]).toString('utf8'));
  } catch { throw new ContractWorkflowError('INTEGRITY'); }
}
