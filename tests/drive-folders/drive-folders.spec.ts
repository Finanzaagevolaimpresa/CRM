import { test, expect, type Page, type Browser } from '@playwright/test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { PrismaClient } from '@prisma/client';
import { assertAiOrchestratorEphemeralDatabaseIdentity } from '../db/ai-orchestrator-db-test-guard';
const db = new PrismaClient();
type Person = { id: string; email: string; name: string };
const f = JSON.parse(readFileSync(path.join(process.env.FOLDER_EVIDENCE!, 'fixture.json'), 'utf8')) as {
  clientId: string; emptyClientId: string; emptyPracticeId: string; people: Record<string, Person>;
  practiceFolders: { practiceId: string; folderId: string; url: string; title: string; uploadFolderId: string; uploadUrl: string; uploadTitle: string }[];
};
const password = process.env.FOLDER_BROWSER_PASSWORD!, origin = process.env.APP_ORIGIN!;
test.beforeAll(async () => { await assertAiOrchestratorEphemeralDatabaseIdentity(db); });
test.afterAll(async () => db.$disconnect());
async function session(browser: Browser, name: string, stepUp = false) {
  const context = await browser.newContext();
  // The feature opens a reference. No Google authentication, playback or external
  // folder content is simulated as a real-world PASS; all egress is rejected.
  await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  const page = await context.newPage(); await page.goto('/login');
  await page.locator('body > span[hidden][data-interactive-ready="true"]').waitFor({ state: 'attached' });
  await page.getByLabel('Email', { exact: true }).fill(f.people[name].email);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Login interno', exact: true }).click();
  await expect(page).toHaveURL(/\/dashboard$/);
  await expect(page.getByRole('heading', { name: 'Dashboard', exact: true })).toBeVisible();
  if (stepUp) await confirmIdentity(page);
  return { page, context };
}
async function confirmIdentity(page: Page) {
  await page.goto('/settings/security'); await page.getByLabel('Password corrente', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Conferma per 30 minuti', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Rimuovi conferma', exact: true })).toBeVisible();
}
async function editor(page: Page, id: string) {
  await page.goto('/drive-folders/manage/' + id);
  await page.locator('[data-testid="drive-folder-editor"][data-interactive-ready="true"]').waitFor();
}
async function confirm(page: Page, operation: string) {
  await page.getByRole('button', { name: operation, exact: true }).click();
  await page.getByLabel('Confermo il riepilogo esatto', { exact: true }).check();
  await page.getByRole('button', { name: 'Conferma operazione', exact: true }).click();
  const saved = page.getByRole('link', { name: 'Riapri la scheda salvata', exact: true });
  await expect(saved).toBeVisible();
  const href = (await saved.getAttribute('href'))!; await saved.click();
  await expect(page).toHaveURL(new RegExp(href + '$'));
  await page.locator('[data-testid="drive-folder-editor"][data-interactive-ready="true"]').waitFor();
  return href.split('/').at(-1)!;
}
async function form(page: Page, title: string) {
  await page.getByLabel('Cliente / account', { exact: true }).selectOption(f.clientId);
  await page.getByLabel('Titolo del fascicolo', { exact: true }).fill(title);
  await page.getByLabel('Link della cartella Google Drive', { exact: true }).fill('https://drive.google.com/drive/folders/synthetic_browser_' + title.replaceAll(' ', '_'));
  await page.getByLabel(new RegExp(f.people.commercial.email.replaceAll('.', '\\.'))).check();
  await page.getByLabel(new RegExp(f.people.technical.email.replaceAll('.', '\\.'))).check();
  await page.getByLabel(/Ho verificato cartella, sottocartelle/).check();
}
async function sessionResponse(page: Page, target: string, method = 'GET') {
  // Playwright's cookie jar treats localhost as a secure local context, as the
  // browser does. Use the normal authenticated context without extracting or
  // weakening cookies. No redirect is followed, including the Drive Location.
  expect(new URL(origin).hostname).toBe('localhost');
  const response = await page.request.fetch(target, { method, maxRedirects: 0 });
  expect(response.headers().location ?? '').not.toContain('/login');
  return response;
}
async function direct(page: Page, id: string, method = 'GET') {
  return sessionResponse(page, '/drive-folders/' + id + '/open', method);
}

