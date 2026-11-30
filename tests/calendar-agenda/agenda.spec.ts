import { test, expect, type Browser, type BrowserContext } from '@playwright/test';
import { PrismaClient } from '@prisma/client';
import { createHash } from 'node:crypto';
import { syntheticSession } from '../selective-sharing/fixtures';
import { assertAiOrchestratorEphemeralDatabaseIdentity } from '../db/ai-orchestrator-db-test-guard';
import { agendaDate, agendaIds, agendaPrivateMarker } from './fixtures';
import { calendarWeek } from '../../src/lib/calendar-week';

const db = new PrismaClient(), origin = process.env.APP_ORIGIN ?? 'http://localhost:3063';
async function contextFor(browser: Browser, id: string) {
  const user = await db.user.findUniqueOrThrow({ where: { id } }), session = await syntheticSession(db, user);
  const context = await browser.newContext({ baseURL: origin, locale: 'it-IT', viewport: { width: 1600, height: 1100 } });
  await context.addCookies([{ name: process.env.AUTH_COOKIE_NAME ?? 'fai_crm_session', value: session.token, url: origin,
    httpOnly: true, sameSite: 'Strict', expires: session.session.expiresAt }]);
  await context.route(url => !['localhost','127.0.0.1','[::1]'].includes(url.hostname), route => route.abort('blockedbyclient'));
  return context;
}
async function schedulingState() {
  return createHash('sha256').update(JSON.stringify(await Promise.all([
    // The added write scenario has one explicitly named synthetic target. All
    // pre-existing read-only fixtures retain the original before/after proof.
    db.leadAppointment.findMany({ where: { leadId: { not: 'agenda-local-edit' } }, orderBy: { id: 'asc' } }), db.personalCalendar.findMany({ orderBy: { id: 'asc' } }),
    db.googleCalendarCredential.findMany({ orderBy: { userId: 'asc' } }), db.googleCalendarOAuthState.findMany({ orderBy: { stateHash: 'asc' } }),
    db.lead.findMany({ where: { id: { startsWith: 'agenda-', not: 'agenda-local-edit' } }, orderBy: { id: 'asc' } }),
  ]))).digest('hex');
}
let before: string;
test.beforeAll(async () => { await assertAiOrchestratorEphemeralDatabaseIdentity(db); before = await schedulingState(); });
test.afterAll(async () => { try { if (before !== undefined) expect(await schedulingState()).toBe(before); } finally { await db.$disconnect(); } });

