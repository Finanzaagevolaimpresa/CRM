import { test, expect, type Browser } from '@playwright/test';
import { PrismaClient } from '@prisma/client';
import { syntheticSession } from '../selective-sharing/fixtures';
import { assertAiOrchestratorEphemeralDatabaseIdentity } from '../db/ai-orchestrator-db-test-guard';
import { extensionIds } from './extension-fixtures';
import { agendaDate, agendaIds } from './fixtures';

const db = new PrismaClient(), origin = process.env.APP_ORIGIN ?? 'http://localhost:3063';
async function contextFor(browser: Browser, id: string) {
  const user = await db.user.findUniqueOrThrow({ where: { id } }), session = await syntheticSession(db, user);
  const context = await browser.newContext({ baseURL: origin, locale: 'it-IT', viewport: { width: 1600, height: 1100 } });
  await context.addCookies([{ name: process.env.AUTH_COOKIE_NAME ?? 'fai_crm_session', value: session.token, url: origin,
    httpOnly: true, sameSite: 'Strict', expires: session.session.expiresAt }]);
  await context.route(url => !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname), route => route.abort('blockedbyclient'));
  return context;
}
test.beforeAll(async () => { await assertAiOrchestratorEphemeralDatabaseIdentity(db); });
test.afterAll(async () => { await db.$disconnect(); });

test('two independent owners open and copy only their own Google events, with read-only consent and controlled revocation', async ({ browser }, info) => {
  for (const [id, letter, meet] of [[extensionIds.a, 'A', 'aaa-bbbb-ccc'], [extensionIds.b, 'B', 'ddd-eeee-fff']]) {
    const context = await contextFor(browser, id), page = await context.newPage();
    try {
      await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin });
      await page.goto('/calendars?date=' + agendaDate);
      await expect(page.getByRole('heading', { name: 'Calendari', exact: true })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Collega il mio Google Calendar', exact: true })).toBeVisible();
      await expect(page.getByLabel('Utente', { exact: true })).toHaveCount(0);
      const title = 'Incontro riservato titolare ' + letter;
      await page.getByRole('button', { name: title, exact: true }).click();
      const dialog = page.getByRole('dialog', { name: title, exact: true });
      await expect(dialog).toContainText('15:00');
      await expect(dialog).toContainText('Contenuto esclusivo ' + id);
      await expect(dialog.getByRole('link', { name: 'Partecipa con Google Meet ↗', exact: true })).toHaveAttribute('href', 'https://meet.google.com/' + meet);
      await dialog.getByRole('button', { name: 'Copia dettagli', exact: true }).click();
      const copied = await page.evaluate(() => navigator.clipboard.readText());
      expect(copied).toContain(title); expect(copied).not.toContain('titolare ' + (letter === 'A' ? 'B' : 'A'));
      await expect(dialog.getByRole('button', { name: /Modifica|Annulla/ })).toHaveCount(0);
      await page.screenshot({ path: info.outputPath('owner-' + letter + '-details.png'), fullPage: false });
      await page.keyboard.press('Escape');
      expect(await page.content()).not.toContain('Incontro riservato titolare ' + (letter === 'A' ? 'B' : 'A'));
      const other = id === extensionIds.a ? extensionIds.b : extensionIds.a;
      expect((await context.request.get('/calendars?date=' + agendaDate + '&user=' + other)).status()).toBe(404);
      if (id === extensionIds.b) {
        await expect(page.locator('main a[href^="/leads/"]')).toHaveCount(0);
        expect((await context.request.get('/leads/extension-local')).status()).toBe(404);
      }
      await page.goto('/calendars?date=2030-06-17');
      await expect(page.getByRole('status').filter({ hasText: 'Collegamento Google da rinnovare.' })).toBeVisible();
      await expect(page.getByRole('status').filter({ hasText: 'Disponibilità Google non verificabile.' })).toBeVisible();
      await expect(page.locator('[data-calendar-entry="google-event"], [data-calendar-entry="google"]')).toHaveCount(0);
      expect(await page.content()).not.toContain('SYNTHETIC_REVOCATION_PRIVATE');
    } finally { await context.close(); }
  }
});

