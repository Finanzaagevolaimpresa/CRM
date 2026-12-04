import type { Prisma } from '@prisma/client';
import { z } from 'zod';
import type { AuthSession } from './auth';
import { RecordUpdateError } from './record-update-contract';
import { TechnicalAssignmentError } from './technical-assignment-errors';
import { DriveFolderError, type DriveFolderSnapshot } from './drive-folder-contract';
import { recordUpdateContext, type currentRecordUpdateUser } from './record-update-context';
import { lockTechnicalAssignmentContext } from './technical-assignment-context';
import { lockAuthorizedTechnicalAssignment } from './technical-assignment-admission';
import type { TechnicalAssignmentTransaction } from './technical-assignment-transaction';

type Tx = Prisma.TransactionClient;
type Actor = NonNullable<Awaited<ReturnType<typeof currentRecordUpdateUser>>>;
export const driveFolderContext = z.object({ kind: z.enum(['CLIENT', 'PRACTICE']),
  id: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/) }).strict();
export type DriveFolderContext = z.infer<typeof driveFolderContext>;
function deny(): never { throw new DriveFolderError('DENIED'); }

/** Stable IDs and the existing ownership epochs bind the exact practice and
 * its parents. Neither a name nor a folder guessed from the client is a link. */
export async function folderPractice(tx: Tx, practiceId: string, clientId: string) {
  const context = await lockTechnicalAssignmentContext(tx, { kind: 'TechnicalPractice', targetId: practiceId });
  if (!context || context.clientId !== clientId) deny();
  const practice = await tx.technicalPractice.findUnique({ where: { id: practiceId }, select: { title: true } });
  if (!practice) deny();
  return { id: practiceId, title: practice.title, contextSha256: context.contextSha256 };
}
export async function currentFolderPractice(tx: Tx, row: DriveFolderSnapshot) {
  if (!row.practice) return true;
  const context = await lockTechnicalAssignmentContext(tx, { kind: 'TechnicalPractice', targetId: row.practice.id });
  return !!context && context.clientId === row.details.clientId && context.contextSha256 === row.practice.contextSha256;
}
export async function requireFolderContext(tx: Tx, actor: Actor, context: DriveFolderContext,
  assignment?: TechnicalAssignmentTransaction) {
  if (assignment) {
    if (context.kind !== 'PRACTICE' || assignment.current.userId !== actor.id) deny();
    await lockAuthorizedTechnicalAssignment(tx, assignment, { kind: 'TechnicalPractice', targetId: context.id });
    return;
  }
  const record = await recordUpdateContext(tx, context.kind, context.id);
  if (!record.canRead(actor)) deny();
}
export function folderMatchesContext(row: DriveFolderSnapshot, context?: DriveFolderContext) {
  return !context || (context.kind === 'CLIENT' ? row.details.clientId === context.id : row.practice?.id === context.id);
}
export async function folderContextAllowed(tx: Tx, row: DriveFolderSnapshot, actor: Actor,
  assignment?: TechnicalAssignmentTransaction) {
  if (!row.practice) return !assignment;
  if (!await currentFolderPractice(tx, row)) return false;
  try {
    await requireFolderContext(tx, actor, { kind: 'PRACTICE', id: row.practice.id }, assignment);
    return true;
  } catch (error) {
    if (folderAccessDenied(error)) return false;
    throw error;
  }
}
export function folderAccessDenied(error: unknown) {
  return (error instanceof DriveFolderError || error instanceof RecordUpdateError || error instanceof TechnicalAssignmentError) && error.code === 'DENIED';
}

// The recipient transaction reloads the live role and scope itself. This is
// only an optimization; a caller-supplied role can never grant access.
export function mayHaveAssignedFolders(session: AuthSession, context?: DriveFolderContext) {
  return session.role !== 'admin' && context?.kind !== 'CLIENT';
}
