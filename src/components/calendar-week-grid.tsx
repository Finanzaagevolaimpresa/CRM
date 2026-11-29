import Link from 'next/link';
import type { ReactNode } from 'react';
import { calendarDaySlices, type CalendarAgendaEntry, type CalendarWeek } from '@/lib/calendar-week';
import { timelineMinutes, timelineLanes, romeClockChangeDay } from '@/lib/calendar-timeline';
import { googleCalendarEventDetails, uncoveredGoogleBusy, type GoogleCalendarAgendaEvent } from '@/lib/google-calendar-events';
import { GoogleCalendarEventCard } from './google-calendar-event-card';
import { CrmCalendarEventCard } from './crm-calendar-event-card';
import { CalendarAgendaView } from './calendar-agenda-view';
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
  const google = (googleEvents ?? []).filter(event => !linkedIds.has(event.id));
  const busy = uncoveredGoogleBusy(googleBusy ?? [], googleEvents ?? []);
  const days = week.dates.map(date => {
    const instant = new Date(date + 'T12:00:00Z'), allDay: ReactNode[] = [];
    const timed: { content: ReactNode; start: number; end: number; instant: number }[] = [];
    const add = (startsAt: Date, endsAt: Date | null, key: string, render: (time: string, continuation: boolean) => ReactNode) => {
      const slice = calendarDaySlices(week, startsAt, endsAt).find(item => item.date === date);
      if (!slice) return;
      const content = render(slice.time, slice.continuation);
      if (slice.time === 'Tutto il giorno') allDay.push(<div key={key}>{content}</div>);
      else timed.push({ content, ...timelineMinutes(date, startsAt, endsAt), instant: startsAt.getTime() });
    };
    entries.forEach((entry, index) => add(entry.startsAt, entry.endsAt, 'crm-' + index, (time, continuation) =>
      <article className={styles.appointment} data-state={entry.status} data-calendar-entry="crm">
        <p className={styles.time}>{time}</p>
        {entry.href ? <Link prefetch={false} href={entry.href} className={styles.contact}>{entry.contact}</Link>
          : <><p className={styles.private}>Impegno riservato</p><p className={styles.detail}>Dettagli riservati al referente della scheda.</p></>}
        <p className={styles.kind}>{entry.kind}{continuation ? ' · continua' : ''}</p>
        {entry.company && <p className={styles.company}>{entry.company}</p>}
        {entry.syncLabel && <p className={styles.detail}>{entry.syncLabel}</p>}
        {entry.appointment && entry.href && entry.contact && <CrmCalendarEventCard key={entry.appointment.id} appointment={entry.appointment}
          contact={entry.contact} company={entry.company} href={entry.href} />}
        {linked.has(index) && <GoogleCalendarEventCard linked event={googleCalendarEventDetails(linked.get(index)!)} time={time} continuation={continuation} />}
      </article>));
    google.forEach((entry, index) => add(entry.startsAt, entry.endsAt, 'google-' + index, (time, continuation) =>
      <GoogleCalendarEventCard event={googleCalendarEventDetails(entry)} time={time} continuation={continuation} />));
    busy.forEach((entry, index) => add(entry.startsAt, entry.endsAt, 'busy-' + index, (time, continuation) =>
      <div className={styles.busy} data-calendar-entry="google"><p className={styles.time}>{time}</p>
        <p>Occupato{continuation ? ' · continua' : ''}</p><p className={styles.kind}>Google · disponibilità</p></div>));
    timed.sort((a, b) => a.instant - b.instant);
    const lanes = timelineLanes(timed);
    return { date, label: dateFormat.format(instant), weekday: dayFormat.format(instant), today: date === today,
      clockChange: romeClockChangeDay(date), allDay, items: timed.map((row, index) => ({
        content: row.content, start: row.start, end: row.end, ...lanes[index],
      })) };
  });
  return <CalendarAgendaView key={week.startDate + ':' + today} days={days} />;
}
