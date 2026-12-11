/** Provider-independent protocol. The admitted evidence remains explicitly
 * simulated; network effects are not performed by this reducer. The durable
 * qualification service journals transitions before invoking its simulator. */
import { z } from 'zod';
import { canonicalSha256 as hash } from './canonical-json';
import { canAccessOwnedContract, contractDigest, contractRecipient } from './contract-workspace-policy';

const id = z.string().uuid();
export const activationPlan = z.object({
  commandId: id, workspaceId: id, documentId: id, revision: z.number().int().positive(),
  contentHash: contractDigest, originalSha256: contractDigest, ownerId: z.string().min(1), ownerEpoch: z.number().int().positive(),
  recipients: z.array(z.object({ identityId: id, email: contractRecipient, order: z.number().int().positive() }).strict()).min(1).max(10),
  sender: z.object({ address: contractRecipient, replyTo: contractRecipient, configurationRevision: z.number().int().positive() }).strict(),
  messageHash: contractDigest, expiresAt: z.string().datetime(), delivery: z.enum(['EMAIL', 'LINK']),
  providerContractHash: contractDigest, previewConfirmed: z.literal(true), recipientConfirmed: z.literal(true),
}).strict().superRefine((p, ctx) => {
  if (new Set(p.recipients.map(r => r.identityId)).size !== p.recipients.length
    || new Set(p.recipients.map(r => r.email)).size !== p.recipients.length)
    ctx.addIssue({ code: 'custom', message: 'DUPLICATE_SIGNER' });
});
export type ActivationPlan = z.infer<typeof activationPlan>;
export type CurrentAuthority = {
  actor: Parameters<typeof canAccessOwnedContract>[0]; ownerId: string; ownerEpoch: number; ownerActive: boolean;
  workspaceId: string; documentId: string; revision: number; contentHash: string;
  senderRevision: number; providerContractHash: string;
};
function denied(): never { throw new Error('ACTIVATION_SPEC_DENIED'); }
function integrity(): never { throw new Error('ACTIVATION_SPEC_INTEGRITY'); }
export function prepareActivation(raw: unknown, current: CurrentAuthority, now: Date) {
  const plan = activationPlan.parse(raw);
  if (!Number.isFinite(now.getTime()) || new Date(plan.expiresAt) <= now || !current.ownerActive
    || !canAccessOwnedContract(current.actor, current.ownerId) || plan.ownerId !== current.ownerId
    || plan.ownerEpoch !== current.ownerEpoch || plan.workspaceId !== current.workspaceId
    || plan.documentId !== current.documentId || plan.revision !== current.revision || plan.contentHash !== current.contentHash
    || plan.sender.configurationRevision !== current.senderRevision || plan.providerContractHash !== current.providerContractHash) denied();
  return { plan, confirmationDigest: hash(plan), operationKey: hash({ commandId: plan.commandId, plan: hash(plan) }) };
}
export type SyntheticIntent = {
  protocol: 'CONTRACT_PHASE_A_SIMULATED_ONLY'; key: string; binding: string; originalSha256: string;
  signerSetHash: string; expiresAt: string;
  stage: 'PREPARED' | 'SUBMITTING' | 'UNKNOWN' | 'WAITING_SIGNER' | 'ARCHIVE_PENDING' | 'ARCHIVED' | 'REVOKED' | 'REVIEW_REQUIRED';
  localAccess: boolean; cancellation: 'NONE' | 'REQUIRED' | 'UNKNOWN' | 'CONFIRMED';
  delivery: 'EMAIL' | 'LINK'; mail: 'NOT_SENT' | 'ACCEPTED' | 'DELIVERED'; mailReference: string | null; remoteReference: string | null;
  artifact: { sha256: string; evidenceHash: string } | null;
  events: Record<string, string>; version: number;
};
export function createSyntheticIntent(prepared: ReturnType<typeof prepareActivation>, confirmedDigest: string): SyntheticIntent {
  if (prepared.confirmationDigest !== hash(prepared.plan) || confirmedDigest !== prepared.confirmationDigest
    || prepared.operationKey !== hash({ commandId: prepared.plan.commandId, plan: hash(prepared.plan) })) denied();
  return { protocol: 'CONTRACT_PHASE_A_SIMULATED_ONLY', key: prepared.operationKey, binding: confirmedDigest,
    originalSha256: prepared.plan.originalSha256, signerSetHash: hash(prepared.plan.recipients), expiresAt: prepared.plan.expiresAt,
    stage: 'PREPARED', localAccess: true, cancellation: 'NONE', delivery: prepared.plan.delivery,
    mail: 'NOT_SENT', mailReference: null, remoteReference: null,
    artifact: null, events: {}, version: 0 };
}
const eventBase = { id, binding: contractDigest };
const terminalReference = {
  reference: z.string().regex(/^synthetic:[A-Za-z0-9_-]+$/),
  // Required to establish a previously unknown reference. Existing receipts
  // already bound by ACCEPTED may omit it; a supplied key must always match.
  operationKey: contractDigest.optional(), authenticated: z.literal(true),
};
export const syntheticEvent = z.discriminatedUnion('type', [
  z.object({ ...eventBase, type: z.literal('SUBMIT') }).strict(),
  z.object({ ...eventBase, type: z.literal('TIMEOUT') }).strict(),
  z.object({ ...eventBase, type: z.literal('RECONCILE') }).strict(),
  z.object({ ...eventBase, type: z.literal('ACCEPTED'), reference: z.string().regex(/^synthetic:[A-Za-z0-9_-]+$/), authenticated: z.literal(true) }).strict(),
  z.object({ ...eventBase, type: z.literal('MAIL_ACCEPTED'), reference: z.string().regex(/^synthetic:[A-Za-z0-9_-]+$/), authenticated: z.literal(true) }).strict(),
  z.object({ ...eventBase, type: z.literal('DELIVERED'), reference: z.string(), authenticated: z.literal(true) }).strict(),
  z.object({ ...eventBase, ...terminalReference, type: z.literal('SIGNATURE'),
    kind: z.literal('SIMULATED_NOT_QUALIFIED'), originalSha256: contractDigest, signerSetHash: contractDigest,
    artifactSha256: contractDigest, evidenceHash: contractDigest, independentlyVerified: z.boolean() }).strict(),
  z.object({ ...eventBase, type: z.literal('ARCHIVED'), artifactSha256: contractDigest, evidenceHash: contractDigest,
    originalVerified: z.literal(true) }).strict(),
  z.object({ ...eventBase, type: z.literal('ARCHIVE_FAILED') }).strict(),
  z.object({ ...eventBase, type: z.literal('REVOKE') }).strict(),
  z.object({ ...eventBase, ...terminalReference, type: z.literal('CANCELLED') }).strict(),
]);
export type SyntheticEvent = z.infer<typeof syntheticEvent>;
export type NextInstruction = 'SUBMIT_ONCE' | 'QUERY_BY_OPERATION_KEY' | 'RETRIEVE_AND_ARCHIVE' | 'REQUEST_CANCELLATION' | 'MANUAL_REVIEW';
export function syntheticAccessCurrent(intent: SyntheticIntent, now: Date) {
  return Number.isFinite(now.getTime()) && intent.localAccess && new Date(intent.expiresAt) > now;
}

