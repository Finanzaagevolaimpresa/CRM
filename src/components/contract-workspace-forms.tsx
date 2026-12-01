'use client';
import { useActionState, useState } from 'react';
import { inviteContractAction, reviseContractAction, revokeContractAction, reconcileContractMailAction } from '@/lib/contract-workspace-actions';

type Base = { documentId: string; contentHash: string; commandId: string };
const inputClass = 'w-full rounded-xl border border-slate-300 p-3';
export function ContractRevisionForm(props: Base & { content: string }) {
  const [state, action, pending] = useActionState(reviseContractAction, {});
  return <form action={action} className="space-y-3">
    {Object.entries({ documentId: props.documentId, contentHash: props.contentHash, commandId: props.commandId }).map(([name, value]) => <input key={name} type="hidden" name={name} value={value}/>)}
    <label className="block font-bold" htmlFor={'revision-text-' + props.documentId}>Testo della nuova revisione</label>
    <textarea id={'revision-text-' + props.documentId} className={inputClass + ' mt-2 font-normal leading-7'} name="content" defaultValue={props.content} rows={14} maxLength={24000} required/>
    <label className="block">Motivo della modifica<input name="reason" className={inputClass} required minLength={5} maxLength={500}/></label>
    <p className="text-sm text-slate-600">Salvare crea una nuova bozza e revoca i link precedenti. Le versioni e le firme già registrate rimangono nella cronologia.</p>
    <button disabled={pending} className="rounded-xl bg-fai-green px-5 py-3 font-bold text-white">{pending ? 'Salvataggio…' : 'Salva nuova bozza'}</button>
    {state.error && <p role="alert">{state.error}</p>}
  </form>;
}
export function ContractInviteForm(props: Base & { email: string; signerName: string }) {
  const [state, action, pending] = useActionState(inviteContractAction, {}), [copied, setCopied] = useState(false);
  return <form action={action} className="space-y-3">
    {Object.entries({ documentId: props.documentId, contentHash: props.contentHash, commandId: props.commandId }).map(([name, value]) => <input key={name} type="hidden" name={name} value={value}/>)}
    <div className="grid gap-3 md:grid-cols-2"><label>Email del destinatario<input type="email" name="recipient" defaultValue={props.email} className={inputClass} required maxLength={254}/></label>
      <label>Nome del firmatario<input name="signerName" defaultValue={props.signerName} className={inputClass} required minLength={2} maxLength={160}/></label></div>
    <label className="block">Scadenza del link<select name="expiresInDays" className={inputClass} defaultValue="7"><option value="1">1 giorno</option><option value="7">7 giorni</option><option value="30">30 giorni</option></select></label>
    <label className="block"><input type="checkbox" name="previewConfirmed" required/> Ho letto l’anteprima di questa versione.</label>
    <label className="block"><input type="checkbox" name="recipientConfirmed" required/> Confermo destinatario, firmatario e invio del link personale.</label>
    <div className="flex flex-wrap gap-3"><button name="delivery" value="EMAIL" disabled={pending} className="rounded-xl bg-fai-green px-5 py-3 font-bold text-white">Invia per email</button>
      <button name="delivery" value="LINK" disabled={pending} className="rounded-xl border px-5 py-3 font-bold">Prepara link per la firma</button></div>
    {state.message && <p role="status">{state.message}</p>}{state.error && <p role="alert">{state.error}</p>}
    {state.link && <div className="space-y-2 rounded-xl bg-slate-50 p-4"><label>Link personale<input readOnly aria-label="Link personale per la firma" className={inputClass} value={state.link}/></label>
      <button type="button" className="rounded-xl border p-3 font-bold" onClick={async () => { try { await navigator.clipboard.writeText(state.link!); setCopied(true); } catch { setCopied(false); } }}>Copia link per la firma</button>
      {copied && <span role="status" className="ml-3">Link copiato.</span>}</div>}
  </form>;
}
export function ContractRevokeForm({ documentId, invitationId }: { documentId: string; invitationId: string }) {
  const [state, action, pending] = useActionState(revokeContractAction, {});
  return <form action={action} className="mt-2"><input type="hidden" name="documentId" value={documentId}/><input type="hidden" name="invitationId" value={invitationId}/>
    <label className="mr-3"><input type="checkbox" required/> Confermo la revoca del link</label><button disabled={pending} className="rounded-xl border px-3 py-2 font-bold">Revoca link</button>
    {state.error && <p role="alert">{state.error}</p>}{state.message && <p role="status">{state.message}</p>}</form>;
}
export function ContractReconcileForm({ documentId, mailId }: { documentId: string; mailId: string }) {
  const [state, action, pending] = useActionState(reconcileContractMailAction, {});
  return <form action={action}><input type="hidden" name="documentId" value={documentId}/><input type="hidden" name="mailId" value={mailId}/>
    <button disabled={pending} className="rounded-xl border px-3 py-2 font-bold">Verifica ricevuta senza reinviare</button>
    {state.error && <p role="alert">{state.error}</p>}{state.message && <p role="status">{state.message}</p>}</form>;
}
