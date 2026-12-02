import { createHash } from 'node:crypto';
import type { Prisma, PrismaClient } from '@prisma/client';
import { ContractWorkflowError } from './contract-workspace-policy';

export const contractSigningKind = 'SIMULATED_NOT_QUALIFIED' as const;
export const bytesSha256 = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex');
export type ContractMail = { id: string; recipient: string; purpose: 'INVITATION' | 'IDENTITY_CODE'; subject: string; text: string };
export type RemoteSignatureRequest = {
  requestId: string; original: Uint8Array; originalSha256: string; recipientSha256: string;
  versionId: string; acceptedAt: string;
};
export type RemoteSignatureResult = {
  kind: typeof contractSigningKind; originalSha256: string; recipientSha256: string; versionId: string;
  providerReference: string; signedBytes: Uint8Array; artifactSha256: string; evidence: Record<string, string>;
};
/** Real QES admission requires an independently validated original, signer,
 * provider certificate/trust status and evidence, plus compatible disclosure.
 * This interface's only supplied implementation is explicitly a simulator. */
export interface ContractSigningAdapter {
  sendMail(message: ContractMail): Promise<{ outcome: 'SIMULATED_ACCEPTED'; receipt: string }>;
  reconcileMail(id: string): Promise<{ outcome: 'SIMULATED_ACCEPTED'; receipt: string } | null>;
  sign(request: RemoteSignatureRequest): Promise<RemoteSignatureResult>;
}
export type ContractSigningRuntime = { adapter: ContractSigningAdapter };

/** Multiple independent gates: an environment flag alone cannot activate even
 * the simulator on a real database or on an externally reachable origin. */
export async function assertContractSimulation(db: PrismaClient | Prisma.TransactionClient) {
  let database: URL, origin: URL;
  try { database = new URL(process.env.DATABASE_URL ?? ''); origin = new URL(process.env.APP_ORIGIN ?? ''); }
  catch { throw new ContractWorkflowError('UNAVAILABLE'); }
  const local = (value: string) => ['127.0.0.1', 'localhost', '[::1]'].includes(value);
  if (process.env.CONTRACT_SIGNING_SIMULATION !== '1' || process.env.APP_ENV !== 'test'
    || process.env.NODE_ENV === 'production' || !local(database.hostname) || !local(origin.hostname)
    || database.pathname !== '/fai_crm_test' || origin.protocol !== 'http:'
    || (database.searchParams.get('schema') ?? 'public') !== 'public') throw new ContractWorkflowError('UNAVAILABLE');
  const [identity] = await db.$queryRawUnsafe<Array<{ name: string; sentinel: string | null }>>(
    "SELECT current_database() AS name, shobj_description(oid, 'pg_database') AS sentinel FROM pg_database WHERE datname=current_database()");
  if (identity?.name !== 'fai_crm_test' || identity.sentinel !== 'FAI_CRM_EPHEMERAL_TEST_ONLY_V1') throw new ContractWorkflowError('UNAVAILABLE');
}
export function simulatedSignature(request: RemoteSignatureRequest): RemoteSignatureResult {
  if (bytesSha256(request.original) !== request.originalSha256) throw new ContractWorkflowError('INTEGRITY');
  const evidence = { kind: contractSigningKind, requestId: request.requestId, versionId: request.versionId,
    originalSha256: request.originalSha256, recipientSha256: request.recipientSha256, acceptedAt: request.acceptedAt,
    verification: 'SIMULATED_ONLY_NO_QUALIFIED_CERTIFICATE' };
  const signedBytes = Buffer.concat([request.original, Buffer.from('\n% FIRMA SIMULATA - NON QUALIFICATA\n% ' + bytesSha256(JSON.stringify(evidence)) + '\n')]);
  return { kind: contractSigningKind, originalSha256: request.originalSha256, recipientSha256: request.recipientSha256,
    versionId: request.versionId, providerReference: 'simulated:' + request.requestId, signedBytes,
    artifactSha256: bytesSha256(signedBytes), evidence };
}
export function verifySimulatedSignature(request: RemoteSignatureRequest, result: RemoteSignatureResult) {
  const expected = simulatedSignature(request);
  if (result.kind !== contractSigningKind || result.originalSha256 !== request.originalSha256
    || result.versionId !== request.versionId || result.recipientSha256 !== request.recipientSha256
    || result.providerReference !== expected.providerReference
    || JSON.stringify(result.evidence) !== JSON.stringify(expected.evidence)
    || bytesSha256(result.signedBytes) !== result.artifactSha256
    || result.artifactSha256 !== expected.artifactSha256) throw new ContractWorkflowError('INTEGRITY');
}