test('normal Admin path: one reference across library/client, selection, search, reload, revocation and restore', async ({ browser }) => {
  const admin = await session(browser, 'admin', true), commercial = await session(browser, 'commercial'), technical = await session(browser, 'technical'), outsider = await session(browser, 'outsider'), disabled = await session(browser, 'disabled');
  try {
    await admin.page.goto('/clients/' + f.emptyClientId);
    await admin.page.locator('body > span[hidden][data-interactive-ready="true"]').waitFor({ state: 'attached' });
    await expect(admin.page.getByText('Nessun fascicolo collegato', { exact: true })).toBeVisible();
    const clientEntry = admin.page.getByRole('link', { name: 'Collega cartella Drive a questo cliente', exact: true });
    await expect(clientEntry).toHaveAttribute('href', '/drive-folders/manage/new?client=' + f.emptyClientId);
    // Exercise the actual client entry after hydration, including its context.
    await clientEntry.click();
    await expect(admin.page).toHaveURL(origin + '/drive-folders/manage/new?client=' + f.emptyClientId);
    await admin.page.locator('[data-testid="drive-folder-editor"][data-interactive-ready="true"]').waitFor();
    await expect(admin.page.getByLabel('Cliente / account', { exact: true })).toHaveValue(f.emptyClientId);
    await form(admin.page, 'Synthetic Alpha Folder');
    await expect(admin.page.getByLabel(new RegExp(f.people.disabled.email.replaceAll('.', '\\.')))).toBeDisabled();
    const id = await confirm(admin.page, 'Salva bozza privata');
    await commercial.page.goto('/drive-folders'); await expect(commercial.page.getByText('Synthetic Alpha Folder', { exact: true })).toHaveCount(0);
    expect((await direct(commercial.page, id)).status()).toBe(404);
    await confirm(admin.page, 'Attiva per le persone scelte');
    for (const { page } of [commercial, technical]) {
      await page.goto('/drive-folders'); await expect(page.getByRole('heading', { name: 'Synthetic Alpha Folder', exact: true })).toBeVisible();
      await page.reload(); await expect(page.getByRole('heading', { name: 'Synthetic Alpha Folder', exact: true })).toBeVisible();
      await page.getByLabel('Cerca cliente o titolo').fill('Alpha'); await page.getByRole('button', { name: 'Cerca', exact: true }).click();
      await expect(page.getByRole('heading', { name: 'Synthetic Alpha Folder', exact: true })).toBeVisible();
      const response = await direct(page, id); expect(response.status()).toBe(302);
      expect(response.headers().location).toBe('https://drive.google.com/drive/folders/synthetic_browser_Synthetic_Alpha_Folder');
      expect(response.headers()['cache-control']).toContain('no-store'); expect((await direct(page, id, 'HEAD')).status()).toBe(302);
      expect((await sessionResponse(page, '/drive-folders/manage/' + id)).status()).toBe(404);
    }
    await commercial.page.goto('/clients/' + f.clientId);
    await expect(commercial.page.locator('#file-condivisi [data-folder-id="' + id + '"]')).toHaveCount(1);
    await outsider.page.goto('/drive-folders?q=Alpha'); await expect(outsider.page.getByText('Synthetic Alpha Folder', { exact: true })).toHaveCount(0);
    expect((await direct(outsider.page, id)).status()).toBe(404);
    expect((await direct(disabled.page, id, 'HEAD')).status()).toBe(404);
    expect((await sessionResponse(technical.page, '/payments')).status()).toBe(404);
    expect((await sessionResponse(technical.page, '/contracts')).status()).toBe(404);
    await confirm(admin.page, 'Disabilita il riferimento CRM');
    for (const { page } of [commercial, technical]) { await page.goto('/drive-folders'); await expect(page.getByText('Synthetic Alpha Folder', { exact: true })).toHaveCount(0); expect((await direct(page, id)).status()).toBe(404); }
    await confirm(admin.page, 'Attiva per le persone scelte'); expect((await direct(commercial.page, id)).status()).toBe(302);
    await confirm(admin.page, 'Disabilita il riferimento CRM');
    expect(await db.adminRecordRevision.count({ where: { model: 'DriveFolderReference', recordId: id, operation: 'CREATE' } })).toBe(1);
    expect(await db.document.count()).toBe(0); expect(await db.videoEntry.count()).toBe(0);
  } finally { for (const item of [admin, commercial, technical, outsider, disabled]) await item.context.close(); }
});
test('ordinary UI identity reconfirmation preserves choices and terminally closes the first attempt', async ({ browser }) => {
  const admin = await session(browser, 'admin');
  try {
    await editor(admin.page, 'new'); await form(admin.page, 'Synthetic Continued Folder');
    await admin.page.getByRole('button', { name: 'Salva bozza privata', exact: true }).click();
    await admin.page.getByLabel('Confermo il riepilogo esatto', { exact: true }).check();
    await admin.page.getByRole('button', { name: 'Conferma operazione', exact: true }).click();
    await expect(admin.page.getByText(/Tentativo chiuso senza modifica/)).toBeVisible();
    await expect(admin.page.getByLabel('Titolo del fascicolo', { exact: true })).toHaveValue('Synthetic Continued Folder');
    await admin.page.getByLabel('Password corrente', { exact: true }).fill(password);
    await admin.page.getByRole('button', { name: 'Conferma identità e conserva le scelte', exact: true }).click();
    const id = await confirm(admin.page, 'Salva bozza privata');
    await admin.page.reload(); await expect(admin.page.getByLabel('Titolo del fascicolo', { exact: true })).toHaveValue('Synthetic Continued Folder');
    expect(await db.adminRecordRevision.count({ where: { model: 'DriveFolderReference', recordId: id, operation: 'CLOSE' } })).toBe(1);
    expect(await db.adminRecordRevision.count({ where: { model: 'DriveFolderReference', recordId: id, operation: 'CREATE' } })).toBe(1);
  } finally { await admin.context.close(); }
});

