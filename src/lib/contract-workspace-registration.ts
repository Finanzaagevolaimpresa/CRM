import type { Prisma } from '@prisma/client';
import { ContractWorkflowError } from './contract-workspace-policy';
export async function registerContractWorkspace(tx: Prisma.TransactionClient, documentId: string, ownerId: string) {
  const owner = await tx.user.findUnique({ where: { id: ownerId }, select: { active: true, deletedAt: true, role: true } });
  if (!owner?.active || owner.deletedAt || !['admin', 'commerciale'].includes(owner.role)) throw new ContractWorkflowError('DENIED');
  await tx.contractWorkspace.create({ data: { id: documentId, ownerId, currentDocumentId: documentId, version: 1 } });
  await tx.contractWorkspaceRevision.create({ data: { documentId, workspaceId: documentId, revision: 1 } });
}
