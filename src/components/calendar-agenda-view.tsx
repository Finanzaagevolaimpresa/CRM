'use client';

import { useState, type ReactNode, type CSSProperties } from 'react';
import styles from './calendar-week-grid.module.css';

export type CalendarTimelineDay = { date: string; label: string; weekday: string; today: boolean; clockChange: boolean;
  allDay: ReactNode[]; items: { content: ReactNode; start: number; end: number; lane: number; lanes: number }[] };
const pixelsPerMinute = 2;

export function CalendarAgendaView({ days }: { days: CalendarTimelineDay[] }) {
  const [view, setView] = useState<'week' | 'day'>('week');
  const [selected, setSelected] = useState(days.find(day => day.today)?.date ?? days[0].date);
  const chosen = days.find(day => day.date === selected) ?? days[0];
  const visible = view === 'day' ? [chosen] : days;
  const slots = visible.flatMap(day => day.clockChange ? [] : day.items);
  const first = Math.max(0, Math.min(8, ...slots.map(row => Math.floor(row.start / 60))));
  const last = Math.min(24, Math.max(20, ...slots.map(row => Math.ceil(row.end / 60))));
  const allDayPresent = visible.some(day => day.allDay.length > 0);
  const hours = Array.from({ length: last - first + 1 }, (_, index) => index + first);
  // Keep the whole minimum-sized card visible even for an event at 23:59.
  const timelineHeight = (Math.max(last * 60, ...slots.map(row => row.end)) - first * 60) * pixelsPerMinute;
  return <>
    <div className={styles.viewControls}>
      <div role="group" aria-label="Vista agenda">
        <button type="button" aria-pressed={view === 'week'} onClick={() => setView('week')}>Settimana</button>
        <button type="button" aria-pressed={view === 'day'} onClick={() => setView('day')}>Giorno</button>
      </div>
      {view === 'day' && <label>Giorno <select aria-label="Giorno visualizzato" value={chosen.date} onChange={event => setSelected(event.target.value)}>
        {days.map(day => <option key={day.date} value={day.date}>{day.weekday} {day.label}</option>)}
      </select></label>}
      <p>Europe/Rome · <span className={styles.legendCrm}>CRM</span> · <span className={styles.legendGoogle}>Google</span> · Occupato</p>
    </div>
    <div className={styles.timelineScroll} tabIndex={0} aria-label="Scorrimento agenda">
      <div className={styles.grid} data-view={view} aria-label="Agenda settimanale Europe/Rome"
        style={{ '--day-count': visible.length, '--hour-height': `${60 * pixelsPerMinute}px`, '--half-hour-height': `${30 * pixelsPerMinute}px` } as CSSProperties}>
        <div className={styles.axis} aria-hidden="true"><div className={styles.header}>Ora</div>
          {allDayPresent && <div className={styles.allDayAxis}>Tutto il giorno</div>}
          <div className={styles.axisHours} style={{ height: timelineHeight }}>
            {hours.map(hour => <span key={hour} style={{ top: (hour - first) * 60 * pixelsPerMinute }}>{String(hour).padStart(2, '0')}:00</span>)}
          </div>
        </div>
        {visible.map(day => <section key={day.date} className={styles.day} aria-label={day.weekday + ' ' + day.label} data-today={day.today || undefined}>
          <header className={styles.header}><h3><button type="button" aria-label={'Mostra ' + day.weekday + ' ' + day.label}
            onClick={() => { setSelected(day.date); setView('day'); }}><span className={styles.weekday}>{day.weekday}</span><time dateTime={day.date}>{day.label}</time></button></h3>
            {day.today && <span className={styles.today}>Oggi</span>}
          </header>
          {allDayPresent && <div className={styles.allDay} aria-label="Tutto il giorno">{day.allDay}</div>}
          {day.clockChange ? <div className={styles.clockChange}><p>Cambio d’ora: gli impegni sono in ordine temporale. Gli orari ripetuti indicano il fuso.</p>
            {day.items.map((item, index) => <div key={index}>{item.content}</div>)}</div>
            : <div className={styles.timeline} style={{ height: timelineHeight }}>
              {day.items.length === 0 && <p className={styles.empty}>Nessun impegno</p>}
              {day.items.map((item, index) => <div key={index} className={styles.positioned} style={{
                top: (item.start - first * 60) * pixelsPerMinute, height: (item.end - item.start) * pixelsPerMinute,
                left: (item.lane / item.lanes * 100) + '%', width: (100 / item.lanes) + '%',
              }}>{item.content}</div>)}
            </div>}
        </section>)}
      </div>
    </div>
  </>;
}