test('commercial week opens CRM records and own Google details, deduplicates the linked event, and navigates empty and unavailable weeks', async ({ browser }, info) => {
  const context = await contextFor(browser, agendaIds.pilot), page = await context.newPage();
  try {
    await page.goto('/calendars?date=' + agendaDate);
    const grid = page.getByLabel('Agenda settimanale Europe/Rome');
    await expect(grid.locator(':scope > section')).toHaveCount(7);
    const appointment = grid.locator('article').filter({ hasText: 'Ada Esempio' });
    await expect(appointment).toHaveCount(1); await expect(appointment).toContainText('09:00 – 09:45');
    await expect(appointment).toContainText('Officina Dimostrativa');
    await expect(appointment).toContainText('Salvato nel CRM');
    await expect(grid).not.toContainText('Google non collegato');
    await expect(grid.getByText('Bruno Prova', { exact: true })).toBeVisible();
    await expect(grid.locator('article[data-state="CANCELLED"]')).toContainText('Annullato');
    await expect(grid.locator('article[data-state="COMPLETED"]')).toContainText('Svolto');
    const busy = grid.locator('[data-calendar-entry="google"]');
    await expect(busy).toHaveCount(1); await expect(busy.first()).toContainText('Occupato');
    await expect(busy.first()).toContainText('09:00 – 09:15');
    await expect(busy.locator('a')).toHaveCount(0);
    expect(await busy.allTextContents()).not.toContain('Ada Esempio');
    await expect(grid.locator('[data-calendar-entry="google-event"]')).toHaveCount(7);
    await expect(appointment.getByRole('button', { name: 'Dettagli Google', exact: true })).toHaveCount(1);
    await appointment.getByRole('button', { name: 'Apri appuntamento', exact: true }).click();
    const crmDialog = page.getByRole('dialog', { name: 'Appuntamento CRM · Ada Esempio', exact: true });
    await expect(crmDialog).toContainText('appuntamento collegato');
    await expect(crmDialog.getByRole('button', { name: 'Modifica appuntamento', exact: true })).toHaveCount(0);
    await expect(crmDialog.getByRole('button', { name: 'Annulla appuntamento', exact: true })).toHaveCount(0);
    await crmDialog.getByRole('button', { name: 'Chiudi', exact: true }).click();
    await expect(grid.getByRole('button', { name: 'Appuntamento CRM collegato', exact: true })).toHaveCount(0);
    const named = grid.locator('[data-calendar-entry="google-event"]').filter({ has: page.getByRole('button', { name: 'Incontro Google dimostrativo', exact: true }) });
    await expect(named).toContainText('11:30 – 12:30');
    await expect(grid.locator('[data-calendar-entry="google-event"]').filter({ has: page.getByRole('button', { name: 'Giornata dimostrativa', exact: true }) })).toContainText('Tutto il giorno');
    await expect(grid.getByRole('button', { name: 'Riunione ricorrente', exact: true })).toBeVisible();
    await expect(grid.locator('[data-calendar-entry="google-event"]').filter({ has: page.getByRole('button', { name: 'Promemoria Google', exact: true }) })).toContainText('Disponibile · Da confermare');
    // Short cards must show their complete summary without an inner scrollbar,
    // and a card at midnight must fit inside the scrollable agenda, not be cut off.
    for (const title of ['Riunione ricorrente', 'Promemoria Google', 'Chiusura giornata']) {
      const card = grid.locator('[data-calendar-entry="google-event"]').filter({ has: page.getByRole('button', { name: title, exact: true }) });
      const geometry = await card.evaluate(element => {
        const box = element.getBoundingClientRect(), timeline = element.parentElement!.parentElement!.getBoundingClientRect();
        return { height: box.height, fitsContents: element.scrollHeight <= element.clientHeight + 1,
          fitsTimeline: box.bottom <= timeline.bottom + 1 };
      });
      expect(geometry.height).toBeGreaterThanOrEqual(90);
      expect(geometry.fitsContents, title).toBe(true);
      expect(geometry.fitsTimeline, title).toBe(true);
    }
    const late = grid.getByRole('button', { name: 'Chiusura giornata', exact: true });
    await late.focus(); await page.keyboard.press('Enter');
    await expect(page.getByRole('dialog', { name: 'Chiusura giornata', exact: true })).toBeVisible();
    await page.keyboard.press('Escape');
    await page.getByLabel('Scorrimento agenda', { exact: true }).evaluate(element => { element.scrollTop = 0; });
    await page.screenshot({ path: info.outputPath('agenda-desktop.png'), fullPage: true });
    await page.getByRole('button', { name: 'Giorno', exact: true }).click();
    await expect(grid.locator(':scope > section')).toHaveCount(1);
    await expect(page.getByLabel('Giorno visualizzato')).toHaveValue(agendaDate);
    const concurrent = grid.locator('[data-calendar-entry="google-event"]').filter({ has: page.getByRole('button', { name: 'Incontro contemporaneo', exact: true }) });
    const namedBox = await named.boundingBox(), concurrentBox = await concurrent.boundingBox();
    expect(namedBox).not.toBeNull(); expect(concurrentBox).not.toBeNull();
    expect(namedBox!.x + namedBox!.width).toBeLessThanOrEqual(concurrentBox!.x + 1);
    expect(namedBox!.y).toBeLessThan(concurrentBox!.y);
    await page.getByLabel('Scorrimento agenda', { exact: true }).scrollIntoViewIfNeeded();
    await page.screenshot({ path: info.outputPath('agenda-day-desktop.png'), fullPage: false });
    await named.getByRole('button').click();
    const dialog = page.getByRole('dialog', { name: 'Incontro Google dimostrativo', exact: true });
    await expect(dialog).toBeVisible(); await expect(dialog).toContainText('Sala dimostrativa');
    await expect(dialog).toContainText('Agenda sintetica verificata.'); await expect(dialog).toContainText('Europe/Rome');
    await expect(dialog.locator('img, iframe, script')).toHaveCount(0);
    await expect(dialog.getByRole('link', { name: 'Partecipa con Google Meet ↗', exact: true })).toHaveAttribute('href', 'https://meet.google.com/abc-defg-hij');
    await expect(dialog.getByLabel('Partecipanti')).toContainText('Ospite di prova');
    await expect(dialog.getByLabel('Partecipanti')).toContainText('Confermato');
    await expect(dialog.getByLabel('Promemoria')).toContainText('30 minuti prima');
    await expect(dialog.locator('a[href="https://msgsndr.com/widget/booking/synthetic-calendar?event_id=synthetic-booking"]')).toHaveCount(1);
    await expect(dialog.locator('a[href="https://msgsndr.com/widget/cancel-booking?event_id=synthetic-booking"]')).toHaveCount(1);
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin });
    await dialog.getByRole('button', { name: 'Copia link Meet', exact: true }).click();
    await expect(dialog.getByRole('status')).toHaveText('Copiato negli appunti.');
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('https://meet.google.com/abc-defg-hij');
    await dialog.getByRole('button', { name: 'Copia dettagli', exact: true }).click();
    const copied = await page.evaluate(() => navigator.clipboard.readText());
    expect(copied).toContain('Incontro Google dimostrativo'); expect(copied).toContain('ospite@example.test');
    await dialog.getByRole('button', { name: 'Copia link evento', exact: true }).click();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('https://www.google.com/calendar/event?eid=c3ludGhldGlj');
    const original = dialog.getByRole('link', { name: 'Apri in Google Calendar ↗', exact: true });
    await expect(original).toHaveAttribute('href', 'https://www.google.com/calendar/event?eid=c3ludGhldGlj');
    await expect(original).toHaveAttribute('target', '_blank'); await expect(original).toHaveAttribute('rel', 'noopener noreferrer');
    await expect(original).toHaveAttribute('referrerpolicy', 'no-referrer');
    expect(await page.content()).not.toContain('provider_secret'); expect(await page.content()).not.toContain('third.invalid');
    await page.screenshot({ path: info.outputPath('google-event-details-desktop.png'), fullPage: true });
    await page.keyboard.press('Escape'); await expect(dialog).not.toBeVisible();
    await named.getByRole('button').focus(); await page.keyboard.press('Enter'); await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: 'Chiudi', exact: true }).click();
    await page.getByLabel('Giorno visualizzato').selectOption('2030-06-09');
    await expect(page.getByText('Nessun impegno', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Settimana', exact: true }).click();
    await expect(grid.locator(':scope > section')).toHaveCount(7);
    await appointment.getByRole('link', { name: 'Ada Esempio', exact: true }).click();
    await expect(page).toHaveURL(/\/leads\/agenda-booked$/);
    await expect(page.getByRole('heading', { name: 'Appuntamento', exact: true })).toBeVisible();
    await page.goto('/calendars?date=' + agendaDate);
    await page.getByRole('link', { name: 'Settimana successiva →', exact: true }).click();
    await expect(page.locator('input[name="date"]')).toHaveValue('2030-06-10');
    await expect(page.getByText('Nessun appuntamento CRM', { exact: true })).toBeVisible();
    await expect(page.locator('[data-calendar-entry]')).toHaveCount(0);
    await page.screenshot({ path: info.outputPath('agenda-empty-week.png'), fullPage: true });
    await page.getByRole('link', { name: 'Settimana successiva →', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Disponibilità Google non verificabile.' })).toBeVisible();
    await expect(page.getByText('Nessuna occupazione Google nella settimana selezionata.', { exact: true })).toHaveCount(0);
    await page.getByRole('link', { name: '← Settimana precedente', exact: true }).click();
    await expect(page.locator('input[name="date"]')).toHaveValue('2030-06-10');
    await page.getByRole('link', { name: 'Questa settimana', exact: true }).click();
    await expect(page.locator('input[name="date"]')).toHaveValue(calendarWeek(undefined).startDate);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/calendars?date=' + agendaDate);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await expect(page.getByRole('link', { name: 'Ada Esempio', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Incontro Google dimostrativo', exact: true }).click();
    await expect(page.getByRole('dialog', { name: 'Incontro Google dimostrativo', exact: true })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: info.outputPath('agenda-mobile.png'), fullPage: false });
  } finally { await context.close(); }
});

