import { z } from 'zod';
import { isTechnicalAccount } from './technical-confidentiality';

export class ContractWorkflowError extends Error {
  constructor(readonly code: 'DENIED' | 'STALE' | 'INCOMPLETE' | 'UNAVAILABLE' | 'EXPIRED' | 'REVOKED' | 'RATE_LIMITED' | 'UNKNOWN' | 'INTEGRITY') {
    super('CONTRACT_WORKFLOW_' + code);
  }
}
export const contractDigest = z.string().regex(/^[a-f0-9]{64}$/);
export const contractSecret = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
export const contractRecipient = z.string().trim().email().max(254).transform(value => value.toLowerCase());
export const contractInvitationCommand = z.object({
  commandId: z.string().uuid(), documentId: z.string().uuid(), contentHash: contractDigest,
  recipient: contractRecipient, signerName: z.string().trim().min(2).max(160),
  expiresInDays: z.union([z.literal(1), z.literal(7), z.literal(30)]), delivery: z.enum(['LINK', 'EMAIL']),
  previewConfirmed: z.literal(true), recipientConfirmed: z.literal(true),
}).strict();
export const contractRevisionCommand = z.object({
  commandId: z.string().uuid(), documentId: z.string().uuid(), contentHash: contractDigest,
  content: z.string().trim().min(10).max(24000), reason: z.string().trim().min(5).max(500),
}).strict();
type Actor = { role: string; id?: string; userId?: string; active?: boolean; technicalRestricted?: boolean;
  permissionOverrides?: readonly { permission: string; allowed: boolean }[] };
export function canOperateContractWorkspace(actor: Actor) {
  return actor.active !== false && !isTechnicalAccount(actor) && ['admin', 'commerciale'].includes(actor.role)
    && !actor.permissionOverrides?.some(row => ['contract.read', 'contract.write'].includes(row.permission) && !row.allowed);
}
export function canAccessOwnedContract(actor: Actor, ownerId: string) {
  return canOperateContractWorkspace(actor) && (actor.role === 'admin' || (actor.id ?? actor.userId) === ownerId);
}
export function canExportContract(actor: Actor) {
  return actor.active !== false && actor.role === 'admin' && !isTechnicalAccount(actor)
    && !actor.permissionOverrides?.some(row => ['contract.read', 'document.download'].includes(row.permission) && !row.allowed);
}
export function contractInvitationStatus(invitation: { revokedAt: Date | null; expiresAt: Date; consumedAt: Date | null }, now: Date) {
  if (invitation.revokedAt) return 'Revocato';
  if (invitation.consumedAt) return 'Firma simulata registrata';
  if (invitation.expiresAt <= now) return 'Scaduto';
  return 'In attesa del destinatario';
}