/** Withdraw signer access without discarding evidence already verified for this
 * revision. Returns true only for the first cancellation request. */
function closeLocalAccess(intent: SyntheticIntent) {
  if (!intent.localAccess) return false;
  intent.localAccess = false;
  if (intent.stage === 'ARCHIVE_PENDING' || intent.stage === 'ARCHIVED') return false;
  const submitted = intent.stage !== 'PREPARED';
  intent.stage = 'REVOKED';
  if (!submitted || intent.cancellation !== 'NONE') return false;
  intent.cancellation = 'REQUIRED';
  return true;
}

/** A terminal observation can be the first response to a submitted operation.
 * It must attest that exact operation key; this never invents an ACCEPTED event
 * or grants access. A real adapter must authenticate this correlation itself. */
function bindTerminalReference(intent: SyntheticIntent, evidence: { reference: string; operationKey?: string }) {
  if (evidence.operationKey !== undefined && evidence.operationKey !== intent.key) integrity();
  if (intent.remoteReference !== null) {
    if (intent.remoteReference !== evidence.reference) integrity();
    return;
  }
  const submitted = ['SUBMITTING', 'UNKNOWN'].includes(intent.stage)
    || intent.stage === 'REVOKED' && intent.cancellation !== 'NONE';
  if (!submitted || evidence.operationKey !== intent.key) integrity();
  intent.remoteReference = evidence.reference;
}

/** Called under an atomic journal compare-and-swap in the harness. A real
 * adapter must authenticate observations and independently validate signatures;
 * booleans in this specification are NOT an HTTP callback verification method.
 * The complete signer set includes order, so a subset or reordered evidence
 * cannot complete a multisigner version.
 */