test('Admin and the configured Setter select all referents, preserve the selection across weeks and disclose only admitted Lead names', async ({ browser }) => {
  for (const id of [agendaIds.admin, agendaIds.setter]) {
    const context = await contextFor(browser, id), page = await context.newPage();
    try {
      await page.goto('/calendars?date=' + agendaDate);
      const people = page.getByLabel('Utente', { exact: true });
      for (const actorId of Object.values(agendaIds)) await expect(people.locator('option[value="' + actorId + '"]')).toHaveCount(1);
      await people.selectOption(agendaIds.pilot); await page.getByRole('button', { name: 'Mostra calendario', exact: true }).click();
      await expect(people).toHaveValue(agendaIds.pilot);
      await expect(page.locator('[data-calendar-entry="google"]')).toHaveCount(5);
      await expect(page.locator('[data-calendar-entry="google-event"]')).toHaveCount(0);
      const restrictedFlight = await context.request.get('/calendars?date=' + agendaDate + '&user=' + agendaIds.pilot, { headers: { RSC: '1' } });
      for (const secret of ['Incontro Google dimostrativo', 'Sala dimostrativa', 'Agenda sintetica verificata', 'Giornata dimostrativa', 'c3ludGhldGlj',
        'ospite@example.test', 'abc-defg-hij', 'synthetic-booking']) {
        expect(await page.content()).not.toContain(secret); expect(await restrictedFlight.text()).not.toContain(secret);
      }
      if (id === agendaIds.admin) await expect(page.getByRole('link', { name: 'Ada Esempio', exact: true })).toBeVisible();
      else {
        await expect(page.getByText('Impegno riservato', { exact: true }).first()).toBeVisible();
        await expect(page.locator('main a[href="/leads/agenda-booked"]')).toHaveCount(0);
        await expect(page.getByRole('button', { name: 'Apri appuntamento', exact: true })).toHaveCount(0);
        const html = await page.content();
        for (const secret of ['Ada Esempio', 'Officina Dimostrativa', 'AGENDA_PRIVATE_NOTE_EXCLUDED']) expect(html).not.toContain(secret);
        const flight = await context.request.get('/calendars?date=' + agendaDate + '&user=' + agendaIds.pilot, { headers: { RSC: '1' } });
        expect(flight.status()).toBe(200);
        for (const secret of ['Ada Esempio', 'Officina Dimostrativa', 'AGENDA_PRIVATE_NOTE_EXCLUDED']) expect(await flight.text()).not.toContain(secret);
        const denied = await context.newPage(); await denied.goto('/leads/agenda-booked');
        await expect(denied.getByRole('heading', { name: 'Lead non trovato', exact: true })).toBeVisible();
        await denied.close();
      }
      await page.getByRole('link', { name: 'Settimana successiva →', exact: true }).click();
      await expect(people).toHaveValue(agendaIds.pilot);
      await page.getByRole('link', { name: 'Questa settimana', exact: true }).click();
      await expect(people).toHaveValue(agendaIds.pilot);
      await expect(page.getByRole('button', { name: 'Collega il mio Google Calendar', exact: true })).toHaveCount(0);
    } finally { await context.close(); }
  }
});