test('Admin client chooser and exact practice entry open the verified folder with a contextual server check', async ({ browser }) => {
  const admin = await session(browser, 'admin', true);
  try {
    await admin.page.goto('/clients/' + f.clientId);
    for (const item of f.practiceFolders) {
      const card = admin.page.locator('#file-condivisi [data-folder-id="' + item.folderId + '"]');
      await expect(card.getByRole('heading', { name: item.title, exact: true })).toBeVisible();
      const href = await card.getByRole('link', { name: 'Apri cartella Drive', exact: true }).getAttribute('href');
      expect(href).toContain('context=CLIENT&record=' + f.clientId);
      const response = await sessionResponse(admin.page, href!);
      expect(response.status()).toBe(302); expect(response.headers().location).toBe(item.url);
    }
    await admin.page.locator('#file-condivisi').screenshot({ path: path.join(process.env.FOLDER_EVIDENCE!, 'client-folders-desktop.png') });
    const item = f.practiceFolders[0];
    await admin.page.goto('/technical-office/practices/' + item.practiceId);
    const panel = admin.page.locator('#cartella-drive');
    await expect(panel.getByText(item.title, { exact: true })).toBeVisible();
    await expect(panel.getByText(f.practiceFolders[1].title, { exact: true })).toHaveCount(0);
    await panel.getByRole('link', { name: 'Collega cartella a questa pratica', exact: true }).click();
    await expect(admin.page.getByLabel('Pratica associata', { exact: true })).toHaveValue(item.practiceId);
    await expect(admin.page.getByLabel('Cliente / account', { exact: true })).toHaveValue(f.clientId);
  } finally { await admin.context.close(); }
});

