'use client';

import { useId, useRef } from 'react';
import type { GoogleCalendarEventDetails } from '@/lib/google-calendar-events';
import styles from './calendar-week-grid.module.css';

export function GoogleCalendarEventCard({ event, time, continuation, linked = false }: {
  event: GoogleCalendarEventDetails; time: string; continuation: boolean; linked?: boolean;
}) {
  const dialog = useRef<HTMLDialogElement>(null), titleId = useId();
  return <div className={linked ? styles.linkedGoogle : styles.googleEvent} data-calendar-entry="google-event">
    {!linked && <><p className={styles.time}>{time}</p><p className={styles.kind}>Google Calendar{continuation ? ' · continua' : ''}</p></>}
    <button type="button" className={styles.contact} aria-haspopup="dialog" onClick={() => dialog.current?.showModal()}>
      {linked ? 'Dettagli Google' : event.title}
    </button>
    {!linked && <p className={styles.detail}>{event.availability === 'busy' ? 'Occupato' : 'Disponibile'}{event.tentative ? ' · Da confermare' : ''}</p>}
    <dialog ref={dialog} aria-labelledby={titleId} className={styles.eventDialog}>
      <p className={styles.dialogSource}>Google Calendar · il mio calendario</p>
      <h2 id={titleId}>{event.title}</h2>
      <p className={styles.dialogTime}>{event.when}</p>
      <p className={styles.detail}>Europe/Rome · {event.availability === 'busy' ? 'Occupato' : 'Disponibile'}{event.tentative ? ' · Da confermare' : ''}</p>
      {event.location && <p className={styles.dialogText}><strong>Luogo</strong><br />{event.location}</p>}
      {event.description && <p className={styles.dialogText}><strong>Descrizione</strong><br />{event.description}</p>}
      <div className={styles.dialogActions}>
        {event.url && <a href={event.url} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer">Apri in Google Calendar ↗</a>}
        <button type="button" onClick={() => dialog.current?.close()}>Chiudi</button>
      </div>
    </dialog>
  </div>;
}