test('other profiles remain own-only; technical assignments and office retain the same authorized practice without Lead disclosure', async ({ browser }) => {
  const contexts: BrowserContext[] = [];
  try {
    for (const id of [agendaIds.other, agendaIds.technical]) {
      const context = await contextFor(browser, id); contexts.push(context);
      const page = await context.newPage(); await page.goto('/calendars?date=' + agendaDate);
      await expect(page.getByLabel('Utente', { exact: true })).toHaveCount(0);
      await expect(page.getByRole('button', { name: 'Collega il mio Google Calendar', exact: true })).toHaveCount(0);
      expect((await page.request.get('/calendars?date=' + agendaDate + '&user=' + agendaIds.pilot)).status()).toBe(404);
      if (id === agendaIds.technical) {
        await expect(page.getByText('Impegno riservato', { exact: true })).toBeVisible();
        expect(await page.content()).not.toContain(agendaPrivateMarker);
        expect(await page.content()).not.toContain('agenda-technical-private');
        await expect(page.locator('main a[href^="/leads/"]')).toHaveCount(0);
        await expect(page.getByRole('button', { name: 'Apri appuntamento', exact: true })).toHaveCount(0);
        await page.goto('/assignments');
        await expect(page.getByRole('heading', { name: 'Le mie assegnazioni', exact: true })).toBeVisible();
        await expect(page.getByRole('link', { name: 'Pratica agenda assegnata', exact: true })).toBeVisible();
        expect(await page.content()).not.toContain('AGENDA_PRATICA_ALTRUI');
        expect((await page.request.get('/assignments?kind=Lead')).status()).toBe(404);
        await page.goto('/technical-office');
        await expect(page.getByRole('heading', { name: 'Ufficio Tecnico', exact: true })).toBeVisible();
        expect(await page.content()).not.toContain('AGENDA_PRATICA_ALTRUI');
        await page.getByRole('link', { name: 'Lista pratiche', exact: true }).click();
        await expect(page.locator('main')).toContainText('Pratica agenda assegnata');
        expect(await page.content()).not.toContain('AGENDA_PRATICA_ALTRUI');
        expect(await page.content()).not.toContain(agendaPrivateMarker);
        expect((await page.request.get('/technical-office/practices/agenda-practice-foreign')).status()).toBe(404);
      } else await expect(page.getByText('Nessun appuntamento CRM', { exact: true })).toBeVisible();
      expect(await page.content()).not.toContain('Incontro Google dimostrativo');
    }
  } finally { await Promise.all(contexts.map(context => context.close())); }
});

