import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

let temporaryDirectory: string;
let storageRoot: string;
let storage: typeof import('../src/lib/storage');

before(async () => {
  temporaryDirectory = await mkdtemp(path.join(os.tmpdir(), 'fai-crm-storage-'));
  storageRoot = path.join(temporaryDirectory, 'documents');
  process.env.STORAGE_PROVIDER = 'local';
  process.env.LOCAL_DOCUMENT_STORAGE_ROOT = storageRoot;
  storage = await import('../src/lib/storage');
});

after(async () => {
  await rm(temporaryDirectory, { recursive: true, force: true });
});

test('sanitizza il nome originale senza conservare separatori di percorso', () => {
  assert.equal(storage.sanitizeFileName('../fattura \\ finale?.pdf'), 'fattura finale_.pdf');
  assert.equal(storage.sanitizeFileName(''), 'documento');
  assert.equal(storage.sanitizeFileName('folder/fattura 2026?.pdf'), 'fattura 2026_.pdf');
  assert.equal(storage.sanitizeFileName('C:\\cartella\\fattura.pdf'), 'C_cartellafattura.pdf');
  assert.equal(storage.sanitizeFileName('cartella/uno\\due.pdf'), 'unodue.pdf');
  assert.equal(storage.sanitizeFileName('nome\0file.pdf'), 'nomefile.pdf');
});

test('accetta soltanto nomi upload con estensioni consentite', () => {
  assert.doesNotThrow(() => storage.assertSafeUploadName('documento.pdf'));
  assert.doesNotThrow(() => storage.assertSafeUploadName('archivio.zip'));
  for (const fileName of ['../documento.pdf', 'cartella/documento.pdf', 'documento.exe', 'documento']) {
    assert.throws(() => storage.assertSafeUploadName(fileName), /non valid|non consentita/);
  }
});

test('contract validation reports are private exact-byte evidence, not ordinary JSON uploads', async () => {
  const bytes = Buffer.from(JSON.stringify({ kind: 'SIMULATED_NOT_QUALIFIED', verified: true }));
  const input = { bytes, clientId: 'contract-evidence-test', storageToken: createHash('sha256').update('report-1').digest('hex') };
  const saved = await storage.savePrivateContractValidationReport(input);
  assert.deepEqual(await storage.readPrivateDocument(saved.storagePath), bytes);
  assert.deepEqual(await storage.savePrivateContractValidationReport(input), saved);
  await assert.rejects(storage.savePrivateContractValidationReport({ ...input, bytes: Buffer.from('{"changed":true}') }));
  assert.throws(() => storage.assertSafeUploadName('report.json'));
  await assert.rejects(storage.savePrivateDocumentFile({ file: new File([bytes], 'report.json', { type: 'application/json' }),
    fileName: 'report.json', clientId: input.clientId }));
});

test('generated validation reports reject traversal, invalid payloads and excessive size before storage', async () => {
  const input = { bytes: Buffer.from('{}'), clientId: 'contract-evidence-test', storageToken: 'a'.repeat(64) };
  for (const clientId of ['../outside', '/absolute', 'folder\\child', '..'])
    await assert.rejects(storage.savePrivateContractValidationReport({ ...input, clientId }));
  await assert.rejects(storage.savePrivateContractValidationReport({ ...input, storageToken: '../invalid' }));
  for (const bytes of [Buffer.from(''), Buffer.from('not JSON'), Buffer.from('[]'), Buffer.from('null'), Buffer.alloc(100_001)])
    await assert.rejects(storage.savePrivateContractValidationReport({ ...input, bytes }));
});

test('conserva i byte ZIP senza estrarli e rifiuta un falso archivio', async () => {
  const contents = Buffer.from('504b0506000000000000000000000000000000000000', 'hex');
  const saved = await storage.savePrivateDocumentFile({ file: new File([contents], 'archivio.zip', { type: 'application/zip' }), clientId: 'cliente-zip', fileName: 'archivio.zip' });
  assert.deepEqual(await storage.readPrivateDocument(saved.storagePath), contents);
  assert.equal(saved.checksum, createHash('sha256').update(contents).digest('hex'));
  await assert.rejects(storage.savePrivateDocumentFile({ file: new File(['not an archive'], 'falso.zip'), clientId: 'cliente-zip', fileName: 'falso.zip' }), /ZIP riconoscibile/);
});

test('risolve chiavi POSIX relative alla root e mantiene la compatibilita con le chiavi legacy', () => {
  assert.equal(path.isAbsolute(storageRoot), true);
  const expected = path.join(storageRoot, 'cliente-1', 'generale', 'documento.pdf');
  assert.equal(storage.localPathFromStoragePath('cliente-1/generale/documento.pdf'), expected);
  assert.equal(storage.localPathFromStoragePath('storage/private/documents/cliente-1/generale/documento.pdf'), expected);
  assert.equal(storage.localPathFromStoragePath('storage\\private\\documents\\cliente-1\\generale\\documento.pdf'), expected);
});

test('rifiuta traversal, percorsi assoluti, NUL, segmenti non validi e ID iniettati', async () => {
  const unsafePaths = [
    '../segreto.pdf',
    'cliente/../segreto.pdf',
    '/etc/passwd',
    'C:/Windows/system.ini',
    'C:\\Windows\\system.ini',
    '\\\\server\\share\\documento.pdf',
    'cliente//documento.pdf',
    'cliente/./documento.pdf',
    'cliente/documento.pdf\0nascosto',
  ];

  for (const unsafePath of unsafePaths) assert.throws(() => storage.localPathFromStoragePath(unsafePath), /Storage path non valido/);

  const file = new File(['contenuto'], 'documento.pdf', { type: 'application/pdf' });
  for (const clientId of ['../cliente', 'cliente/secondario', 'cliente\\secondario', '.', `cliente\0nascosto`]) {
    await assert.rejects(
      storage.savePrivateDocumentFile({ file, clientId, clientServiceId: 'servizio-1', fileName: 'documento.pdf' }),
      /Client ID non valido/,
    );
  }
  for (const clientServiceId of ['../servizio', 'servizio/secondario', 'servizio\\secondario', '..']) {
    await assert.rejects(
      storage.savePrivateDocumentFile({ file, clientId: 'cliente-1', clientServiceId, fileName: 'documento.pdf' }),
      /Client service ID non valido/,
    );
  }
});

test('salva una chiave root-relative e consente il round trip', async () => {
  const contents = Buffer.from('contenuto riservato FAI');
  const file = new File([contents], 'documento.pdf', { type: 'application/pdf' });
  const saved = await storage.savePrivateDocumentFile({
    file,
    clientId: 'cliente-1',
    clientServiceId: 'servizio-1',
    fileName: 'documento.pdf',
  });

  assert.match(saved.storagePath, /^cliente-1\/servizio-1\/[0-9a-f-]+-documento\.pdf$/);
  assert.equal(saved.storagePath.includes('\\'), false);
  assert.equal(saved.sizeBytes, contents.byteLength);
  assert.equal(saved.checksum, createHash('sha256').update(contents).digest('hex'));

  assert.equal(await storage.privateDocumentExists(saved.storagePath), true);
  assert.deepEqual(await storage.readPrivateDocument(saved.storagePath), contents);
});