test('Admin and the nominated Setter select both owners but receive anonymous Google intervals only, including RSC payloads', async ({ browser }, info) => {
  for (const id of [agendaIds.admin, agendaIds.setter]) {
    const context = await contextFor(browser, id), page = await context.newPage();
    try {
      await page.goto('/calendars?date=' + agendaDate);
      const selector = page.getByLabel('Utente', { exact: true });
      await expect(selector.locator('option[value="' + extensionIds.disabled + '"]')).toHaveCount(0);
      for (const owner of [extensionIds.a, extensionIds.b]) {
        await selector.selectOption(owner); await page.getByRole('button', { name: 'Mostra calendario', exact: true }).click();
        await expect(selector).toHaveValue(owner);
        const busy = page.locator('[data-calendar-entry="google"]');
        await expect(busy).toHaveCount(1); await expect(busy).toContainText('15:00 – 16:00'); await expect(busy).toContainText('Occupato');
        await expect(busy.locator('a,button')).toHaveCount(0);
        await expect(page.locator('[data-calendar-entry="google-event"]')).toHaveCount(0);
        const rsc = await context.request.get('/calendars?date=' + agendaDate + '&user=' + owner, { headers: { RSC: '1' } });
        expect(rsc.status()).toBe(200);
        for (const text of [await page.content(), await rsc.text()]) for (const secret of ['private-event-', 'Incontro riservato titolare',
          'Contenuto esclusivo', 'meet.google.com/', 'calendar/event?eid=', 'access-extension-', 'refresh-extension-', 'subject-extension-'])
          expect(text).not.toContain(secret);
        await busy.scrollIntoViewIfNeeded();
        await page.screenshot({ path: info.outputPath((id === agendaIds.admin ? 'admin' : 'setter') + '-' + owner + '-anonymous.png'), fullPage: false });
      }
      expect((await context.request.get('/calendars?user=' + extensionIds.disabled)).status()).toBe(404);
    } finally { await context.close(); }
  }
});

test('all remaining operational roles have a personal local agenda without Lead access; disabled profiles cannot use it', async ({ browser }, info) => {
  const ownersBefore = await db.personalCalendar.findMany({ where: { userId: { in: [extensionIds.a, extensionIds.b] } }, orderBy: { userId: 'asc' } });
  const admitted = await contextFor(browser, extensionIds.a);
  let actionName: string;
  try {
    const page = await admitted.newPage(); await page.goto('/calendars?date=' + agendaDate);
    actionName = (await page.getByRole('button', { name: 'Collega il mio Google Calendar', exact: true })
      .locator('xpath=ancestor::form').locator('input[name^="$ACTION_ID_"]').getAttribute('name'))!;
    expect(actionName).toBeTruthy();
  } finally { await admitted.close(); }
  for (const id of [extensionIds.direzione, extensionIds.revisore, extensionIds.amministrazione, extensionIds.backoffice, extensionIds.collaboratore_limitato]) {
    const context = await contextFor(browser, id), page = await context.newPage();
    try {
      await page.goto('/calendars?date=' + agendaDate);
      await expect(page.getByRole('heading', { name: 'Calendari', exact: true })).toBeVisible();
      await expect(page.getByRole('heading', { name: 'Le mie fasce', exact: true })).toBeVisible();
      await page.locator('input[name="start-1-0"]').fill('09:30');
      await page.getByRole('button', { name: 'Salva le mie fasce', exact: true }).click();
      await expect(page.getByRole('status').filter({ hasText: 'Fasce salvate.' })).toBeVisible();
      const calendar = await db.personalCalendar.findUniqueOrThrow({ where: { userId: id } });
      expect(calendar.availability).toContainEqual({ weekday: 1, startMinute: 570, endMinute: 1080 });
      await expect(page.getByText('Nessun appuntamento CRM', { exact: true })).toBeVisible();
      await expect(page.getByLabel('Utente', { exact: true })).toHaveCount(0);
      await expect(page.getByRole('button', { name: 'Collega il mio Google Calendar', exact: true })).toHaveCount(0);
      const beforeAttempts = await db.googleCalendarOAuthState.count({ where: { userId: id } });
      const forged = await context.request.post('/calendars', { multipart: { [actionName]: '' }, headers: { Origin: origin }, maxRedirects: 0 });
      expect(forged.status()).toBe(303); expect(forged.headers().location).toMatch(/\/calendars\?connection=unavailable$/);
      expect(await db.googleCalendarOAuthState.count({ where: { userId: id } })).toBe(beforeAttempts);
      await expect(page.locator('main a[href^="/leads/"]')).toHaveCount(0);
      expect((await context.request.get('/calendars?user=' + extensionIds.a)).status()).toBe(404);
      const denied = await context.request.get('/leads/extension-local');
      expect(await denied.text()).not.toContain('Carla Esempio locale');
      expect(denied.status() === 404 || ['/login', '/forbidden', '/dashboard'].some(path => denied.url().includes(path))).toBe(true);
      if (id === extensionIds.backoffice) await page.screenshot({ path: info.outputPath('technical-local-agenda.png'), fullPage: false });
    } finally { await context.close(); }
  }
  expect(await db.personalCalendar.findMany({ where: { userId: { in: [extensionIds.a, extensionIds.b] } }, orderBy: { userId: 'asc' } })).toEqual(ownersBefore);
  const disabled = await contextFor(browser, extensionIds.disabled);
  try {
    const response = await disabled.request.get('/calendars?date=' + agendaDate);
    expect(response.url()).toContain('/login'); expect(await response.text()).not.toContain('Incontro riservato titolare');
  } finally { await disabled.close(); }
});

