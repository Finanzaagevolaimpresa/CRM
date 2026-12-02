import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { PrismaClient } from '@prisma/client';
import { test, expect, type Page } from '@playwright/test';
import { assertAiOrchestratorEphemeralDatabaseIdentity } from '../db/ai-orchestrator-db-test-guard';
import { savePrivateDocumentFile } from '../../src/lib/storage';

const db = new PrismaClient(), evidence = process.env.SELECTIVE_CLIENT_EVIDENCE!, password = process.env.SELECTIVE_CLIENT_BROWSER_PASSWORD!;
const f = JSON.parse(readFileSync(path.join(evidence, 'fixture.json'), 'utf8')) as {
  synthetic: boolean; adminId: string; adminEmail: string; rows: { clientId: string; label: string; readerId: string; readerEmail: string;
    privateNote: string; companyId: string; companyName: string; projectId: string; projectTitle: string; leadId: string; otherClientId: string; otherLabel: string;
    person?: { id: string; membershipId: string; name: string; email: string };
    documents: { id: string; versionId: string; title: string; content: string; financial: boolean }[] }[];
};
async function login(page: Page, email: string, stepUp = false) {
  await page.goto('/login'); await page.locator('[data-interactive-ready="true"]').waitFor({ state: 'attached' });
  await page.getByLabel('Email', { exact: true }).fill(email); await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Login interno' }).click(); await expect(page).toHaveURL(/\/dashboard$/);
  if (stepUp) {
    await page.goto('/settings/security'); await page.locator('[data-interactive-ready="true"]').waitFor({ state: 'attached' });
    await page.getByLabel('Password corrente', { exact: true }).fill(password);
    const response = page.waitForResponse(r => new URL(r.url()).pathname === '/settings/security' && r.request().method() === 'POST');
    await page.getByRole('button', { name: /Conferma per (5|30) minuti/, exact: true }).click();
    expect((await response).status()).toBeLessThan(400);
    await expect(page.getByRole('button', { name: 'Rimuovi conferma', exact: true })).toBeVisible();
  }
}
async function prepare(page: Page, row: typeof f.rows[number]) {
  await page.goto('/clients/' + row.clientId + '/sharing');
  await page.locator('[data-testid="client-sharing"][data-interactive-ready="true"]').waitFor();
  await page.getByLabel('Persona esistente').selectOption(row.readerId);
  await page.getByLabel('Denominazione', { exact: true }).check(); await page.getByLabel('Stato', { exact: true }).check();
  await page.getByRole('button', { name: 'Anteprima come destinatario' }).click();
  const preview = page.getByRole('region', { name: 'Riepilogo e anteprima', exact: true });
  await expect(preview).toBeVisible(); await expect(preview).toContainText(row.label);
  await expect(preview).not.toContainText(row.privateNote); await expect(preview).not.toContainText(row.companyName);
  await expect(page.getByLabel('Persona esistente')).toHaveValue(row.readerId);
  await expect(page.getByLabel('Denominazione', { exact: true })).toBeChecked();
  await expect(page.getByLabel('Stato', { exact: true })).toBeChecked();
  expect(await db.selectiveClientGrant.count({ where: { clientId: row.clientId } })).toBe(0);
  await page.getByLabel('Confermo personalmente i campi del cliente, delle aziende e dei referenti, le versioni dei documenti, il destinatario e l’effetto sui permessi.').check();
}

async function revokeAfterReload(page: Page, clientId: string, delayHydration = false) {
  const scripts = /\/_next\/static\/.*\.js(?:\?|$)/;
  let releaseScripts!: () => void, blockedScripts = 0;
  const gate = new Promise<void>(resolve => { releaseScripts = resolve; });
  if (delayHydration) await page.route(scripts, async route => {
    blockedScripts++; await gate; await route.continue();
  });
  const confirmation = page.getByLabel('Confermo la revoca. Le copie già acquisite non possono essere recuperate.');
  const revoke = page.getByRole('button', { name: 'Revoca accesso', exact: true });
  try {
    await page.reload({ waitUntil: delayHydration ? 'commit' : 'load' });
    if (delayHydration) {
      await expect(revoke).toBeVisible(); await expect(revoke).toBeDisabled(); await expect(confirmation).toBeDisabled();
      await expect(page.getByRole('button', { name: 'Verifica ricevuta dell’operazione', exact: true })).toBeDisabled();
      await expect.poll(() => blockedScripts).toBeGreaterThan(0);
      await expect(page.getByTestId('client-sharing')).toHaveAttribute('data-interactive-ready', 'false');
    }
  } finally { releaseScripts(); }
  await expect(page.getByTestId('client-sharing')).toHaveAttribute('data-interactive-ready', 'true');
  if (delayHydration) await page.unroute(scripts);
  await confirmation.check();
  const response = page.waitForResponse(r => new URL(r.url()).pathname === `/clients/${clientId}/sharing` && r.request().method() === 'POST');
  await revoke.click();
  const result = await response, request = result.request(), headers = await request.allHeaders();
  expect(result.status()).toBe(200); expect(request.isNavigationRequest()).toBe(false);
  expect(headers['next-action']).toBeTruthy(); expect(headers.origin).toBe(new URL(page.url()).origin);
  await expect.poll(async () => (await db.selectiveClientGrant.findFirstOrThrow({ where: { clientId } })).revokedAt !== null).toBe(true);
}
test.beforeAll(async () => { await assertAiOrchestratorEphemeralDatabaseIdentity(db); expect(f.synthetic).toBe(true); });
test.afterAll(async () => db.$disconnect());

