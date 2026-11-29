'use client';

import { useId, useRef, useState, type ReactNode } from 'react';
import { calendarDetailLink, calendarEmail, type GoogleCalendarEventDetails } from '@/lib/google-calendar-events';
import styles from './calendar-week-grid.module.css';

function DetailText({ text }: { text: string }) {
  const parts: ReactNode[] = [];
  let offset = 0;
  for (const match of text.matchAll(/https:\/\/[^\s<>]+|[A-Za-z0-9.!#$%&'*+/=?^_{|}~-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,63}/g)) {
    parts.push(text.slice(offset, match.index));
    const raw = match[0], href = calendarDetailLink(raw) ?? (calendarEmail(raw) ? 'mailto:' + encodeURIComponent(raw) : null);
    parts.push(href ? <a key={match.index} href={href} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer">{raw}</a> : raw);
    offset = match.index + raw.length;
  }
  parts.push(text.slice(offset));
  return <>{parts}</>;
}

export function GoogleCalendarEventCard({ event, time, continuation, linked = false }: {
  event: GoogleCalendarEventDetails; time: string; continuation: boolean; linked?: boolean;
}) {
  const dialog = useRef<HTMLDialogElement>(null), titleId = useId();
  const [copyStatus, setCopyStatus] = useState('');
  const phoneText = event.description?.match(/(?:Phone|Telefono|Tel)\s*[:-]+\s*(\+?[\d ()-]{7,30})/i)?.[1]?.trim();
  const phone = phoneText?.replace(/[ ()-]/g, '');
  async function copy(value: string) {
    try { await navigator.clipboard.writeText(value); setCopyStatus('Copiato negli appunti.'); }
    catch { setCopyStatus('Copia non disponibile. Puoi selezionare e copiare il testo.'); }
  }
  const detailText = [event.title, event.when, event.meet, event.location,
    event.organizer && 'Organizzatore: ' + event.organizer,
    ...event.attendees.map(person => [person.name, person.email !== person.name ? person.email : null, person.response].filter(Boolean).join(' · ')),
    event.description, ...event.reminders, event.url].filter(Boolean).join('\n');
  return <div className={linked ? styles.linkedGoogle : styles.googleEvent} data-calendar-entry="google-event">
    {!linked && <p className={styles.time}>{time}</p>}
    <button type="button" className={styles.contact} aria-haspopup="dialog" onClick={() => { setCopyStatus(''); dialog.current?.showModal(); }}>
      {linked ? 'Dettagli Google' : event.title}
    </button>
    {!linked && <p className={styles.kind}>Google · {event.availability === 'busy' ? 'Occupato' : 'Disponibile'}{event.tentative ? ' · Da confermare' : ''}{continuation ? ' · continua' : ''}</p>}
    <dialog ref={dialog} aria-labelledby={titleId} className={styles.eventDialog}>
      <div className={styles.dialogHeading}><p className={styles.dialogSource}>Google Calendar · il mio calendario</p>
        <button type="button" aria-label="Chiudi" onClick={() => dialog.current?.close()}>×</button></div>
      <h2 id={titleId}>{event.title}</h2>
      <p className={styles.dialogTime}>{event.when}</p>
      <p className={styles.detail}>Europe/Rome · {event.availability === 'busy' ? 'Occupato' : 'Disponibile'}{event.tentative ? ' · Da confermare' : ''}</p>
      {event.meet && <div className={styles.meeting}>
        <a href={event.meet} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer">Partecipa con Google Meet ↗</a>
        <button type="button" onClick={() => void copy(event.meet!)}>Copia link Meet</button>
      </div>}
      {event.location && <p className={styles.dialogText}><strong>Luogo</strong><br /><DetailText text={event.location} /></p>}
      {(event.organizer || event.attendees.length > 0) && <section className={styles.people} aria-label="Partecipanti">
        {event.organizer && <p><strong>Organizzatore</strong><br />{event.organizer}</p>}
        {event.attendees.length > 0 && <><h3>{event.attendees.length} partecipanti{event.attendeesOmitted ? ' visibili' : ''}</h3>
          <ul>{event.attendees.map((person, index) => <li key={index}><strong>{person.name}{person.self ? ' (tu)' : ''}</strong>
            {person.email && <a href={'mailto:' + encodeURIComponent(person.email)}>{person.email}</a>}<span>{person.response}</span></li>)}</ul></>}
        {event.attendeesOmitted && <p>Google non ha restituito l’elenco completo.</p>}
      </section>}
      {event.description && <div className={styles.dialogText}><strong>Descrizione</strong><p><DetailText text={event.description} /></p></div>}
      {phone && /^\+?\d{7,15}$/.test(phone) && <p className={styles.dialogText}>Telefono: <a href={'tel:' + phone}>{phoneText}</a></p>}
      {event.reminders.length > 0 && <section className={styles.dialogText} aria-label="Promemoria"><strong>Promemoria</strong>
        <ul>{event.reminders.map((label, index) => <li key={index}>{label}</li>)}</ul></section>}
      <div className={styles.dialogActions}>
        <button type="button" onClick={() => void copy(detailText)}>Copia dettagli</button>
        {event.url && <><button type="button" onClick={() => void copy(event.url!)}>Copia link evento</button>
          <a href={event.url} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer">Apri in Google Calendar ↗</a></>}
      </div>
      <p role="status" className={styles.copyStatus}>{copyStatus}</p>
    </dialog>
  </div>;
}