export function reduceSyntheticIntent(previous: SyntheticIntent, raw: unknown, now: Date) {
  if (previous.protocol !== 'CONTRACT_PHASE_A_SIMULATED_ONLY' || !Number.isFinite(now.getTime())) denied();
  const event = syntheticEvent.parse(raw), eventHash = hash(event), instructions: NextInstruction[] = [];
  if (event.binding !== previous.binding) integrity();
  if (Object.hasOwn(previous.events, event.id)) {
    if (previous.events[event.id] !== eventHash) integrity();
    return { intent: previous, instructions, replay: true };
  }
  const next = structuredClone(previous);
  if (Object.keys(next.events).length >= 256) denied();
  const expired = new Date(next.expiresAt) <= now;
  if (expired) closeLocalAccess(next);
  switch (event.type) {
    case 'SUBMIT':
      if (next.stage !== 'PREPARED' || !next.localAccess) denied();
      next.stage = 'SUBMITTING'; instructions.push('SUBMIT_ONCE'); break;
    case 'TIMEOUT':
      if (next.cancellation === 'REQUIRED') next.cancellation = 'UNKNOWN';
      else if (next.stage === 'SUBMITTING') next.stage = 'UNKNOWN';
      else denied();
      break;
    case 'RECONCILE':
      if (next.stage === 'PREPARED') denied();
      if (next.stage === 'ARCHIVE_PENDING') instructions.push('RETRIEVE_AND_ARCHIVE');
      else if (next.stage !== 'ARCHIVED' && next.cancellation !== 'CONFIRMED') instructions.push('QUERY_BY_OPERATION_KEY');
      break;
    case 'ACCEPTED':
      if (next.remoteReference === event.reference && ['WAITING_SIGNER', 'ARCHIVE_PENDING', 'ARCHIVED'].includes(next.stage)) break;
      if (next.cancellation === 'CONFIRMED' && next.remoteReference === event.reference) break;
      if (!['SUBMITTING', 'UNKNOWN', 'REVOKED'].includes(next.stage) || next.remoteReference && next.remoteReference !== event.reference) integrity();
      next.remoteReference = event.reference;
      if (next.localAccess) next.stage = 'WAITING_SIGNER';
      else { next.cancellation = 'REQUIRED'; instructions.push('REQUEST_CANCELLATION'); }
      break;
    case 'MAIL_ACCEPTED':
      if (next.delivery !== 'EMAIL' || next.stage === 'PREPARED' || next.mailReference && next.mailReference !== event.reference) integrity();
      next.mailReference = event.reference;
      if (next.mail === 'NOT_SENT') next.mail = 'ACCEPTED';
      break;
    case 'DELIVERED':
      if (!next.mailReference || next.mailReference !== event.reference) integrity();
      next.mail = 'DELIVERED'; break;
    case 'SIGNATURE':
      if (event.originalSha256 !== next.originalSha256
        || event.signerSetHash !== next.signerSetHash || !event.independentlyVerified) integrity();
      bindTerminalReference(next, event);
      if (next.artifact) {
        if (next.artifact.sha256 !== event.artifactSha256 || next.artifact.evidenceHash !== event.evidenceHash) integrity();
        if (['ARCHIVE_PENDING', 'ARCHIVED'].includes(next.stage)) break;
      }
      if (!next.localAccess || !['SUBMITTING', 'UNKNOWN', 'WAITING_SIGNER'].includes(next.stage)) {
        next.stage = next.localAccess ? 'REVIEW_REQUIRED' : 'REVOKED'; instructions.push('MANUAL_REVIEW'); break;
      }
      next.artifact = { sha256: event.artifactSha256, evidenceHash: event.evidenceHash };
      next.stage = 'ARCHIVE_PENDING'; instructions.push('RETRIEVE_AND_ARCHIVE'); break;
    case 'ARCHIVED':
      if (next.stage !== 'ARCHIVE_PENDING' || next.artifact?.sha256 !== event.artifactSha256
        || next.artifact?.evidenceHash !== event.evidenceHash) integrity();
      next.stage = 'ARCHIVED'; break;
    case 'ARCHIVE_FAILED':
      if (next.stage !== 'ARCHIVE_PENDING') denied();
      break;
    case 'REVOKE':
      if (closeLocalAccess(next)) instructions.push('REQUEST_CANCELLATION');
      break;
    case 'CANCELLED':
      if (next.localAccess || next.cancellation === 'NONE') integrity();
      bindTerminalReference(next, event);
      next.cancellation = 'CONFIRMED'; break;
  }
  next.events[event.id] = eventHash; next.version++;
  return { intent: next, instructions, replay: false };
}
