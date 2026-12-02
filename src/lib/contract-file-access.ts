import type { Prisma } from '@prisma/client';
import type { FinancialDocumentMetadata } from './financial-privacy-policy';
import { financialDocumentRequirements } from './financial-privacy-policy';
import { canExportContract } from './contract-workspace-policy';

/** All binary variants, including inline PDF and archived versions, are exports.
 * Classification is insufficient: historical links and protected artifacts count. */
export async function canReadContractBinary(tx: Pick<Prisma.TransactionClient, 'contract' | 'practiceFormalization'>,
  actor: Parameters<typeof canExportContract>[0], document: FinancialDocumentMetadata & { id: string }) {
  if (canExportContract(actor)) return true;
  if (financialDocumentRequirements(document).contract || /^contract-(original|simulated)-/.test(document.id)) return false;
  const [contract, formalization] = await Promise.all([
    tx.contract.count({ where: { signedDocumentId: document.id } }),
    tx.practiceFormalization.count({ where: { signedDocumentId: document.id } }),
  ]);
  return !contract && !formalization;
}

/** A copied attachment cannot bypass the binary boundary by losing its document ID. */
export async function canReadContractAttachment(tx: Prisma.TransactionClient,
  actor: Parameters<typeof canExportContract>[0], file: { fileName: string | null; sha256: string }) {
  if (canExportContract(actor)) return true;
  if (financialDocumentRequirements(file).contract) return false;
  const versions = await tx.documentVersion.findMany({ where: { checksum: file.sha256 }, select: { documentId: true } });
  const documents = await tx.document.findMany({ where: { OR: [
    { checksum: file.sha256 }, { id: { in: versions.map(version => version.documentId) } },
  ] } });
  for (const document of documents) if (!await canReadContractBinary(tx, actor, document)) return false;
  return true;
}
