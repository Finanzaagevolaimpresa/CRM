'use server';
import { revalidatePath } from 'next/cache';
import { redirect, unstable_rethrow } from 'next/navigation';
import { requireSession } from './auth';
import { prisma } from './prisma';
import { assertTechnicalServerAction } from './technical-server-guards';
import { ContractWorkflowError } from './contract-workspace-policy';
import { inviteContractSigner, reviseContract, revokeContractInvitation, reconcileContractMail } from './contract-workspace';
import { contractSigningRuntime } from './contract-signing-runtime';

export type ContractActionState = { error?: string; link?: string | null; message?: string };
function failure(error: unknown): ContractActionState {
  unstable_rethrow(error);
  if (error instanceof ContractWorkflowError && error.code === 'UNAVAILABLE') return { error: 'Il servizio di invio e firma non è attivo. La bozza resta salvata.' };
  if (error instanceof ContractWorkflowError && error.code === 'STALE') return { error: 'Versione cambiata o invito già attivo. Ricarica la scheda e verifica il registro prima di riprovare.' };
  return { error: 'Operazione non confermata. Verifica dati, autorizzazioni e registro del contratto prima di riprovare.' };
}
export async function reviseContractAction(_state: ContractActionState, form: FormData): Promise<ContractActionState> {
  await assertTechnicalServerAction('contract-workspace-actions:reviseContractAction');
  const actor = await requireSession(); let result;
  try { result = await reviseContract(prisma, actor, { commandId: form.get('commandId'), documentId: form.get('documentId'),
    contentHash: form.get('contentHash'), content: form.get('content'), reason: form.get('reason') }); } catch (error) { return failure(error); }
  revalidatePath('/document-library', 'layout'); redirect('/document-library/' + result.id);
}
export async function inviteContractAction(_state: ContractActionState, form: FormData): Promise<ContractActionState> {
  await assertTechnicalServerAction('contract-workspace-actions:inviteContractAction');
  const actor = await requireSession();
  try {
    const result = await inviteContractSigner(prisma, actor, { commandId: form.get('commandId'), documentId: form.get('documentId'),
      contentHash: form.get('contentHash'), recipient: form.get('recipient'), signerName: form.get('signerName'),
      expiresInDays: Number(form.get('expiresInDays')), delivery: form.get('delivery'),
      previewConfirmed: form.get('previewConfirmed') === 'on', recipientConfirmed: form.get('recipientConfirmed') === 'on' }, contractSigningRuntime());
    revalidatePath('/document-library/' + String(form.get('documentId')));
    return { link: result.link, message: result.replay ? 'Richiesta già registrata. Consulta l’invito nel registro.'
      : result.delivery === 'UNKNOWN' ? 'Esito email incerto: riconcilia la ricevuta prima di un altro invio.'
      : result.delivery ? 'Email di prova registrata nella casella isolata. Nessun invio reale.'
      : 'Link personale preparato. Il destinatario dovrà verificare la propria email.' };
  } catch (error) { return failure(error); }
}
export async function revokeContractAction(_state: ContractActionState, form: FormData): Promise<ContractActionState> {
  await assertTechnicalServerAction('contract-workspace-actions:revokeContractAction');
  const actor = await requireSession();
  try {
    await revokeContractInvitation(prisma, actor, String(form.get('documentId')), String(form.get('invitationId')));
    revalidatePath('/document-library/' + String(form.get('documentId'))); return { message: 'Link revocato. Versione ed evidenze conservate.' };
  } catch (error) { return failure(error); }
}
export async function reconcileContractMailAction(_state: ContractActionState, form: FormData): Promise<ContractActionState> {
  await assertTechnicalServerAction('contract-workspace-actions:reconcileContractMailAction');
  const actor = await requireSession();
  try {
    const result = await reconcileContractMail(prisma, actor, String(form.get('documentId')), String(form.get('mailId')), contractSigningRuntime());
    revalidatePath('/document-library/' + String(form.get('documentId')));
    return { message: result ? 'Ricevuta di prova riconciliata; nessun nuovo invio.' : 'Esito ancora incerto. Nessun nuovo invio eseguito.' };
  } catch (error) { return failure(error); }
}
