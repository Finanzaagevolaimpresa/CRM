import type { Prisma } from '@prisma/client';
import { verifiedAcquisitionEvent } from './lead-acquisition-contract';

// BusinessInboxEvent.envelopeJson is canonical and immutable. Filter before take/limits.
// No contact-wide exclusion: a separate ordinary receipt can still be used by the same lead.
export const ordinaryReceiptSource = {
  NOT: { envelopeJson: { contains: '"formCode":"WP19RECOVERY"' } },
} satisfies Prisma.BusinessInboxEventWhereInput;

export function isOrdinaryAcquisition(row: Parameters<typeof verifiedAcquisitionEvent>[0]) {
  const event = verifiedAcquisitionEvent(row);
  return Boolean(event && event.source.formCode !== 'WP19RECOVERY');
}