test('an unavailable Google event list preserves anonymous busy time and never presents an error payload as event details', async ({ browser }, info) => {
  const context = await contextFor(browser, agendaIds.pilot), page = await context.newPage();
  try {
    await page.goto('/calendars?date=2030-06-24');
    await expect(page.getByRole('status').filter({ hasText: 'Dettagli degli eventi Google non disponibili.' })).toBeVisible();
    await expect(page.locator('[data-calendar-entry="google-event"]')).toHaveCount(0);
    await expect(page.locator('[data-calendar-entry="google"]')).toHaveCount(1);
    await expect(page.locator('[data-calendar-entry="google"]')).toContainText('12:00 – 13:00');
    await expect(page.getByText('Nessuna occupazione Google nella settimana selezionata.', { exact: true })).toHaveCount(0);
    expect(await page.content()).not.toContain('PROVIDER_SECRET_NOT_FOR_UI');
    await page.screenshot({ path: info.outputPath('google-details-unavailable.png'), fullPage: true });
  } finally { await context.close(); }
});

test('CRM local event opens, copies, rejects a busy slot, moves once and cancels with confirmation; direct provider-bound edits are denied', async ({ browser }, info) => {
  const context = await contextFor(browser, agendaIds.setter), page = await context.newPage();
  const read = () => db.leadAppointment.findUniqueOrThrow({ where: { leadId: 'agenda-local-edit' } });
  try {
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin });
    await page.goto('/calendars?date=' + agendaDate);
    await page.setViewportSize({ width: 390, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await expect(page.getByLabel('Utente', { exact: true })).toBeVisible();
    await page.setViewportSize({ width: 1600, height: 1100 });
    await page.getByRole('button', { name: 'Giorno', exact: true }).click();
    const card = page.locator('article[data-calendar-entry="crm"]').filter({ has: page.getByRole('link', { name: 'Elena Locale', exact: true }) });
    const dialog = page.getByRole('dialog', { name: 'Appuntamento CRM · Elena Locale', exact: true });
    const open = async () => {
      if (await dialog.isVisible()) await dialog.getByRole('button', { name: 'Chiudi', exact: true }).click();
      await card.getByRole('button', { name: 'Apri appuntamento', exact: true }).focus();
      await page.keyboard.press('Enter'); await expect(dialog).toBeVisible();
    };
    await open();
    await expect(dialog).toContainText('appuntamento locale');
    await expect(dialog.getByRole('link', { name: 'Apri scheda Lead', exact: true })).toHaveAttribute('href', '/leads/agenda-local-edit');
    await dialog.getByRole('button', { name: 'Copia dettagli', exact: true }).click();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toContain('Elena Locale');
    await dialog.getByRole('button', { name: 'Copia link scheda', exact: true }).click();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(origin + '/leads/agenda-local-edit');
    const initial = await read();
    await dialog.getByRole('button', { name: 'Modifica appuntamento', exact: true }).click();
    await dialog.getByLabel('Data e ora di Roma', { exact: true }).fill('2030-06-03T11:00');
    await dialog.getByRole('button', { name: 'Salva modifica', exact: true }).click();
    await expect(dialog.getByRole('status')).toHaveText('La fascia è occupata. Scegli un altro orario.');
    expect(await read()).toEqual(initial);
    await dialog.getByLabel('Data e ora di Roma', { exact: true }).fill('2030-06-03T12:00');
    await dialog.getByLabel('Durata (minuti)', { exact: true }).fill('45');
    await page.screenshot({ path: info.outputPath('crm-appointment-edit-desktop.png'), fullPage: false });
    await dialog.getByRole('button', { name: 'Salva modifica', exact: true }).click();
    await expect.poll(async () => (await read()).startsAt.toISOString()).toBe('2030-06-03T10:00:00.000Z');
    await expect(card).toContainText('12:00 – 12:45');
    expect((await read()).id).toBe(initial.id); expect((await read()).version).toBe(initial.version + 1);
    await open(); await page.setViewportSize({ width: 390, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await dialog.getByRole('button', { name: 'Annulla appuntamento', exact: true }).click();
    await expect(dialog.getByLabel('Conferma annullamento')).toContainText('non verranno modificati calendari esterni');
    await page.screenshot({ path: info.outputPath('crm-appointment-cancel-mobile.png'), fullPage: false });
    await dialog.getByRole('button', { name: 'Mantieni appuntamento', exact: true }).click();
    expect((await read()).status).toBe('BOOKED');
    await dialog.getByRole('button', { name: 'Annulla appuntamento', exact: true }).click();
    const requestPromise = page.waitForRequest(req => req.method() === 'POST' && Boolean(req.headers()['next-action']));
    await dialog.getByRole('button', { name: 'Conferma annullamento', exact: true }).click();
    const request = await requestPromise, requestHeaders = await request.allHeaders();
    await expect.poll(async () => (await read()).status).toBe('CANCELLED');
    const cancelled = await read();
    expect(cancelled.version).toBe(initial.version + 2); expect(cancelled.syncState).toBe('LOCAL');
    expect(cancelled.externalEventId).toBeNull(); expect(cancelled.externalEtag).toBeNull();
    const headers = { 'Next-Action': requestHeaders['next-action'], 'Content-Type': requestHeaders['content-type'], Origin: origin };
    const replay = await context.request.post(request.url(), { headers, data: request.postDataBuffer()! });
    expect(replay.status()).toBe(200); expect(await read()).toEqual(cancelled);
    expect(await db.leadAppointment.count({ where: { leadId: 'agenda-local-edit' } })).toBe(1);
    expect((await db.lead.findUniqueOrThrow({ where: { id: 'agenda-local-edit' } })).nextActionDate).toBeNull();
    for (const event of ['lead_appointment_rescheduled', 'lead_appointment_cancelled'])
      expect(await db.auditLog.count({ where: { entityType: 'Lead', entityId: 'agenda-local-edit', event } })).toBe(1);
    await page.reload(); await expect(card).toContainText('Annullato'); await open();
    await expect(dialog.getByRole('button', { name: 'Annulla appuntamento', exact: true })).toHaveCount(0);

    const pilot = await contextFor(browser, agendaIds.pilot);
    try {
      const bound = await db.leadAppointment.findUniqueOrThrow({ where: { leadId: 'agenda-booked' } });
      const lead = await db.lead.findUniqueOrThrow({ where: { id: bound.leadId } });
      const response = await pilot.request.post(origin + '/calendars?date=' + agendaDate, { headers, data: JSON.stringify([{
        id: bound.id, leadId: lead.id, calendarId: bound.calendarId, expectedVersion: bound.version,
        leadVersion: lead.updatedAt.toISOString(), operation: 'CANCEL', startLocal: '2030-06-03T09:00', durationMinutes: 45,
      }]) });
      expect(await response.text()).toContain('Calendario o scheda non autorizzati.');
      expect(await db.leadAppointment.findUniqueOrThrow({ where: { id: bound.id } })).toEqual(bound);
    } finally { await pilot.close(); }
  } finally { await context.close(); }
});
