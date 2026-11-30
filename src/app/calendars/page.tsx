import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Card, PageHeader, EmptyState, formatDateTime } from '@/components/ui';
import { PersonalCalendarAvailability } from '@/components/personal-calendar-availability';
import { CalendarWeekGrid } from '@/components/calendar-week-grid';
import { withTechnicalPage } from '@/lib/technical-surface-guards';
import { requireSession, getSession } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { leadVisibilityWhere } from '@/lib/core-query-policy';
import { availabilitySchema, defaultCalendarAvailability, calendarSyncLabels, isLocalCalendarAppointment, hasGoogleCalendar, CalendarError } from '@/lib/personal-calendar-contract';
import { canConnectGoogleCalendar, connectedCalendarAdapter, calendarOAuthConfig } from '@/lib/google-calendar-oauth';
import { calendarUserId, canViewAllCalendars, canReadOwnGoogleAgenda, canUsePersonalCalendar } from '@/lib/personal-calendar-policy';
import type { GoogleCalendarAgendaEvent } from '@/lib/google-calendar-events';
import { recordUpdatePermission } from '@/lib/record-update-context';
import { connectGoogleCalendarAction, disconnectGoogleCalendarAction } from '@/lib/personal-calendar-actions';
import { isTechnicalAccount } from '@/lib/technical-confidentiality';
import { romeDateTimeInput } from '@/lib/rome-date-time';
import { calendarWeek, calendarWeekHref, calendarContact, calendarAppointmentLabel, calendarLegacyLabel, type CalendarAgendaEntry } from '@/lib/calendar-week';

