import { randomUUID } from 'node:crypto';
import Link from 'next/link';
import type { AuthSession } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { readContractWorkspace } from '@/lib/contract-workspace';
import { canOperateContractWorkspace, contractInvitationStatus } from '@/lib/contract-workspace-policy';
import { Card, formatDateTime } from './ui';
import { ContractInviteForm, ContractRevisionForm, ContractRevokeForm, ContractReconcileForm } from './contract-workspace-forms';
export async function ContractWorkspacePanel({ session, documentId, contentHash, content, confirmed, email, signerName }:
  { session: AuthSession; documentId: string; contentHash: string; content: string; confirmed: boolean; email: string; signerName: string }) {
  if (!canOperateContractWorkspace(session)) return null;
  const data = await readContractWorkspace(prisma, session, documentId);
  const current = !data || data.workspace.currentDocumentId === documentId;
  return <section className="crm-space-y-6" aria-label="Gestione e firma del contratto">
    <Card title="Versioni del contratto"><p>{data ? 'Revisione ' + (data.revisions.find(row => row.documentId === documentId)?.revision ?? '') : 'Bozza storica conservata'} · {current ? 'Versione corrente' : 'Versione precedente, non inviabile'}</p>
      {data && <ul className="mt-3 space-y-2">{data.revisions.map(row => <li key={row.documentId}><Link className="font-bold underline" href={'/document-library/' + row.documentId}>Revisione {row.revision}</Link> · {formatDateTime(row.createdAt)}</li>)}</ul>}</Card>
    {current && <Card title="Modifica e salva in bozza"><ContractRevisionForm documentId={documentId} contentHash={contentHash} commandId={randomUUID()} content={content}/></Card>}
    {current && confirmed && <Card title="Invia al firmatario"><ContractInviteForm documentId={documentId} contentHash={contentHash} commandId={randomUUID()} email={email} signerName={signerName}/></Card>}
    <Card title="Inviti, ricevute e firma">{data?.invitations.length ? data.invitations.map(invite => <div key={invite.id} className="mb-4 rounded-xl border p-4">
      <p className="font-bold">{contractInvitationStatus(invite, new Date())}</p><p>{invite.signerName} · {invite.recipient}</p><p>Scadenza: {formatDateTime(invite.expiresAt)}</p>
      {invite.mails.map(mail => <div key={mail.id} className="mt-2"><p>{mail.purpose === 'INVITATION' ? 'Invito' : 'Verifica destinatario'}: {mail.outcome === 'SIMULATED_ACCEPTED' ? 'Email di prova registrata, nessun invio reale' : 'Esito da riconciliare'}</p>
        {['PENDING', 'UNKNOWN'].includes(mail.outcome) && <ContractReconcileForm documentId={documentId} mailId={mail.id}/>}</div>)}
      {invite.evidence && <div className="mt-3"><strong>Firma simulata — non qualificata</strong><p>Originale ed evidenze conservati nel fascicolo. Questa prova non aggiorna lo stato legale dell’incarico.</p>
        {session.role === 'admin' && <a className="font-bold underline" href={'/documents/' + invite.evidence.artifactDocumentId + '/download'}>Scarica artefatto della prova</a>}</div>}
      {!invite.revokedAt && <ContractRevokeForm documentId={documentId} invitationId={invite.id}/>}
    </div>) : <p>Nessun invito registrato per questo contratto.</p>}</Card>
  </section>;
}