test('native selected client fields, indirect denials, open-session revocation and responsive UI', async ({ browser }) => {
  const row = f.rows[0], ac = await browser.newContext(), rc = await browser.newContext();
  const admin = await ac.newPage(), reader = await rc.newPage();
  await login(admin, f.adminEmail, true); await login(reader, row.readerEmail);
  await reader.goto('/clients/' + row.clientId); await expect(reader.getByText(row.label, { exact: true }).first()).toBeVisible();
  await prepare(admin, row);
  await admin.getByLabel('Stato', { exact: true }).uncheck();
  await expect(admin.getByRole('region', { name: 'Riepilogo e anteprima', exact: true })).toHaveCount(0);
  await prepare(admin, row);
  await admin.screenshot({ path: path.join(evidence, 'selective-client-preview-desktop.png'), fullPage: true });
  await admin.setViewportSize({ width: 390, height: 844 });
  expect(await admin.evaluate(() => window.document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await admin.screenshot({ path: path.join(evidence, 'selective-client-preview-mobile.png'), fullPage: true });
  await admin.getByRole('button', { name: 'Conferma accesso selettivo', exact: true }).click();
  await expect.poll(() => db.selectiveClientGrant.count({ where: { clientId: row.clientId } })).toBe(1);
  const urls = ['/clients', '/clients/' + row.clientId, '/companies/' + row.companyId,
    '/projects', '/projects/' + row.projectId, '/leads', '/leads/' + row.leadId, '/dashboard',
    '/notifications', '/assignments', '/documents', '/commercial-offers', '/contracts',
    '/practice-readiness', '/technical-office/practices', '/communications', '/search?q=' + encodeURIComponent(row.label)];
  for (const url of urls) {
    const response = await rc.request.get(url); expect(response.status(), url).toBeLessThan(500);
    const html = await response.text();
    if (!url.startsWith('/search?')) expect(html, url).not.toContain(row.label);
    else expect(html).not.toContain('href="/clients/' + row.clientId + '"');
    expect(html, url).not.toContain(row.privateNote); expect(html, url).not.toContain(row.companyName);
    expect(html, url).not.toContain(row.projectTitle);
  }
  expect(await (await rc.request.get('/clients/' + row.otherClientId)).text()).toContain(row.otherLabel);
  expect((await rc.request.get('/clients/' + row.clientId + '/sharing')).status()).toBe(404);
  await reader.goto('/shared-clients/' + row.clientId); await expect(reader.getByText(row.label, { exact: true })).toBeVisible();
  expect(await reader.locator('dt').count()).toBe(2);
  expect(await reader.content()).not.toContain(row.privateNote); expect(await reader.content()).not.toContain(row.companyName);
  await reader.screenshot({ path: path.join(evidence, 'selective-client-recipient-desktop.png'), fullPage: true });
  await reader.setViewportSize({ width: 390, height: 844 });
  expect(await reader.evaluate(() => window.document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await reader.screenshot({ path: path.join(evidence, 'selective-client-recipient-mobile.png'), fullPage: true });
  await revokeAfterReload(admin, row.clientId);
  await reader.reload(); await expect(reader.getByText('Selezione non disponibile', { exact: true })).toBeVisible();
  expect(await reader.content()).not.toContain(row.label);
  expect(await (await rc.request.get('/clients/' + row.clientId)).text()).not.toContain(row.label);
  await ac.close(); await rc.close();
});
test('lost native response reconciles the recorded command without automatic resubmission', async ({ browser }) => {
  const row = f.rows[1], context = await browser.newContext(), page = await context.newPage();
  await login(page, f.adminEmail, true); await prepare(page, row);
  let forwarded = 0, done!: () => void, failed!: (error: unknown) => void;
  const lost = new Promise<void>((resolve, reject) => { done = resolve; failed = reject; });
  await page.route('**/clients/**', async route => {
    if (route.request().method() !== 'POST' || !route.request().headers()['next-action']) return route.continue();
    forwarded++;
    try { const response = await route.fetch({ maxRedirects: 0 }); expect(response.status()).toBeLessThan(500); await route.abort('failed'); done(); }
    catch (error) { failed(error); }
  });
  await page.getByRole('button', { name: 'Conferma accesso selettivo', exact: true }).click(); await lost;
  expect(new URL(page.url()).searchParams.get('commandId')).toBeTruthy();
  await page.unroute('**/clients/**'); await page.reload();
  await expect(page.getByText('Operazione registrata: selezione, revisione 1. Lo stato corrente è riportato sotto.', { exact: true })).toBeVisible();
  expect(forwarded).toBe(1); expect(await db.selectiveClientCommand.count({ where: { clientId: row.clientId } })).toBe(1);
  expect(await db.selectiveClientRevision.count({ where: { grant: { clientId: row.clientId } } })).toBe(1);
  await context.close();
});
test('revoked session with an open native confirmation cannot create a client grant', async ({ browser }) => {
  const row = f.rows[2], context = await browser.newContext(), page = await context.newPage();
  await login(page, f.adminEmail, true); await prepare(page, row);
  await db.internalSession.updateMany({ where: { userId: f.adminId, revokedAt: null }, data: { revokedAt: new Date() } });
  await page.getByRole('button', { name: 'Conferma accesso selettivo', exact: true }).click();
  await expect(page).toHaveURL(/\/login/);
  expect(await db.selectiveClientGrant.count({ where: { clientId: row.clientId } })).toBe(0);
  await context.close();
});

async function prepareDocument(page: Page, row: typeof f.rows[number], document: typeof row.documents[number], download: boolean) {
  await page.goto('/clients/' + row.clientId + '/sharing');
  await page.locator('[data-testid="client-sharing"][data-interactive-ready="true"]').waitFor();
  await page.getByLabel('Persona esistente').selectOption(row.readerId);
  const choice = page.getByLabel(document.title + ' · versione 1', { exact: false });
  await choice.check();
  const card = choice.locator('xpath=../..');
  if (download) await card.getByLabel('Consenti anche il download di questa versione', { exact: true }).check();
  await page.getByRole('button', { name: 'Anteprima come destinatario', exact: true }).click();
  const preview = page.getByRole('region', { name: 'Riepilogo e anteprima', exact: true });
  await expect(preview).toBeVisible(); await expect(preview).toContainText(document.title);
  await expect(preview).not.toContainText(row.label); await expect(preview).not.toContainText(row.privateNote);
  await expect(preview.locator('dt')).toHaveCount(0);
  await page.getByLabel('Confermo personalmente i campi del cliente, delle aziende e dei referenti, le versioni dei documenti, il destinatario e l’effetto sui permessi.').check();
}

test('exact document-only native selection, inline bytes, direct URL denial and revocation on an open session', async ({ browser }) => {
  const row = f.rows[3], document = row.documents[0], ac = await browser.newContext(), rc = await browser.newContext();
  const admin = await ac.newPage(), reader = await rc.newPage();
  await login(admin, f.adminEmail, true); await login(reader, row.readerEmail);
  await prepareDocument(admin, row, document, false);
  await admin.screenshot({ path: path.join(evidence, 'client-document-preview-desktop.png'), fullPage: true });
  await admin.setViewportSize({ width: 390, height: 844 });
  expect(await admin.evaluate(() => window.document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await admin.screenshot({ path: path.join(evidence, 'client-document-preview-mobile.png'), fullPage: true });
  await admin.getByRole('button', { name: 'Conferma accesso selettivo', exact: true }).click();
  await expect.poll(() => db.selectiveClientGrant.count({ where: { clientId: row.clientId } })).toBe(1);
  await reader.goto('/shared-clients/' + row.clientId);
  await expect(reader.getByRole('heading', { name: 'Documenti condivisi', exact: true })).toBeVisible();
  await expect(reader.locator('dt')).toHaveCount(0);
  await expect(reader.getByRole('link', { name: 'Scarica versione' })).toHaveCount(0);
  const html = await reader.content();
  for (const text of [row.label, row.privateNote, row.companyName, row.documents[1].title, row.documents[2].title]) expect(html).not.toContain(text);
  const url = `/shared-clients/${row.clientId}/documents/${document.versionId}`;
  const response = await rc.request.get(url); expect(response.status()).toBe(200);
  expect(await response.text()).toBe(document.content); expect(response.headers()['cache-control']).toBe('private, no-store, max-age=0');
  expect(response.headers()['content-disposition']).toMatch(/^inline;/);
  expect((await rc.request.get(url + '?download=1')).status()).toBe(404);
  expect((await rc.request.get(`/shared-clients/${row.clientId}/documents/${row.documents[1].versionId}`)).status()).toBe(404);
  expect((await rc.request.get(`/documents/${document.id}/download`)).status()).toBe(403);
  await reader.screenshot({ path: path.join(evidence, 'client-document-recipient-desktop.png'), fullPage: true });
  await reader.setViewportSize({ width: 390, height: 844 });
  expect(await reader.evaluate(() => window.document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await reader.screenshot({ path: path.join(evidence, 'client-document-recipient-mobile.png'), fullPage: true });
  await revokeAfterReload(admin, row.clientId);
  expect((await rc.request.get(url)).status()).toBe(404);
  await reader.reload(); await expect(reader.getByText('Selezione non disponibile', { exact: true })).toBeVisible();
  await ac.close(); await rc.close();
});

test('contract version remains Admin-only despite a selective grant and after a recipient role change', async ({ browser }) => {
  const row = f.rows[4], document = row.documents[2], ac = await browser.newContext(), rc = await browser.newContext();
  const admin = await ac.newPage(), reader = await rc.newPage();
  await login(admin, f.adminEmail, true); await login(reader, row.readerEmail);
  await prepareDocument(admin, row, document, true);
  await admin.getByRole('button', { name: 'Conferma accesso selettivo', exact: true }).click();
  await expect.poll(() => db.selectiveClientGrant.count({ where: { clientId: row.clientId } })).toBe(1);
  const url = `/shared-clients/${row.clientId}/documents/${document.versionId}?download=1`;
  expect((await rc.request.get(url)).status()).toBe(404);
  const downloaded = await ac.request.get(`/documents/${document.id}/download?versionId=${document.versionId}`);
  expect(downloaded.status()).toBe(200); expect(await downloaded.text()).toBe(document.content);
  await db.user.update({ where: { id: row.readerId }, data: { role: 'direzione' } });
  expect((await rc.request.get(url)).status()).toBe(404);
  await reader.goto('/shared-clients/' + row.clientId); await expect(reader.getByText('Selezione non disponibile', { exact: true })).toBeVisible();
  await ac.close(); await rc.close();
});

test('native preview cannot approve a changed document and a future version never inherits access', async ({ browser }) => {
  const row = f.rows[5], document = row.documents[0], ac = await browser.newContext(), rc = await browser.newContext();
  const admin = await ac.newPage(), reader = await rc.newPage();
  await login(admin, f.adminEmail, true); await login(reader, row.readerEmail);
  await prepareDocument(admin, row, document, false);
  const before = await db.document.findUniqueOrThrow({ where: { id: document.id } });
  await db.document.update({ where: { id: document.id }, data: { containsSensitiveData: true } });
  await db.document.update({ where: { id: document.id }, data: { containsSensitiveData: false, updatedAt: before.updatedAt } });
  const post = admin.waitForResponse(r => r.request().method() === 'POST' && new URL(r.url()).pathname.endsWith('/sharing'));
  await admin.getByRole('button', { name: 'Conferma accesso selettivo', exact: true }).click(); await post;
  expect(await db.selectiveClientGrant.count({ where: { clientId: row.clientId } })).toBe(0);
  await prepareDocument(admin, row, document, false);
  await admin.getByRole('button', { name: 'Conferma accesso selettivo', exact: true }).click();
  await expect.poll(() => db.selectiveClientGrant.count({ where: { clientId: row.clientId } })).toBe(1);
  const current = await db.documentVersion.findUniqueOrThrow({ where: { id: document.versionId } });
  const newer = await db.documentVersion.create({ data: { documentId: document.id, version: 2, storagePath: current.storagePath, checksum: current.checksum } });
  for (const version of [document.versionId, newer.id]) expect((await rc.request.get(`/shared-clients/${row.clientId}/documents/${version}`)).status()).toBe(404);
  await ac.close(); await rc.close();
});

for (const [name, width, height, format, index] of [['desktop', 1280, 900, 'pdf', 6], ['mobile', 390, 844, 'png', 7]] as const) {
  test.describe(`Actual selected ${format} ${name}`, () => {
    test('native file link renders selected bytes and an open-session revocation prevents reopening', async ({ browser }) => {
      const row = f.rows[index], document = row.documents[0];
      const ac = await browser.newContext({ viewport: { width, height } }), rc = await browser.newContext({ viewport: { width, height } });
      const admin = await ac.newPage(), reader = await rc.newPage();
      await admin.setContent('<!doctype html><html lang="it"><body style="font-family:sans-serif;color:#123466"><h1>Documento selezionato</h1><p>Anteprima PDF della sola versione autorizzata.</p><p>Collaudo sintetico: nessun dato reale.</p></body></html>');
      const bytes = format === 'pdf'
        ? await admin.pdf({ width: '600px', height: '360px', printBackground: true, margin: { top: '24px', right: '24px', bottom: '24px', left: '24px' } })
        : Buffer.from((await admin.evaluate(() => {
          const canvas = window.document.createElement('canvas'); canvas.width = 600; canvas.height = 240;
          const drawing = canvas.getContext('2d')!; drawing.fillStyle = '#fff'; drawing.fillRect(0, 0, 600, 240);
          drawing.fillStyle = '#123466'; drawing.font = '26px sans-serif'; drawing.fillText('Versione documentale selezionata', 25, 70);
          drawing.font = '18px sans-serif'; drawing.fillText('Solo il contenuto autorizzato · prova sintetica', 25, 120);
          return canvas.toDataURL('image/png');
        })).split(',')[1], 'base64');
      const fileName = `selected-preview-${name}.${format}`, mimeType = format === 'pdf' ? 'application/pdf' : 'image/png';
      const saved = await savePrivateDocumentFile({ file: new File([new Uint8Array(bytes)], fileName, { type: mimeType }), fileName, clientId: row.clientId });
      await db.document.update({ where: { id: document.id }, data: { ...saved, fileName, mimeType } });
      await db.documentVersion.update({ where: { id: document.versionId }, data: { storagePath: saved.storagePath, checksum: saved.checksum } });
      await login(admin, f.adminEmail, true); await login(reader, row.readerEmail);
      await prepareDocument(admin, row, document, false);
      await admin.getByRole('button', { name: 'Conferma accesso selettivo', exact: true }).click();
      await expect.poll(() => db.selectiveClientGrant.count({ where: { clientId: row.clientId } })).toBe(1);
      await reader.goto('/shared-clients/' + row.clientId);
      expect(await db.auditLog.count({ where: { actorId: row.readerId, entityId: document.id, event: 'selective_client_document_view' } })).toBe(0);
      const url = `/shared-clients/${row.clientId}/documents/${document.versionId}`;
      const link = reader.getByRole('link', { name: 'Consulta versione', exact: true });
      await expect(link).toHaveAttribute('href', url); await expect(link).toHaveAttribute('target', '_blank');
      const popup = rc.waitForEvent('page'); await link.click(); const viewer = await popup;
      try {
        if (format === 'png') {
          await expect(viewer.locator('img')).toBeVisible();
          await expect.poll(() => viewer.locator('img').evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth === 600 && img.naturalHeight === 240)).toBe(true);
          expect(await viewer.evaluate(() => window.document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        } else {
          await expect.poll(async () => {
            for (const frame of viewer.frames()) {
              if (await frame.evaluate(() => {
                const pdf = window.document.querySelector('pdf-viewer') as (HTMLElement & { loadState_?: string; documentDimensions?: { pageDimensions?: Array<{ width: number; height: number }> } }) | null;
                const pages = pdf?.documentDimensions?.pageDimensions;
                return pdf?.loadState_ === 'success' && !!pdf.shadowRoot && !pdf.shadowRoot.querySelector('viewer-error-dialog')
                  && pages?.length === 1 && pages[0].width >= 600 && pages[0].height >= 360;
              }).catch(() => false)) return true;
            }
            return false;
          }, { timeout: 60_000, message: 'Selected PDF must render one actual page' }).toBe(true);
        }
        expect(viewer.viewportSize()).toEqual({ width, height });
        await viewer.screenshot({ path: path.join(evidence, `selected-file-render-${name}.png`), fullPage: true });
        const response = await rc.request.get(url); expect(response.status()).toBe(200); expect(await response.body()).toEqual(bytes);
        expect(response.headers()['content-security-policy']).toContain('sandbox');
        expect(response.headers()['cache-control']).toContain('no-store');
        expect((await rc.request.get(url + '?download=1')).status()).toBe(404);
        expect((await rc.request.get(`/documents/${document.id}/view`)).status()).toBe(403);
        await revokeAfterReload(admin, row.clientId, name === 'mobile');
        const denied = await viewer.reload(); expect(denied?.status()).toBe(404);
        await expect(viewer.getByText('Documento non disponibile', { exact: true })).toBeVisible();
        writeFileSync(path.join(evidence, `selected-file-proof-${name}.json`), JSON.stringify({ synthetic: true, format, viewport: { width, height }, selectedBytesRendered: true, exactBytes: true, downloadDenied: true, ordinaryViewDenied: true, revocationDeniedOnOpenSession: true, concreteActionOriginVerified: true, hydrationGateVerified: name === 'mobile' }));
      } catch (error) {
        await viewer.screenshot({ path: path.join(evidence, `selected-file-failure-${name}.png`), fullPage: true }).catch(() => undefined);
        writeFileSync(path.join(evidence, `selected-file-failure-${name}.json`), JSON.stringify({ synthetic: true, frames: viewer.frames().map(frame => frame.url()) }));
        throw error;
      } finally { await ac.close(); await rc.close(); }
    });
  });
}


async function prepareCompany(page: Page, row: typeof f.rows[number], withDocument = false) {
  await page.goto('/clients/' + row.clientId + '/sharing');
  await page.locator('[data-testid="client-sharing"][data-interactive-ready="true"]').waitFor();
  await page.getByLabel('Persona esistente').selectOption(row.readerId);
  const company = page.getByRole('group', { name: row.companyName, exact: true });
  await company.getByLabel('Partita IVA', { exact: true }).check();
  await expect(company.getByLabel('Denominazione azienda', { exact: true })).not.toBeChecked();
  if (withDocument) await page.getByLabel(row.documents[0].title + ' · versione 1', { exact: false }).check();
  await page.getByRole('button', { name: 'Anteprima come destinatario', exact: true }).click();
  const preview = page.getByRole('region', { name: 'Riepilogo e anteprima', exact: true });
  await expect(preview).toBeVisible(); await expect(preview).toContainText('SYNTHETIC_VAT');
  await expect(preview).not.toContainText(row.companyName); await expect(preview).not.toContainText(row.label);
  await expect(preview).not.toContainText(row.privateNote); await expect(preview.locator('dt')).toHaveCount(1);
  await preview.getByRole('checkbox').check();
}
test('native company-only selection hides unchecked name, preserves direct denials and revokes an open session', async ({ browser }) => {
  const row = f.rows[8], ac = await browser.newContext(), rc = await browser.newContext();
  const admin = await ac.newPage(), reader = await rc.newPage();
  await login(admin, f.adminEmail, true); await login(reader, row.readerEmail);
  await prepareCompany(admin, row);
  await admin.screenshot({ path: path.join(evidence, 'selective-company-preview-desktop.png'), fullPage: true });
  await admin.setViewportSize({ width: 390, height: 844 });
  expect(await admin.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await admin.screenshot({ path: path.join(evidence, 'selective-company-preview-mobile.png'), fullPage: true });
  await admin.getByRole('button', { name: 'Conferma accesso selettivo', exact: true }).click();
  await expect.poll(() => db.selectiveClientGrant.count({ where: { clientId: row.clientId } })).toBe(1);
  await reader.goto('/shared-clients/' + row.clientId);
  await expect(reader.getByText('SYNTHETIC_VAT', { exact: true })).toBeVisible();
  expect(await reader.locator('dt').count()).toBe(1); expect(await reader.content()).not.toContain(row.companyName);
  expect(await (await rc.request.get('/companies/' + row.companyId)).text()).not.toContain(row.companyName);
  await reader.screenshot({ path: path.join(evidence, 'selective-company-recipient-desktop.png'), fullPage: true });
  await reader.setViewportSize({ width: 390, height: 844 });
  expect(await reader.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await reader.screenshot({ path: path.join(evidence, 'selective-company-recipient-mobile.png'), fullPage: true });
  await admin.reload(); await admin.getByLabel('Confermo la revoca. Le copie già acquisite non possono essere recuperate.').check();
  await admin.getByRole('button', { name: 'Revoca accesso', exact: true }).click();
  await expect.poll(async () => (await db.selectiveClientGrant.findFirstOrThrow({ where: { clientId: row.clientId } })).revokedAt !== null).toBe(true);
  await reader.reload(); await expect(reader.getByText('Selezione non disponibile', { exact: true })).toBeVisible();
  expect(await reader.content()).not.toContain('SYNTHETIC_VAT'); await ac.close(); await rc.close();
});
test('native company preview becomes invalid after a value changes and is restored', async ({ browser }) => {
  const row = f.rows[9], c = await browser.newContext(), page = await c.newPage();
  await login(page, f.adminEmail, true); await prepareCompany(page, row);
  const before = await db.company.findUniqueOrThrow({ where: { id: row.companyId } });
  await db.company.update({ where: { id: row.companyId }, data: { vatNumber: 'SYNTHETIC_CHANGED' } });
  await db.company.update({ where: { id: row.companyId }, data: { vatNumber: before.vatNumber, updatedAt: before.updatedAt } });
  await page.getByRole('button', { name: 'Conferma accesso selettivo', exact: true }).click();
  await expect(page.getByText('Dati, destinatario o permessi cambiati. Ricarica la scheda e prepara una nuova anteprima.', { exact: true })).toBeVisible();
  expect(await db.selectiveClientGrant.count({ where: { clientId: row.clientId } })).toBe(0);
  expect(await db.selectiveClientCommand.count({ where: { clientId: row.clientId } })).toBe(0); await c.close();
});
test('native V4 combines explicit company fields and a document without exposing sibling information', async ({ browser }) => {
  const row = f.rows[10], ac = await browser.newContext(), rc = await browser.newContext();
  const admin = await ac.newPage(), reader = await rc.newPage();
  await login(admin, f.adminEmail, true); await prepareCompany(admin, row, true);
  await admin.getByRole('button', { name: 'Conferma accesso selettivo', exact: true }).click();
  await expect.poll(() => db.selectiveClientGrant.count({ where: { clientId: row.clientId } })).toBe(1);
  await login(reader, row.readerEmail); await reader.goto('/shared-clients/' + row.clientId);
  await expect(reader.getByText('SYNTHETIC_VAT', { exact: true })).toBeVisible();
  await expect(reader.getByRole('link', { name: 'Consulta versione', exact: true })).toHaveCount(1);
  await expect(reader.getByRole('link', { name: 'Scarica versione', exact: true })).toHaveCount(0);
  expect(await reader.content()).not.toContain(row.companyName); expect(await reader.content()).not.toContain(row.documents[1].title);
  expect(await reader.content()).not.toContain(row.documents[2].title);
  const response = await rc.request.get('/shared-clients/' + row.clientId + '/documents/' + row.documents[0].versionId);
  expect(response.status()).toBe(200); expect(await response.text()).toBe(row.documents[0].content);
  await ac.close(); await rc.close();
});

async function preparePerson(page: Page, row: typeof f.rows[number], combined = false) {
  await page.goto('/clients/' + row.clientId + '/sharing');
  await page.locator('[data-testid="client-sharing"][data-interactive-ready="true"]').waitFor();
  await page.getByLabel('Persona esistente').selectOption(row.readerId);
  const group = page.getByRole('group', { name: row.person!.name + ' · ' + row.companyName, exact: true });
  await group.getByLabel('Email', { exact: true }).check();
  await expect(group.getByLabel('Nome', { exact: true })).not.toBeChecked();
  await expect(group.getByLabel('Cognome', { exact: true })).not.toBeChecked();
  if (combined) {
    await page.getByRole('group', { name: row.companyName, exact: true }).getByLabel('Partita IVA', { exact: true }).check();
    await page.getByLabel(row.documents[0].title + ' · versione 1', { exact: false }).check();
  }
  await page.getByRole('button', { name: 'Anteprima come destinatario', exact: true }).click();
  const preview = page.getByRole('region', { name: 'Riepilogo e anteprima', exact: true });
  await expect(preview).toBeVisible(); await expect(preview).toContainText(row.person!.email);
  await expect(preview).not.toContainText(row.person!.name); await expect(preview).not.toContainText(row.companyName);
  await expect(preview).not.toContainText('PERSON_NOTE_MUST_NOT_LEAK');
  await preview.getByRole('checkbox').check();
}
test('native person-only selection shows chosen contact without implicit names; desktop/mobile and open-session revocation', async ({ browser }) => {
  const row = f.rows[11], ac = await browser.newContext(), rc = await browser.newContext();
  const admin = await ac.newPage(), reader = await rc.newPage();
  await login(admin, f.adminEmail, true); await login(reader, row.readerEmail); await preparePerson(admin, row);
  for (const [name, width, height] of [['desktop', 1280, 900], ['mobile', 390, 844]] as const) {
    await admin.setViewportSize({ width, height });
    expect(await admin.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await admin.screenshot({ path: path.join(evidence, `selective-person-preview-${name}.png`), fullPage: true });
  }
  await admin.getByRole('button', { name: 'Conferma accesso selettivo', exact: true }).click();
  await expect.poll(() => db.selectiveClientGrant.count({ where: { clientId: row.clientId } })).toBe(1);
  await reader.goto('/shared-clients/' + row.clientId);
  await expect(reader.getByText(row.person!.email, { exact: true })).toBeVisible(); await expect(reader.locator('dt')).toHaveCount(1);
  for (const privateValue of [row.person!.name, row.companyName, row.privateNote, 'PERSON_NOTE_MUST_NOT_LEAK']) expect(await reader.content()).not.toContain(privateValue);
  expect(await (await rc.request.get('/companies/' + row.companyId)).text()).not.toContain(row.person!.email);
  for (const [name, width, height] of [['desktop', 1280, 900], ['mobile', 390, 844]] as const) {
    await reader.setViewportSize({ width, height });
    expect(await reader.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await reader.screenshot({ path: path.join(evidence, `selective-person-recipient-${name}.png`), fullPage: true });
  }
  await admin.reload(); await admin.getByLabel('Confermo la revoca. Le copie già acquisite non possono essere recuperate.').check();
  await admin.getByRole('button', { name: 'Revoca accesso', exact: true }).click();
  await expect.poll(async () => (await db.selectiveClientGrant.findFirstOrThrow({ where: { clientId: row.clientId } })).revokedAt !== null).toBe(true);
  await reader.reload(); await expect(reader.getByText('Selezione non disponibile', { exact: true })).toBeVisible();
  expect(await reader.content()).not.toContain(row.person!.email); await ac.close(); await rc.close();
});
test('native person preview is invalid after the person value is changed and restored', async ({ browser }) => {
  const row = f.rows[12], context = await browser.newContext(), page = await context.newPage();
  await login(page, f.adminEmail, true); await preparePerson(page, row);
  await db.person.update({ where: { id: row.person!.id }, data: { email: 'temporary@example.invalid' } });
  await db.person.update({ where: { id: row.person!.id }, data: { email: row.person!.email } });
  await page.getByRole('button', { name: 'Conferma accesso selettivo', exact: true }).click();
  await expect(page.getByText('Dati, destinatario o permessi cambiati. Ricarica la scheda e prepara una nuova anteprima.', { exact: true })).toBeVisible();
  expect(await db.selectiveClientGrant.count({ where: { clientId: row.clientId } })).toBe(0);
  expect(await db.selectiveClientCommand.count({ where: { clientId: row.clientId } })).toBe(0); await context.close();
});
test('native V4 can combine an explicit person field, company field and exact document version', async ({ browser }) => {
  const row = f.rows[13], ac = await browser.newContext(), rc = await browser.newContext();
  const admin = await ac.newPage(), reader = await rc.newPage();
  await login(admin, f.adminEmail, true); await preparePerson(admin, row, true);
  await admin.getByRole('button', { name: 'Conferma accesso selettivo', exact: true }).click();
  await expect.poll(() => db.selectiveClientGrant.count({ where: { clientId: row.clientId } })).toBe(1);
  await login(reader, row.readerEmail); await reader.goto('/shared-clients/' + row.clientId);
  await expect(reader.getByText(row.person!.email, { exact: true })).toBeVisible();
  await expect(reader.getByText('SYNTHETIC_VAT', { exact: true })).toBeVisible();
  await expect(reader.getByRole('link', { name: 'Consulta versione', exact: true })).toHaveCount(1);
  await expect(reader.getByRole('link', { name: 'Scarica versione', exact: true })).toHaveCount(0);
  expect(await reader.content()).not.toContain(row.person!.name); expect(await reader.content()).not.toContain(row.companyName);
  expect(await reader.content()).not.toContain(row.documents[1].title); expect(await reader.content()).not.toContain(row.documents[2].title);
  await admin.reload(); await admin.getByLabel('Persona esistente').selectOption(row.readerId);
  const personGroup = admin.getByRole('group', { name: row.person!.name + ' · ' + row.companyName, exact: true });
  await expect(personGroup.getByLabel('Email', { exact: true })).toBeChecked();
  await expect(personGroup.getByLabel('Nome', { exact: true })).not.toBeChecked();
  await expect(admin.getByRole('group', { name: row.companyName, exact: true }).getByLabel('Partita IVA', { exact: true })).toBeChecked();
  const documentChoice = admin.getByLabel(row.documents[0].title + ' · versione 1', { exact: false });
  await expect(documentChoice).toBeChecked();
  const documentCard = documentChoice.locator('..').locator('..');
  await documentCard.getByLabel('Consenti anche il download di questa versione', { exact: true }).check();
  await admin.getByRole('button', { name: 'Anteprima come destinatario', exact: true }).click();
  const renewedPreview = admin.getByRole('region', { name: 'Riepilogo e anteprima', exact: true });
  await expect(renewedPreview).toBeVisible(); await renewedPreview.getByRole('checkbox').check();
  await admin.getByRole('button', { name: 'Conferma accesso selettivo', exact: true }).click();
  await expect.poll(async () => (await db.selectiveClientGrant.findFirstOrThrow({ where: { clientId: row.clientId } })).revision).toBe(2);
  await reader.reload(); await expect(reader.getByRole('link', { name: 'Scarica versione', exact: true })).toHaveCount(1);
  const download = await rc.request.get(`/shared-clients/${row.clientId}/documents/${row.documents[0].versionId}?download=1`);
  expect(download.status()).toBe(200); expect(await download.text()).toBe(row.documents[0].content);
  expect((await rc.request.get(`/shared-clients/${row.clientId}/documents/${row.documents[1].versionId}?download=1`)).status()).toBe(404);
  await revokeAfterReload(admin, row.clientId);
  expect((await rc.request.get(`/shared-clients/${row.clientId}/documents/${row.documents[0].versionId}?download=1`)).status()).toBe(404);
  await ac.close(); await rc.close();
});