export const dynamic = 'force-dynamic';
async function CalendarsPage({ searchParams }: { searchParams: Promise<{ user?: string; connection?: string; date?: string }> }) {
  const actor = await requireSession(), query = await searchParams;
  if (!canUsePersonalCalendar(actor)) notFound();
  const technical = isTechnicalAccount(actor);
  const canReadLeads = !technical && recordUpdatePermission(actor, 'lead.read');
  const googleConfig = calendarOAuthConfig();
  const canSelectUser = canViewAllCalendars(actor);
  if (query.user !== undefined && !calendarUserId(query.user)) notFound();
  if (query.user && query.user !== actor.userId && !canSelectUser) notFound();
  const userId = canSelectUser && query.user ? query.user : actor.userId;
  const ownGoogleDetails = googleConfig !== null && canReadOwnGoogleAgenda(actor, userId, googleConfig.pilotUserId, googleConfig.readOnlyUserIds);
  const selectedUser = await prisma.user.findFirst({ where: { id: userId, active: true, deletedAt: null }, select: { name: true } });
  if (!selectedUser) notFound();
  const now = new Date(), week = calendarWeek(query.date, now), currentWeek = calendarWeek(undefined, now);
  const period = { gte: week.from, lt: week.until };
  const [people, calendar, ownCalendar, legacy] = await Promise.all([
    canSelectUser ? prisma.user.findMany({ where: { active: true, deletedAt: null }, select: { id: true, name: true }, orderBy: { name: 'asc' } }) : [],
    prisma.personalCalendar.findUnique({ where: { userId }, include: { user: { select: { googleCalendarCredential: { select: { userId: true } } } },
      appointments: { where: { startsAt: { lt: period.lt }, endsAt: { gt: period.gte } },
      select: { id: true, version: true, leadId: true, startsAt: true, endsAt: true, status: true, syncState: true, externalEventId: true, externalEtag: true }, orderBy: { startsAt: 'asc' } } } }),
    prisma.personalCalendar.findUnique({ where: { userId: actor.userId } }),
    !canReadLeads ? [] : prisma.lead.findMany({ where: { assignedToId: userId, deletedAt: null, nextActionDate: period },
      select: { id: true, setterNextKind: true, nextActionDate: true }, orderBy: { nextActionDate: 'asc' } }),
  ]);
  const visible = new Map((!canReadLeads ? [] : await prisma.lead.findMany({ where: { id: { in: [...(calendar?.appointments.map(row => row.leadId) ?? []), ...legacy.map(row => row.id)] }, deletedAt: null, AND: [leadVisibilityWhere(actor)] },
    select: { id: true, firstName: true, lastName: true, companyName: true, updatedAt: true } })).map(row => [row.id, row]));
  const managed = new Set(calendar?.appointments.filter(row => row.status === 'BOOKED').map(row => row.leadId) ?? []);
  const entries: CalendarAgendaEntry[] = [
    ...(calendar?.appointments ?? []).map(row => {
      const lead = visible.get(row.leadId), local = Boolean(calendar && (calendar.mode === 'GOOGLE_READ_ONLY' || !calendar.user.googleCalendarCredential) && isLocalCalendarAppointment(calendar, row));
      return { startsAt: row.startsAt, endsAt: row.endsAt, status: row.status,
      kind: calendarAppointmentLabel(row.status), googleEventId: ownGoogleDetails ? row.externalEventId : null,
      syncLabel: row.syncState === 'LOCAL' ? 'Salvato nel CRM' : calendarSyncLabels[row.syncState] ?? 'Da verificare', ...calendarContact(lead),
      ...(lead && calendar ? { appointment: { id: row.id, leadId: lead.id, leadVersion: lead.updatedAt.toISOString(), calendarId: calendar.id,
        version: row.version, startsAt: row.startsAt.toISOString(), endsAt: row.endsAt.toISOString(), status: row.status,
        referent: selectedUser.name, local, canEdit: local && row.status === 'BOOKED' && recordUpdatePermission(actor, 'lead.write') } } : {}) };
    }),
    ...legacy.filter(row => row.nextActionDate && !managed.has(row.id)).map(row => ({ startsAt: row.nextActionDate!, endsAt: null,
      status: 'NEXT_ACTION', kind: calendarLegacyLabel(row.setterNextKind), syncLabel: null, ...calendarContact(visible.get(row.id)) })),
  ];
  const availability = availabilitySchema.safeParse(ownCalendar?.availability);
  const selectedAvailability = availabilitySchema.safeParse(calendar?.availability);
  let googleBusy: { startsAt: Date; endsAt: Date }[] | null = null;
  let googleEvents: GoogleCalendarAgendaEvent[] | null = null;
  let googleNeedsConsent = false;
  if (hasGoogleCalendar(calendar)) {
    try {
      const adapter = await connectedCalendarAdapter(prisma, userId);
      const [busy, events] = await Promise.allSettled([
        adapter.freeBusy(period.gte, period.lt),
        ownGoogleDetails ? adapter.listAgenda(period.gte, period.lt) : Promise.resolve(null),
      ]);
      googleNeedsConsent = [busy, events].some(result => result.status === 'rejected'
        && result.reason instanceof CalendarError && result.reason.code === 'UNCONNECTED');
      if (!googleNeedsConsent) {
        googleBusy = busy.status === 'fulfilled' ? busy.value : null;
        googleEvents = events.status === 'fulfilled' ? events.value : null;
      }
    }
    catch (error) { googleNeedsConsent = error instanceof CalendarError && ['UNCONNECTED', 'DENIED'].includes(error.code); }
    // Provider reads can outlive a role/session revocation. Recheck before any
    // details or copied content become browser data.
    const current = await getSession();
    if (!current || current.userId !== actor.userId || !canUsePersonalCalendar(current)
      || userId !== current.userId && !canViewAllCalendars(current)
      || canReadLeads && (isTechnicalAccount(current) || !recordUpdatePermission(current, 'lead.read'))
      || ownGoogleDetails && !canReadOwnGoogleAgenda(current, userId, googleConfig?.pilotUserId, googleConfig?.readOnlyUserIds)) notFound();
  }
  const weekdays = ['Domenica', 'Lunedì', 'Martedì', 'Mercoledì', 'Giovedì', 'Venerdì', 'Sabato'];
  const bandTime = (minute: number) => String(Math.floor(minute / 60)).padStart(2, '0') + ':' + String(minute % 60).padStart(2, '0');
  return <div className="crm-space-y-6"><PageHeader title="Calendari" description="Appuntamenti e richiami per persona. Date e fasce Europe/Rome." />
    <form className="flex flex-wrap items-center gap-3">
      {canSelectUser && <div className="flex min-w-0 max-w-full items-center gap-1"><label htmlFor="calendar-user-filter" className="font-bold">Utente</label><select id="calendar-user-filter" name="user" defaultValue={userId} className="min-w-0 flex-1 rounded border p-2">{people.map(person => <option key={person.id} value={person.id}>{person.name}</option>)}</select></div>}
      <label className="font-bold">Settimana dal <input type="date" name="date" defaultValue={week.startDate} className="rounded border p-2" /></label>
      <button className="font-bold underline">Mostra calendario</button>
    </form>
    <nav aria-label="Navigazione settimane" className="flex flex-wrap items-center gap-3">
      {week.previous && <Link prefetch={false} href={calendarWeekHref(week.previous, canSelectUser ? userId : undefined)} className="rounded-xl border border-slate-300 bg-white px-4 py-2 text-sm font-bold text-fai-navy">← Settimana precedente</Link>}
      <Link prefetch={false} href={calendarWeekHref(currentWeek.startDate, canSelectUser ? userId : undefined)} className="rounded-xl bg-fai-blue px-4 py-2 text-sm font-bold text-white">Questa settimana</Link>
      {week.next && <Link prefetch={false} href={calendarWeekHref(week.next, canSelectUser ? userId : undefined)} className="rounded-xl border border-slate-300 bg-white px-4 py-2 text-sm font-bold text-fai-navy">Settimana successiva →</Link>}
    </nav>
    <Card title="Appuntamenti e richiami">
      <p className="mb-2 font-bold text-fai-navy">{selectedUser.name} · {new Intl.DateTimeFormat('it-IT', { timeZone: 'Europe/Rome', dateStyle: 'long' }).format(week.from)} – {new Intl.DateTimeFormat('it-IT', { timeZone: 'Europe/Rome', dateStyle: 'long' }).format(new Date(week.until.getTime() - 1))}</p>
      <p className="mb-4 text-sm text-slate-600">Europe/Rome · Seleziona il contatto CRM per aprire la scheda.
        {ownGoogleDetails ? ' Seleziona un evento Google per dettagli, partecipanti, Meet e copia. Gli eventi Google sono in consultazione.' : ' Gli impegni riservati e le occupazioni Google non mostrano dettagli.'}
        {' Apri un appuntamento CRM per i dettagli e le azioni consentite. Modifica e annullamento da questa agenda riguardano soltanto appuntamenti locali.'}</p>
      {!entries.length && !googleEvents?.length && <EmptyState title="Nessun appuntamento CRM">Nessun appuntamento o richiamo CRM in questa settimana. Per fissarne uno, apri la scheda Lead autorizzata.</EmptyState>}
      {ownGoogleDetails && hasGoogleCalendar(calendar) && googleEvents === null && <p role="status" className="mb-4">{googleNeedsConsent
        ? 'Collegamento Google da rinnovare. Dettagli e disponibilità non sono acquisibili: ricollega il tuo account con un nuovo consenso.'
        : 'Dettagli degli eventi Google non disponibili. Le eventuali occupazioni restano anonime: riprova la lettura del calendario.'}</p>}
      <CalendarWeekGrid week={week} entries={entries} googleBusy={googleBusy} googleEvents={googleEvents} today={romeDateTimeInput(now).slice(0, 10)} />
    </Card>
    <Card title="Fasce del referente">
      <p className="mb-3 font-bold">{selectedUser.name} · Europe/Rome</p>
      {selectedAvailability.success ? selectedAvailability.data.length ? <ul className="space-y-1">{selectedAvailability.data.map((band, index) => <li key={index}>
        {weekdays[band.weekday]} {bandTime(band.startMinute)} – {bandTime(band.endMinute)}
      </li>)}</ul> : <p>Nessuna fascia disponibile.</p> : <p>Fasce non ancora configurate dal referente.</p>}
      <p className="mt-3 text-sm">Le fasce del referente sono in sola lettura. Gli appuntamenti si fissano dalla scheda Lead autorizzata, con verifica degli orari e delle sovrapposizioni.</p>
    </Card>
    <Card title="Disponibilità">
      <p>Le occupazioni CRM sono riportate in Appuntamenti e richiami.</p>
      {hasGoogleCalendar(calendar) ? googleBusy === null ? <p role="status">Disponibilità Google non verificabile. Non considerare libere le fasce finché il collegamento non è verificato.</p>
        : googleBusy.length ? <p className="mt-3 font-bold">{googleEvents !== null
          ? 'Disponibilità Google aggiornata. Seleziona i tuoi eventi nella griglia per i dettagli. Le occupazioni senza dettagli restano indicate come «Occupato».'
          : 'Occupazioni Google · senza dettagli degli eventi. Le trovi nella griglia come «Occupato».'}</p> : <p>Nessuna occupazione Google nella settimana selezionata.</p>
        : <p>Calendario locale: la disponibilità si verifica sulle fasce e sugli impegni CRM. Google Calendar non è collegato.</p>}
    </Card>
    <Card title="Le mie fasce"><PersonalCalendarAvailability initial={availability.success ? availability.data : defaultCalendarAvailability} /></Card>
    <Card title="Il mio Google Calendar"><p className="mb-3">{ownCalendar?.lastTestStatus === 'DISCONNECTED' ? 'Google scollegato dal CRM. I tuoi appuntamenti locali sono conservati. '
      : userId === actor.userId && googleNeedsConsent ? 'Collegamento personale da verificare. '
      : hasGoogleCalendar(ownCalendar) ? 'Collegamento personale registrato. ' : 'Calendario Google non collegato. '}
      {ownCalendar?.lastTestAt && <>Ultima prova: {formatDateTime(ownCalendar.lastTestAt, 'Europe/Rome')} · {ownCalendar.lastTestStatus}.</>}</p>
      {query.connection && !['connected', 'disconnected'].includes(query.connection) && <p role="status">Connessione non completata. Verifica la configurazione e riparti dal consenso.</p>}
      {canConnectGoogleCalendar(actor) ? <form action={connectGoogleCalendarAction}><button className="rounded-xl bg-fai-blue px-4 py-2 font-bold text-white">Collega il mio Google Calendar</button></form>
        : <p>Il collegamento Google non è abilitato per questo profilo. Gli appuntamenti salvati restano nel CRM.</p>}
      {ownCalendar?.mode === 'GOOGLE_READ_ONLY' && <><p className="mt-3 text-sm">Google è collegato in sola consultazione. Gli appuntamenti locali restano nel CRM.
        Scollegando Google, per fissare o spostare un appuntamento occorrerà prima verificare nuovamente la disponibilità tramite un nuovo consenso.</p>
        {ownCalendar.lastTestStatus !== 'DISCONNECTED' && <form action={disconnectGoogleCalendarAction} className="mt-3"><button className="rounded-xl border px-4 py-2 font-bold">Scollega il mio Google Calendar dal CRM</button></form>}</>}
    </Card>
  </div>;
}
export default withTechnicalPage('/calendars', CalendarsPage);