test('two technical profiles see only their assigned practice folders; direct foreign links and confidential routes stay denied', async ({ browser }) => {
  const technicians = [await session(browser, 'technical'), await session(browser, 'technicalB')];
  try {
    for (const [index, technician] of technicians.entries()) {
      const own = f.practiceFolders[index], other = f.practiceFolders[1 - index];
      await technician.page.goto('/technical-work');
      await expect(technician.page.locator('[data-operational-record="' + other.practiceId + '"]')).toHaveCount(0);
      await technician.page.locator('[data-operational-record="' + own.practiceId + '"]').getByRole('link').click();
      await expect(technician.page).toHaveURL(new RegExp('/' + own.practiceId + '$'));
      const panel = technician.page.locator('#cartella-drive');
      await expect(panel.getByText(own.title, { exact: true })).toBeVisible();
      await expect(panel.getByText(other.title, { exact: true })).toHaveCount(0);
      const href = await panel.getByRole('link', { name: 'Apri cartella Drive', exact: true }).getAttribute('href');
      const response = await sessionResponse(technician.page, href!);
      expect(response.status()).toBe(302); expect(response.headers().location).toBe(own.url);
      const uploadHref = await panel.getByRole('link', { name: 'Carica documenti in Drive', exact: true }).getAttribute('href');
      const uploadResponse = await sessionResponse(technician.page, uploadHref!);
      expect(uploadResponse.status()).toBe(302); expect(uploadResponse.headers().location).toBe(own.uploadUrl);
      await expect(panel.getByText(own.uploadTitle, { exact: true })).toBeVisible();
      await expect(panel.getByText(other.uploadTitle, { exact: true })).toHaveCount(0);
      expect((await direct(technician.page, other.folderId)).status()).toBe(404);
      expect((await direct(technician.page, other.uploadFolderId)).status()).toBe(404);
      expect((await sessionResponse(technician.page, '/drive-folders/' + own.uploadFolderId + '/open?context=PRACTICE&record=' + other.practiceId)).status()).toBe(404);
      expect((await sessionResponse(technician.page, '/drive-folders/' + own.folderId + '/open?context=PRACTICE&record=' + other.practiceId)).status()).toBe(404);
      for (const route of ['/clients/' + f.clientId, '/payments', '/contracts']) expect((await sessionResponse(technician.page, route)).status()).toBe(404);
      await technician.page.goto('/technical-work/practices/' + own.practiceId);
      await expect(panel.getByRole('link', { name: 'Apri cartella Drive', exact: true })).toBeVisible();
      await expect(panel.getByRole('link', { name: 'Carica documenti in Drive', exact: true })).toBeVisible();
      await panel.screenshot({ path: path.join(process.env.FOLDER_EVIDENCE!, 'technical-' + (index + 1) + '-folder-desktop.png') });
    }
  } finally { for (const item of technicians) await item.context.close(); }
});

