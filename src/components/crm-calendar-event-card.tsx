'use client';
import Link from 'next/link';
import { useId, useRef, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { updateLocalCalendarAppointmentAction } from '@/lib/local-calendar-actions';
import type { CalendarAppointmentDetails } from '@/lib/calendar-week';
import { romeDateTimeInput } from '@/lib/rome-date-time';
import styles from './calendar-week-grid.module.css';

export function CrmCalendarEventCard({ appointment, contact, company, href }: {
  appointment: CalendarAppointmentDetails; contact: string; company: string | null; href: string;
}) {
  const dialog = useRef<HTMLDialogElement>(null), heading = useId(), startId = useId(), durationId = useId();
  const [mode, setMode] = useState<'details' | 'edit' | 'cancel'>('details');
  const [message, setMessage] = useState(''), [pending, startTransition] = useTransition(), submitting = useRef(false);
  const router = useRouter();
  const date = new Intl.DateTimeFormat('it-IT', { timeZone: 'Europe/Rome', dateStyle: 'full', timeStyle: 'short' });
  const when = date.format(new Date(appointment.startsAt)) + ' – ' + new Intl.DateTimeFormat('it-IT', {
    timeZone: 'Europe/Rome', hour: '2-digit', minute: '2-digit' }).format(new Date(appointment.endsAt));
  const duration = (Date.parse(appointment.endsAt) - Date.parse(appointment.startsAt)) / 60_000;
  const status = appointment.status === 'CANCELLED' ? 'Annullato' : appointment.status === 'COMPLETED' ? 'Svolto' : 'Appuntamento';
  async function copy(text: string) {
    try { await navigator.clipboard.writeText(text); setMessage('Copiato negli appunti.'); }
    catch { setMessage('Copia non disponibile. Puoi selezionare e copiare il testo.'); }
  }
  function save(operation: 'BOOK' | 'CANCEL', startLocal: string, durationMinutes: number) {
    if (submitting.current) return;
    submitting.current = true; setMessage('');
    startTransition(async () => {
      try {
        const result = await updateLocalCalendarAppointmentAction({ id: appointment.id, leadId: appointment.leadId,
          leadVersion: appointment.leadVersion, calendarId: appointment.calendarId, expectedVersion: appointment.version,
          operation, startLocal, durationMinutes });
        setMessage(result.message);
        if (result.ok) { setMode('details'); router.refresh(); }
      } catch { setMessage('Salvataggio non confermato. Ricarica il calendario e verifica l’esito prima di riprovare.'); }
      finally { submitting.current = false; }
    });
  }
  return <div className={styles.crmActions}>
    <button type="button" className={styles.eventMenu} aria-label="Apri appuntamento" title="Dettagli e azioni dell’appuntamento" aria-haspopup="dialog" onClick={() => {
      setMode('details'); setMessage(''); dialog.current?.showModal();
    }}>⋯</button>
    <dialog ref={dialog} aria-labelledby={heading} className={styles.eventDialog}>
      <div className={styles.dialogHeading}><p className={styles.dialogSource}>CRM FAI · {appointment.local ? 'appuntamento locale' : 'appuntamento collegato'}</p>
        <button type="button" aria-label="Chiudi" onClick={() => dialog.current?.close()}>×</button></div>
      <h2 id={heading}>Appuntamento CRM · {contact}</h2>
      <p className={styles.dialogTime}>{when}</p>
      <p className={styles.detail}>Europe/Rome · {duration} minuti · {status}</p>
      {company && <p className={styles.dialogText}><strong>Azienda</strong><br />{company}</p>}
      <p className={styles.dialogText}><strong>Referente</strong><br />{appointment.referent}</p>
      <div className={styles.dialogActions}>
        <Link prefetch={false} href={href}>Apri scheda Lead</Link>
        <button type="button" onClick={() => void copy([contact, company, when, 'Europe/Rome', status,
          'Referente: ' + appointment.referent, new URL(href, window.location.origin).href].filter(Boolean).join('\n'))}>Copia dettagli</button>
        <button type="button" onClick={() => void copy(new URL(href, window.location.origin).href)}>Copia link scheda</button>
      </div>
      {!appointment.local && <p className={styles.dialogText}>Questo appuntamento è collegato a un calendario esterno. Le azioni da questa agenda sono disponibili soltanto per gli appuntamenti locali CRM.</p>}
      {appointment.local && !appointment.canEdit && <p className={styles.dialogText}>{appointment.status === 'BOOKED'
        ? 'Consultazione disponibile. Il tuo profilo non può modificare questa scheda.' : 'La cronologia dell’appuntamento è conservata.'}</p>}
      {appointment.canEdit && mode === 'details' && <div className={styles.dialogActions}>
        <button type="button" disabled={pending} onClick={() => { setMode('edit'); setMessage(''); }}>Modifica appuntamento</button>
        <button type="button" disabled={pending} onClick={() => { setMode('cancel'); setMessage(''); }}>Annulla appuntamento</button>
      </div>}
      {appointment.canEdit && mode === 'edit' && <form className={styles.appointmentEditor} onSubmit={event => {
        event.preventDefault(); const form = new FormData(event.currentTarget);
        save('BOOK', String(form.get('start')), Number(form.get('duration')));
      }}>
        <h3>Modifica appuntamento</h3>
        <label htmlFor={startId}>Data e ora di Roma</label>
        <input id={startId} type="datetime-local" name="start" required disabled={pending} defaultValue={romeDateTimeInput(appointment.startsAt).slice(0, 16)} />
        <label htmlFor={durationId}>Durata (minuti)</label>
        <input id={durationId} type="number" name="duration" min="15" max="180" step="1" required disabled={pending} defaultValue={duration} />
        <p>Il referente e la scheda restano gli stessi. Il CRM verifica fasce, sovrapposizioni e modifiche concorrenti.</p>
        <div className={styles.dialogActions}><button disabled={pending} type="submit">{pending ? 'Salvataggio…' : 'Salva modifica'}</button>
          <button type="button" disabled={pending} onClick={() => setMode('details')}>Torna ai dettagli</button></div>
      </form>}
      {appointment.canEdit && mode === 'cancel' && <section className={styles.appointmentEditor} aria-label="Conferma annullamento">
        <h3>Annullare questo appuntamento CRM?</h3>
        <p>Lo slot locale sarà liberato. L’appuntamento resterà nella cronologia come annullato; non verranno modificati calendari esterni né inviati inviti.</p>
        <div className={styles.dialogActions}><button type="button" disabled={pending} onClick={() => save('CANCEL',
          romeDateTimeInput(appointment.startsAt).slice(0, 16), duration)}>{pending ? 'Annullamento…' : 'Conferma annullamento'}</button>
          <button type="button" disabled={pending} onClick={() => setMode('details')}>Mantieni appuntamento</button></div>
      </section>}
      <p role="status" className={styles.copyStatus}>{message}</p>
    </dialog>
  </div>;
}
