import { test, expect, type Page } from '@playwright/test';
import { readFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { PrismaClient } from '@prisma/client';
import { assertAiOrchestratorEphemeralDatabaseIdentity } from '../db/ai-orchestrator-db-test-guard';
const db = new PrismaClient();
const fixturePath = path.join(process.env.CONTRACTS_BROWSER_FIXTURE_DIR!, 'fixture.json');
const evidence = process.env.CONTRACTS_BROWSER_EVIDENCE!;
let fixture: { first: string; second: string; titleA: string; titleB: string; ownerA: { email: string }; ownerB: { email: string };
  admin: { email: string }; technical: { email: string }; accounting: { email: string }; backoffice: { email: string } };
test.beforeAll(async () => { await assertAiOrchestratorEphemeralDatabaseIdentity(db); fixture = JSON.parse(await readFile(fixturePath,'utf8')); await mkdir(evidence,{ recursive: true }); });
test.afterAll(async () => { await db.$disconnect(); });
async function login(page: Page, email: string) {
  const origin = new URL(process.env.APP_ORIGIN!).origin;
  await page.context().route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  await page.goto('/login'); await page.locator('[data-interactive-ready="true"]').waitFor({ state: 'attached' });
  await page.getByLabel('Email', { exact: true }).fill(email);
  await page.getByLabel('Password', { exact: true }).fill(process.env.CONTRACTS_BROWSER_PASSWORD!);
  await page.getByRole('button', { name: 'Login interno', exact: true }).click();
  await expect(page).toHaveURL(/\/dashboard$/);
}
async function confirm(page: Page) {
  await page.locator('input[name="confirmed"]').check();
  await page.getByRole('button', { name:'Conferma contenuto', exact:true }).click();
  await expect(page.getByRole('heading', { name:'Invia al firmatario', exact:true })).toBeVisible();
}
async function invite(page: Page) {
  await page.getByLabel('Email del destinatario', { exact:true }).fill('signer@customer.invalid.test');
  await page.getByLabel('Nome del firmatario', { exact:true }).fill('Firmatario Sintetico');
  await page.locator('input[name="previewConfirmed"]').check(); await page.locator('input[name="recipientConfirmed"]').check();
  await page.getByRole('button', { name:'Invia per email', exact:true }).click();
  await expect(page.getByText('Email di prova registrata nella casella isolata. Nessun invio reale.', { exact:true })).toBeVisible();
  const link = await page.getByLabel('Link personale per la firma', { exact:true }).inputValue();
  // Exercise the UI without replacing the operator's system clipboard.
  await page.evaluate(() => { Object.defineProperty(navigator, 'clipboard', { configurable: true,
    value: { writeText: async (value: string) => { (window as unknown as { copiedContractLink: string }).copiedContractLink = value; } } }); });
  await page.getByRole('button', { name:'Copia link per la firma', exact:true }).click();
  await expect(page.getByText('Link copiato.', { exact:true })).toBeVisible();
  expect(await page.evaluate(value => (window as unknown as { copiedContractLink: string }).copiedContractLink === value, link)).toBe(true);
  return link;
}
async function identityCode() {
  const row=await db.contractSigningMail.findFirstOrThrow({where:{purpose:'IDENTITY_CODE'},orderBy:{createdAt:'desc'}});
  const mail=JSON.parse(await readFile(path.join(process.env.CONTRACT_SIGNING_TEST_OUTBOX!,row.id+'.json'),'utf8'));
  return mail.text.match(/\b[0-9]{8}\b/)[0] as string;
}
test('Commerciale modifica bozza, invia email di prova; il destinatario verifica e firma la propria versione', async ({ browser }) => {
  const context=await browser.newContext(), signerContext=await browser.newContext();
  try {
    const page=await context.newPage(); await login(page,fixture.ownerA.email);
    await page.goto('/document-library'); await expect(page.getByRole('link',{name:fixture.titleA,exact:true})).toBeVisible();
    await expect(page.getByRole('link',{name:fixture.titleB,exact:true})).toHaveCount(0);
    await page.getByRole('link',{name:fixture.titleA,exact:true}).click();
    await expect(page.getByRole('heading',{name:'Modifica e salva in bozza',exact:true})).toBeVisible();
    await page.screenshot({path:path.join(evidence,'commerciale-bozza.png'),fullPage:true});
    await expect(page.getByRole('link',{name:'Apri anteprima PDF',exact:true})).toHaveCount(0);
    expect((await page.request.get('/document-library/'+fixture.first+'/pdf')).status()).toBe(404);
    await page.getByLabel('Testo della nuova revisione',{exact:true}).fill((await page.getByLabel('Testo della nuova revisione',{exact:true}).inputValue())+'\nClausola dimostrativa del collaudo.');
    await page.getByLabel('Motivo della modifica',{exact:true}).fill('Correzione sintetica prima dell’invio');
    await page.getByRole('button',{name:'Salva nuova bozza',exact:true}).click();
    await expect(page).not.toHaveURL(new RegExp(fixture.first+'$'));
    await expect(page.getByRole('link',{name:'Revisione 2',exact:true})).toBeVisible();
    const currentId=new URL(page.url()).pathname.split('/').at(-1)!;
    await confirm(page);
    await page.screenshot({path:path.join(evidence,'commerciale-anteprima.png'),fullPage:true});
    const link=await invite(page), signer=await signerContext.newPage();
    await signerContext.route('**/*',route=>new URL(route.request().url()).origin===new URL(process.env.APP_ORIGIN!).origin?route.continue():route.abort());
    await signer.goto(link); await expect(signer).toHaveURL(/\/contract-signing$/);
    const deniedPdf = await signer.request.get('/document-library/'+currentId+'/pdf', { maxRedirects: 0 });
    expect([307, 404]).toContain(deniedPdf.status());
    expect(deniedPdf.headers()['content-type'] ?? '').not.toContain('application/pdf');
    await expect(signer.locator('#content')).not.toBeVisible();
    await signer.getByLabel('Email destinataria').fill('signer@customer.invalid.test');
    await signer.getByRole('button',{name:'Ricevi codice personale'}).click(); await expect(signer.locator('#verify')).toBeVisible();
    await signer.getByLabel('Codice ricevuto per email').fill(await identityCode());
    await signer.getByRole('button',{name:'Verifica e leggi'}).click(); await expect(signer.locator('#document')).toBeVisible();
    await expect(signer.locator('#content')).toContainText('Clausola dimostrativa');
    await expect(signer.locator('a[download],iframe,embed,object')).toHaveCount(0);
    await signer.screenshot({path:path.join(evidence,'firmatario-versione-riservata.png'),fullPage:true});
    await signer.locator('#consent').check(); await signer.getByRole('button',{name:'Conferma firma simulata'}).click();
    await expect(signer.getByRole('status')).toContainText('Firma simulata registrata');
    await page.reload(); await expect(page.getByText('Firma simulata — non qualificata',{exact:true})).toBeVisible();
    await page.screenshot({path:path.join(evidence,'commerciale-firma-simulata.png'),fullPage:true});
    const result=await db.contractSigningEvidence.findUniqueOrThrow({where:{documentId:currentId}});
    expect((await page.request.get('/documents/'+result.artifactDocumentId+'/download')).status()).toBe(403);
    expect((await page.request.get('/documents/'+result.artifactDocumentId+'/view')).status()).toBe(403);
    expect((await page.request.get('/documents/'+result.artifactDocumentId+'/download?versionId='+result.artifactDocumentId+'-v1')).status()).toBe(403);
    const original=await db.operationalDocument.findUniqueOrThrow({where:{id:currentId}});
    await page.getByLabel('Testo della nuova revisione',{exact:true}).fill(original.content+'\nNuova revisione dopo firma simulata.');
    await page.getByLabel('Motivo della modifica',{exact:true}).fill('Revisione dopo la firma di prova');
    await page.getByRole('button',{name:'Salva nuova bozza',exact:true}).click(); await expect(page.getByRole('link',{name:'Revisione 3',exact:true})).toBeVisible();
    await signer.goto(link); await signer.getByLabel('Email destinataria').fill('signer@customer.invalid.test');
    await signer.getByRole('button',{name:'Ricevi codice personale'}).click(); await expect(signer.getByRole('status')).toContainText('Invito non disponibile');
    expect((await db.operationalDocument.findUniqueOrThrow({where:{id:currentId}})).contentHash).toBe(original.contentHash);
  } finally {await context.close();await signerContext.close();}
});
test('secondo Commerciale, Admin e altri ruoli: perimetri e URL diretti',async({browser})=>{
  for(const [role,actor] of Object.entries({ownerB:fixture.ownerB,admin:fixture.admin,technical:fixture.technical,backoffice:fixture.backoffice,accounting:fixture.accounting})) {
    const context=await browser.newContext();
    try {
      const page=await context.newPage();await login(page,actor.email);
      if(role==='admin') {
        await page.goto('/document-library');await expect(page.getByRole('link',{name:fixture.titleA,exact:true})).toBeVisible();await expect(page.getByRole('link',{name:fixture.titleB,exact:true})).toBeVisible();
        const response=await page.request.get('/document-library/'+fixture.first+'/pdf');expect(response.status()).toBe(200);expect(response.headers()['content-type']).toBe('application/pdf');
        await page.screenshot({path:path.join(evidence,'admin-tutti-i-contratti.png'),fullPage:true});
      } else {
        expect((await page.request.get('/document-library/'+fixture.first+'/pdf')).status()).toBe(404);
        if(role==='ownerB') {
          await page.goto('/document-library');await expect(page.getByRole('link',{name:fixture.titleB,exact:true})).toBeVisible();await expect(page.getByRole('link',{name:fixture.titleA,exact:true})).toHaveCount(0);
          expect((await page.request.get('/document-library/'+fixture.first)).status()).toBe(404);
        } else if(role!=='accounting') expect((await page.request.get('/document-library')).status()).toBe(404);
      }
    } finally {await context.close();}
  }
});
test('public endpoint rejects foreign origin, malformed grants and PDF/export variants',async({request})=>{
  const page=await request.get('/contract-signing');expect(page.headers()['referrer-policy']).toBe('no-referrer');expect(page.headers()['cache-control']).toContain('no-store');
  expect(page.headers()['content-security-policy']).toContain("frame-ancestors 'none'");
  expect((await request.post('/contract-signing',{headers:{origin:'https://other.invalid.test'},data:{action:'READ'}})).status()).toBe(404);
  expect((await request.post('/contract-signing',{headers:{origin:process.env.APP_ORIGIN!},data:{action:'SIGN',documentId:fixture.first,contentHash:'a'.repeat(64),name:'Altro',consent:true}})).status()).toBe(404);
  expect((await request.get('/contract-signing?download=1')).status()).toBe(404);
});
