import Link from 'next/link';
import type { AuthSession } from '@/lib/auth';
import { recordUpdatePermission } from '@/lib/record-update-context';
import { listDriveFolders } from '@/lib/drive-folder-library';
import { prisma } from '@/lib/prisma';
import { Card } from './ui';
import { DriveFolderList } from './drive-folder-list';

/** Ordinary and personally assigned practice pages share this projection.
 * The loader checks the current record scope again, independently of the page. */
export async function PracticeDriveFolders({ session, practiceId }: { session: AuthSession; practiceId: string }) {
  const manage = session.role === 'admin' && recordUpdatePermission(session, 'drive_folders.manage');
  const context = { kind: 'PRACTICE' as const, id: practiceId };
  const rows = await listDriveFolders(prisma, session, { context, manage }).catch(() => null);
  return <Card title="Cartella Drive della pratica" id="cartella-drive"><div className="space-y-4">
    <p>Apri il fascicolo collegato a questa pratica. Se è prevista una cartella di caricamento distinta, usa «Carica documenti in Drive» con il tuo account Google autorizzato.</p>
    {rows?.length ? <DriveFolderList rows={rows} manage={manage} context={context}/> : <p>{manage
      ? 'Associazione Drive da completare: verifica la cartella esatta della pratica e i destinatari.'
      : 'Nessuna cartella disponibile per questa pratica. L’Admin verifica associazione e destinatari.'}</p>}
    {manage && <Link className="font-bold underline" href={'/drive-folders/manage/new?practice=' + encodeURIComponent(practiceId)}>Collega cartella a questa pratica</Link>}
    <p className="text-sm">Usa il tuo account Google autorizzato. La revoca nel CRM non ritira i permessi già concessi in Drive: vanno verificati anche lì.</p>
  </div></Card>;
}