test('a read-only Google connection keeps local editing local; disconnect removes access without affecting another owner', async ({ browser }, info) => {
  const context = await contextFor(browser, extensionIds.a), page = await context.newPage();
  const read = () => db.leadAppointment.findUniqueOrThrow({ where: { leadId: 'extension-local' } });
  try {
    const initial = await read();
    await page.goto('/calendars?date=' + agendaDate);
    const card = page.locator('article[data-calendar-entry="crm"]').filter({ hasText: 'Carla Esempio locale' });
    const dialog = page.getByRole('dialog', { name: 'Appuntamento CRM · Carla Esempio locale', exact: true });
    await card.getByRole('button', { name: 'Apri appuntamento', exact: true }).click();
    await dialog.getByRole('button', { name: 'Modifica appuntamento', exact: true }).click();
    await dialog.getByLabel('Data e ora di Roma', { exact: true }).fill('2030-06-03T15:00');
    await dialog.getByRole('button', { name: 'Salva modifica', exact: true }).click();
    await expect(dialog.getByRole('status')).toHaveText('La fascia è occupata. Scegli un altro orario.');
    expect(await read()).toEqual(initial);
    await dialog.getByLabel('Data e ora di Roma', { exact: true }).fill('2030-06-03T11:00');
    await dialog.getByRole('button', { name: 'Salva modifica', exact: true }).click();
    await expect(card).toContainText('11:00 – 11:30');
    const moved = await read(); expect(moved.version).toBe(initial.version + 1); expect(moved.id).toBe(initial.id);
    expect(moved.syncState).toBe('LOCAL'); expect(moved.externalEventId).toBeNull(); expect(moved.externalEtag).toBeNull();
    if (await dialog.isVisible()) await dialog.getByRole('button', { name: 'Chiudi', exact: true }).click();
    await page.getByRole('button', { name: 'Giorno', exact: true }).click();
    await page.getByLabel('Scorrimento agenda', { exact: true }).scrollIntoViewIfNeeded();
    await page.screenshot({ path: info.outputPath('extension-day-local-and-google.png'), fullPage: false });
    await page.getByRole('button', { name: 'Scollega il mio Google Calendar dal CRM', exact: true }).click();
    await expect(page).toHaveURL(/connection=disconnected/);
    await page.goto('/calendars?date=' + agendaDate);
    await expect(page.locator('[data-calendar-entry="google-event"]')).toHaveCount(0);
    await expect(page.getByText('Google scollegato dal CRM.', { exact: false })).toBeVisible();
    expect(await read()).toEqual(moved);
    await card.getByRole('button', { name: 'Apri appuntamento', exact: true }).click();
    await dialog.getByRole('button', { name: 'Annulla appuntamento', exact: true }).click();
    await dialog.getByRole('button', { name: 'Conferma annullamento', exact: true }).click();
    await expect.poll(async () => (await read()).status).toBe('CANCELLED');
    expect((await read()).syncState).toBe('LOCAL');
    expect(await db.leadAppointment.count({ where: { leadId: 'extension-local' } })).toBe(1);
    const credential = await db.googleCalendarCredential.findUniqueOrThrow({ where: { userId: extensionIds.a } });
    expect(credential.accessTokenCiphertext).toBe(''); expect(credential.refreshTokenCiphertext).toBe('');
    const second = await contextFor(browser, extensionIds.b);
    try {
      const other = await second.newPage(); await other.goto('/calendars?date=' + agendaDate);
      await expect(other.getByRole('button', { name: 'Incontro riservato titolare B', exact: true })).toBeVisible();
    } finally { await second.close(); }
  } finally { await context.close(); }
});
