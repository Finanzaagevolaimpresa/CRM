import Link from 'next/link';
import { calendarDaySlices, type CalendarAgendaEntry, type CalendarWeek } from '@/lib/calendar-week';
import { googleCalendarEventDetails, uncoveredGoogleBusy, type GoogleCalendarAgendaEvent } from '@/lib/google-calendar-events';
import { GoogleCalendarEventCard } from './google-calendar-event-card';
import styles from './calendar-week-grid.module.css';

const dayFormat = new Intl.DateTimeFormat('it-IT', { timeZone: 'Europe/Rome', weekday: 'long' });
const dateFormat = new Intl.DateTimeFormat('it-IT', { timeZone: 'Europe/Rome', day: 'numeric', month: 'short' });
type BusyInterval = { startsAt: Date; endsAt: Date };

export function CalendarWeekGrid({ week, entries, googleBusy, googleEvents = null, today }: {
  week: CalendarWeek; entries: CalendarAgendaEntry[]; googleBusy: BusyInterval[] | null; googleEvents?: GoogleCalendarAgendaEvent[] | null; today: string;
}) {
  // Link only a persisted provider ID at the same interval. A pending/moved or
  // unrelated Google event remains visible at its actual provider time.
  const linked = new Map(entries.flatMap((entry, index) => {
    const event = googleEvents?.find(row => row.id === entry.googleEventId);
    return event && entry.href && entry.status !== 'CANCELLED' && entry.startsAt.getTime() === event.startsAt.getTime()
      && entry.endsAt?.getTime() === event.endsAt.getTime() ? [[index, event] as const] : [];
  }));
  const linkedIds = new Set([...linked.values()].map(event => event.id));
  const google = (googleEvents ?? []).filter(event => !linkedIds.has(event.id))
    .flatMap((entry, index) => calendarDaySlices(week, entry.startsAt, entry.endsAt).map(slice => ({ ...slice, entry, index })));
  const crm = entries.flatMap((entry, index) => calendarDaySlices(week, entry.startsAt, entry.endsAt)
    .map(slice => ({ ...slice, entry, index }))).sort((a, b) => a.entry.startsAt.getTime() - b.entry.startsAt.getTime());
  const busy = uncoveredGoogleBusy(googleBusy ?? [], googleEvents ?? []).sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime())
    .flatMap((entry, index) => calendarDaySlices(week, entry.startsAt, entry.endsAt).map(slice => ({ ...slice, index })));
  return <div className={styles.grid} aria-label="Agenda settimanale Europe/Rome">
    {week.dates.map(date => {
      const instant = new Date(date + 'T12:00:00Z'), dayEntries = crm.filter(item => item.date === date), dayBusy = busy.filter(item => item.date === date);
      const dayGoogle = google.filter(item => item.date === date);
      return <section key={date} className={styles.day} aria-label={dayFormat.format(instant) + ' ' + dateFormat.format(instant)} data-today={date === today || undefined}>
        <header className={styles.header}><h3><span className={styles.weekday}>{dayFormat.format(instant)}</span><time dateTime={date}>{dateFormat.format(instant)}</time></h3>
          {date === today && <span className={styles.today}>Oggi</span>}
        </header>
        <div className={styles.appointments}>
          {dayEntries.length ? dayEntries.map(({ entry, time, continuation, index }) => <article key={index}
            className={styles.appointment} data-state={entry.status} data-calendar-entry="crm">
            <p className={styles.time}>{time}</p>
            <p className={styles.kind}>{entry.kind}{continuation ? ' · continua' : ''}</p>
            {entry.href ? <Link prefetch={false} href={entry.href} className={styles.contact}>{entry.contact}</Link>
              : <><p className={styles.private}>Impegno riservato</p><p className={styles.detail}>Dettagli riservati al referente della scheda.</p></>}
            {entry.company && <p className={styles.company}>{entry.company}</p>}
            {entry.syncLabel && <p className={styles.detail}>{entry.syncLabel}</p>}
            {linked.has(index) && <GoogleCalendarEventCard linked event={googleCalendarEventDetails(linked.get(index)!)} time={time} continuation={continuation} />}
          </article>) : !dayGoogle.length && <p className={styles.empty}>Nessun impegno CRM</p>}
          {dayGoogle.map(({ entry, time, continuation, index }) =>
            <GoogleCalendarEventCard key={'google-' + index} event={googleCalendarEventDetails(entry)} time={time} continuation={continuation} />)}
        </div>
        {googleBusy !== null && (googleEvents === null || dayBusy.length > 0) && <div className={styles.availability} aria-label="Disponibilità Google">
          <p className={styles.layerLabel}>Google · disponibilità</p>
          {dayBusy.length ? dayBusy.map(({ time, continuation, index }) => <div key={index} className={styles.busy} data-calendar-entry="google">
            <p className={styles.time}>{time}</p><p>Occupato{continuation ? ' · continua' : ''}</p>
          </div>) : <p className={styles.empty}>Nessuna occupazione Google</p>}
        </div>}
      </section>;
    })}
  </div>;
}