test('Admin explicitly binds an existing client folder to a new practice and adds a separate upload destination', async ({ browser }) => {
  const admin = await session(browser, 'admin', true), technical = await session(browser, 'technical');
  try {
    await technical.page.goto('/technical-work/practices/' + f.emptyPracticeId);
    await expect(technical.page.locator('#cartella-drive').getByText(/Nessuna cartella disponibile/)).toBeVisible();
    const url = 'https://drive.google.com/drive/folders/synthetic_browser_existing_client';
    await editor(admin.page, 'new');
    await form(admin.page, 'Synthetic existing client dossier');
    await admin.page.getByLabel('Cliente / account', { exact: true }).selectOption(f.emptyClientId);
    await admin.page.getByLabel('Link della cartella Google Drive', { exact: true }).fill(url);
    await admin.page.getByLabel(/Ho verificato cartella, sottocartelle/).check();
    const clientReference = await confirm(admin.page, 'Salva bozza privata');
    await confirm(admin.page, 'Attiva per le persone scelte');
    const previous = await db.adminRecordRevision.findMany({ where: { recordId: clientReference } });
    await admin.page.goto('/technical-office/practices/' + f.emptyPracticeId);
    await admin.page.getByRole('link', { name: 'Collega cartella a questa pratica', exact: true }).click();
    await expect(admin.page.getByLabel('Pratica associata', { exact: true })).toHaveValue(f.emptyPracticeId);
    await admin.page.getByLabel('Titolo del fascicolo', { exact: true }).fill('Synthetic exact practice dossier');
    await admin.page.getByLabel('Link della cartella Google Drive', { exact: true }).fill(url);
    await admin.page.getByLabel(new RegExp(f.people.technical.email.replaceAll('.', '\\.'))).check();
    await admin.page.getByLabel(/Ho verificato cartella, sottocartelle/).check();
    const practiceReference = await confirm(admin.page, 'Salva bozza privata');
    await confirm(admin.page, 'Attiva per le persone scelte');
    await editor(admin.page, 'new');
    await admin.page.getByLabel('Cliente / account', { exact: true }).selectOption(f.emptyClientId);
    await admin.page.getByLabel('Pratica associata', { exact: true }).selectOption(f.emptyPracticeId);
    await admin.page.getByLabel('Uso del collegamento', { exact: true }).selectOption('UPLOAD');
    await admin.page.getByLabel('Titolo del fascicolo', { exact: true }).fill('Synthetic separate technical uploads');
    await admin.page.getByLabel('Link della cartella Google Drive', { exact: true }).fill(url + '_uploads');
    await admin.page.getByLabel(new RegExp(f.people.technical.email.replaceAll('.', '\\.'))).check();
    await admin.page.getByLabel(/Ho verificato cartella, sottocartelle/).check();
    const uploadReference = await confirm(admin.page, 'Salva bozza privata');
    await confirm(admin.page, 'Attiva per le persone scelte');
    await expect(admin.page.getByLabel('Uso del collegamento', { exact: true })).toBeDisabled();
    // Choosing another context cannot silently turn an existing upload link into a dossier.
    await admin.page.getByLabel('Cliente / account', { exact: true }).selectOption(f.clientId);
    await admin.page.getByLabel('Pratica associata', { exact: true }).selectOption(f.practiceFolders[0].practiceId);
    await expect(admin.page.getByLabel('Uso del collegamento', { exact: true })).toHaveValue('UPLOAD');
    await technical.page.goto('/technical-work/practices/' + f.emptyPracticeId);
    const panel = technical.page.locator('#cartella-drive');
    for (const [label, expected] of [['Apri cartella Drive', url], ['Carica documenti in Drive', url + '_uploads']]) {
      const href = await panel.getByRole('link', { name: label, exact: true }).getAttribute('href');
      const response = await sessionResponse(technical.page, href!);
      expect(response.status()).toBe(302); expect(response.headers().location).toBe(expected);
    }
    expect(await db.adminRecordRevision.findMany({ where: { recordId: clientReference } })).toEqual(previous);
    await panel.screenshot({ path: path.join(process.env.FOLDER_EVIDENCE!, 'new-practice-two-destinations-desktop.png') });
    for (const reference of [practiceReference, uploadReference, clientReference]) {
      await editor(admin.page, reference); await confirm(admin.page, 'Disabilita il riferimento CRM');
    }
    await technical.page.reload(); await expect(panel.getByRole('link', { name: 'Carica documenti in Drive', exact: true })).toHaveCount(0);
  } finally { await admin.context.close(); await technical.context.close(); }
});
