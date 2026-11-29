import { z } from 'zod';
import { CalendarError } from './personal-calendar-contract';
import { resolveRomeDateTime } from './rome-date-time';

export type GoogleCalendarEventDetails = {
  title: string; description: string | null; location: string | null; url: string | null;
  when: string; availability: 'busy' | 'free'; tentative: boolean;
};
/** Provider identifiers stay in the server projection, never in client props. */
export type GoogleCalendarAgendaEvent = GoogleCalendarEventDetails & {
  id: string; startsAt: Date; endsAt: Date;
};
const endpoint = z.object({ date: z.string().optional(), dateTime: z.string().datetime({ offset: true }).optional() });
export const googleAgendaPageSchema = z.object({
  accessRole: z.enum(['owner', 'writer', 'reader']),
  nextPageToken: z.string().min(1).max(4096).optional(),
  items: z.array(z.object({
    id: z.string().min(1).max(1024), status: z.enum(['confirmed', 'tentative', 'cancelled']),
    summary: z.string().max(16_384).optional(), description: z.string().max(65_536).optional(),
    location: z.string().max(16_384).optional(), htmlLink: z.string().max(8192).optional(),
    transparency: z.enum(['opaque', 'transparent']).optional(),
    start: endpoint.optional(), end: endpoint.optional(),
  })).max(250).default([]),
});

/** Only the original Calendar event destination is allowed. No arbitrary links,
 * credentials, fragments or provider-supplied extra query parameters survive. */
export function googleCalendarEventUrl(raw: string | undefined): string | null {
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:' || url.username || url.password || url.port
      || !['www.google.com', 'calendar.google.com'].includes(url.hostname)
      || !['/calendar/event', '/calendar/event/'].includes(url.pathname)) return null;
    const id = url.searchParams.getAll('eid');
    if (id.length !== 1 || !/^[A-Za-z0-9_=-]{1,4096}$/.test(id[0])) return null;
    return url.origin + '/calendar/event?' + new URLSearchParams({ eid: id[0] });
  } catch { return null; }
}
// Text only: React escapes the result; HTML, images and auto-linked URLs are
// never rendered. Strip markup for readable Calendar descriptions.
function plainText(value: string | undefined, limit: number) {
  const text = (value ?? '').replace(/<br\s*\/?\s*>/gi, '\n').replace(/<\/(?:p|div|li)>/gi, '\n')
    .replace(/<[^>]*>/g, '').replace(/&(?:amp|lt|gt|quot|apos|nbsp);/g, entity =>
      ({ '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&apos;': "'", '&nbsp;': ' ' })[entity]!)
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim();
  return text.length > limit ? text.slice(0, limit) + '…' : text;
}
const dayFormat = new Intl.DateTimeFormat('it-IT', { timeZone: 'Europe/Rome', dateStyle: 'long' });
const instantFormat = new Intl.DateTimeFormat('it-IT', { timeZone: 'Europe/Rome',
  year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', timeZoneName: 'short' });
function midnight(date: string) {
  const result = resolveRomeDateTime(date + 'T00:00');
  if (result.kind !== 'unique') throw new CalendarError('UNCERTAIN');
  return new Date(result.instants[0]);
}
export function projectGoogleCalendarEvent(raw: z.infer<typeof googleAgendaPageSchema>['items'][number]): GoogleCalendarAgendaEvent | null {
  if (raw.status === 'cancelled') return null;
  const allDay = !!raw.start?.date && !!raw.end?.date && !raw.start.dateTime && !raw.end.dateTime;
  const timed = !!raw.start?.dateTime && !!raw.end?.dateTime && !raw.start.date && !raw.end.date;
  if (!allDay && !timed) throw new CalendarError('UNCERTAIN');
  const startsAt = allDay ? midnight(raw.start!.date!) : new Date(raw.start!.dateTime!);
  const endsAt = allDay ? midnight(raw.end!.date!) : new Date(raw.end!.dateTime!);
  if (!Number.isFinite(startsAt.getTime()) || !Number.isFinite(endsAt.getTime()) || endsAt <= startsAt) throw new CalendarError('UNCERTAIN');
  // Google's all-day end date is exclusive, including DST transition days.
  const lastDay = new Date(endsAt.getTime() - 1);
  const when = allDay ? dayFormat.format(startsAt) + (dayFormat.format(startsAt) === dayFormat.format(lastDay) ? '' : ' – ' + dayFormat.format(lastDay)) + ' · Tutto il giorno'
    : instantFormat.format(startsAt) + ' – ' + instantFormat.format(endsAt);
  return { id: raw.id, startsAt, endsAt, title: plainText(raw.summary, 512) || 'Evento senza titolo',
    description: plainText(raw.description, 8000) || null, location: plainText(raw.location, 1000) || null,
    url: googleCalendarEventUrl(raw.htmlLink), when, availability: raw.transparency === 'transparent' ? 'free' : 'busy',
    tentative: raw.status === 'tentative' };
}
export function googleCalendarEventDetails(event: GoogleCalendarAgendaEvent): GoogleCalendarEventDetails {
  return { title: event.title, description: event.description, location: event.location, url: event.url,
    when: event.when, availability: event.availability, tentative: event.tentative };
}

/** Keep unknown busy portions visible; only a fully loaded, matching event can
 * replace its anonymous availability block. No title/time-based CRM matching. */
export function uncoveredGoogleBusy(busy: { startsAt: Date; endsAt: Date }[], events: GoogleCalendarAgendaEvent[]) {
  return busy.flatMap(interval => {
    let portions = [interval];
    for (const event of events.filter(row => row.availability === 'busy')) {
      portions = portions.flatMap(part => {
        if (event.startsAt >= part.endsAt || event.endsAt <= part.startsAt) return [part];
        return [
          ...(event.startsAt > part.startsAt ? [{ startsAt: part.startsAt, endsAt: event.startsAt }] : []),
          ...(event.endsAt < part.endsAt ? [{ startsAt: event.endsAt, endsAt: part.endsAt }] : []),
        ];
      });
    }
    return portions;
  });
}
