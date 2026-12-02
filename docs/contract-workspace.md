# Contratti: versioni, destinatario e prova di firma

Mandato: `FAI-CRM-CONTRATTI-20261201-R01`. Candidato in isolamento, senza autorizzazione a merge, migrazione, rilascio, invio o firma reali. Base: `7372dda416f08baab152cd6eaee1e861cf964517`, schema 78.

## Percorso

Da **Documenti e Contratti** o dalla scheda autorizzata, il Commerciale riusa un modello FAI pubblicato e i dati già presenti: denominazione, indirizzo, P.IVA/CF, contatti e firmatario, con le fonti e gli eventuali campi mancanti. I modelli e gli originali storici restano immutati. Le condizioni economiche continuano a provenire dal percorso esistente e richiedono la conferma prevista.

La sezione elenca i contratti correnti del titolare; l’Admin può vedere tutti i contratti compatibili con le sue autorizzazioni. Il titolare può correggere il testo, indicare il motivo e salvare una nuova revisione. Anche una correzione della prima bozza conserva la versione precedente. Il testo corretto è indipendente dal modello; la sezione Dati e fonti conserva lo snapshot iniziale, senza riscrivere anagrafiche o incarichi. Per correggere dati strutturati mancanti occorre rigenerare dal percorso di precompilazione esistente.

Dopo la conferma del contenuto e due conferme esplicite di anteprima e destinatario, **Invia per email** registra una mail nella casella privata di prova; **Prepara link per la firma** produce il collegamento senza inviare la mail iniziale. Il comando **Copia link per la firma** copia il link personale. Non esiste un trasporto email reale raggiungibile da questo candidato. La ricevuta distingue attesa, accettazione simulata ed esito incerto; la riconciliazione consulta la ricevuta e non reinvia.

Il link è associato a contratto, revisione e destinatario, ha scadenza selezionabile di 1, 7 o 30 giorni e può essere revocato. L’invito contiene un segreto casuale a 256 bit conservato nel database soltanto come digest. Il segreto è nel frammento del link, rimosso subito dalla cronologia dal browser: non arriva nell’URL delle richieste al server. Nessuna risorsa esterna è caricata nella vista firmatario.

Prima di leggere il testo, il destinatario deve indicare l’email invitata e verificare un codice personale inviato alla casella di prova. Il codice dura 10 minuti, ammette 5 tentativi e fino a 5 richieste distanziate di almeno un minuto. Il cookie del destinatario è HttpOnly, SameSite=Strict, limitato alla sola vista firma e dura 15 minuti; il server riverifica scadenza, revoca, versione corrente e autorità del titolare a ogni operazione. Non viene creata una sessione interna CRM.

La conferma del firmatario produce **SIMULATED_NOT_QUALIFIED**, conserva originale, artefatto e digest delle evidenze nel fascicolo documentale privato e consuma l’invito una sola volta. L’audit identifica un atto esterno, senza impersonare il Commerciale. Non vengono attestati una firma qualificata o lo stato legale dell’incarico. La registrazione di una firma già acquisita continua a usare [il percorso esistente](contract-signature.md).

Una revisione successiva invalida tutti i vecchi link e grant, conserva documenti e firme precedenti e richiede una nuova conferma. La disponibilità della scheda sorgente e l’account del titolare sono verificati anche per il destinatario: revoca dei permessi, disabilitazione o spostamenti non autorizzati chiudono l’accesso.

## Matrice dei permessi

| Attore | Elenco e testo contratti | Modifica, invito e revoca del nuovo percorso | PDF, originali e versioni archiviate |
| --- | --- | --- | --- |
| Admin | Tutti, rispettando dinieghi espliciti | Sì | Sì, con autorizzazione documentale corrente |
| Commerciale A | Solo titolarità A e contesto sorgente autorizzato | Solo A | No |
| Commerciale B | Solo titolarità B e contesto sorgente autorizzato | Solo B | No |
| Setter con ruolo Commerciale | Stessa regola del Commerciale | Solo propri contratti | No |
| Amministrazione | Perimetro documentale preesistente | Nessuna nuova azione di firma | No per contratti |
| Direzione, Revisore, Collaboratore limitato | Nessuna estensione | No | No per contratti |
| Ufficio Tecnico: Consulente, Backoffice e account tecnicamente limitati | Perimetro tecnico preesistente, senza contratti | No | No |
| Destinatario esterno | Sola revisione invitata dopo verifica personale | Sola firma simulata della revisione invitata | No |

La titolarità usa l’ID stabile dell’utente. Il Commerciale è titolare delle proprie nuove bozze; per una creazione Admin si usa il referente commerciale attivo della scheda, oppure l’Admin quando manca un referente idoneo. L’adozione di un documento storico aggiunge un contenitore separato, senza modificare il documento. La titolarità non viene trasferita implicitamente da un cambio di autore o di revisione.

Il vincolo Admin-only è applicato prima della restituzione dei byte, anche su URL PDF diretti, download ordinari, vista inline, selezioni cliente/pratica/progetto, dossier, allegati dei messaggi e versioni archiviate. Per copie degli allegati si controllano nome/classificazione e digest contro documenti e versioni conosciuti, anche se il file è stato rinominato. La vista del firmatario non offre endpoint PDF, allegati o export. Questo non impedisce materialmente a chi legge di copiare il testo, fotografare lo schermo o salvare ciò che il browser ha ricevuto. Le autorizzazioni dei file esterni già presenti in Drive non sono modificate dal CRM.

## Qualifica e riproduzione

- `tests/contract-workspace-policy.test.ts`: matrice ruoli, input e integrità del simulatore.
- `tests/contracts-workspace/service-db.ts`: due titolari, dinieghi incrociati, anteprima obbligatoria, email idempotente, verifica destinatario, firma simulata, archivio e originali immutabili, revoca, scadenza, disabilitazione, tentativi OTP, concorrenza e ricevuta incerta senza doppio invio.
- `tests/contracts-workspace/flow.spec.ts`: browser reale con due Commerciali, Admin, Amministrazione e profili tecnici; bozza, correzione, email di prova, destinatario, firma simulata e revisione; URL diretti e origini estranee negati.
- `tests/operational-documents/persistence.ts` e `delivery.ts`: regressioni di modelli, precompilazione, conversione lead, documenti e proforma già esistenti. Il PDF del contratto è ora esclusivo dell’Admin; il percorso proforma non cambia.
- `scripts/contracts/qualify-schema.sh`: schema 78 in un database vuoto con sentinella, errore intenzionale prima del COMMIT della migrazione 79, verifica del rollback e dei dati preesistenti, applicazione esatta e nuove tabelle vuote.
- Workflow **Contracts workspace**: esegue questi controlli sul commit della PR; pubblica binding, risultati e sole schermate sintetiche. Casella privata, codici, link, trace ed error context del browser non sono inclusi negli artefatti.

Le prove richiedono un database locale `fai_crm_test`, schema `public`, con sentinella `FAI_CRM_EPHEMERAL_TEST_ONLY_V1`. La simulazione richiede contemporaneamente `CONTRACT_SIGNING_SIMULATION=1`, `APP_ENV=test`, runtime non produttivo, database e origine HTTP di loopback e una casella locale di prova. Il trasporto accetta solo destinatari nel dominio riservato `.invalid.test`. L’assenza di uno dei requisiti chiude il servizio.

## Persistenza e piano di rientro

La migrazione candidata è `20261201160000_contract_signing_workspace`, schema 79. Il binding in `scripts/contracts/schema-binding.json` identifica SQL, schema e baseline; le 78 migrazioni precedenti restano identiche. Il cambiamento aggiunge soltanto contenitori, revisioni, inviti, ricevute ed evidenze, con riferimenti e protezioni degli originali. I controlli CI e l’ammissione della posta riconoscono esattamente il nuovo ledger; non vengono abilitate credenziali, provider o servizi.

In questa fase produzione e database reale restano a schema 78. Il rientro del candidato isolato consiste nell’arrestare soltanto la propria app di prova, conservando database, documenti ed evidenze per la revisione. Nessun comando di ripristino distruttivo è previsto. Un eventuale mandato produttivo dovrà autorizzare separatamente migrazione 79, backup consistente, ripristino isolato e immagine di rientro. Un’immagine storica priva del divieto Admin-only potrebbe riaprire i download: non è un rollback produttivo ammissibile senza una variante compatibile qualificata. Il workflow generale di compatibilità verifica i percorsi storici; non sostituisce la qualifica di rientro di contratti reali firmati.

## Dipendenze per il servizio reale

Il simulatore qualifica il contratto dell’adattatore, il confronto dell’originale, l’associazione destinatario/versione e l’archiviazione delle evidenze. **Non produce una firma digitale qualificata** e non contiene un adattatore reale attivabile con una semplice variabile.

Prima di un servizio reale occorrono: scelta e contratto con il prestatore qualificato; accesso a sandbox e documentazione ufficiale; identificazione del firmatario e consenso individuale; formati originali/firmati e validazione delle firme, certificati e marche temporali; API di invio, stato e recupero evidenze; autenticazione dei callback, intenti durevoli e riconciliazione degli esiti incerti; custodia delle credenziali; regole di conservazione, archiviazione e revoca; mittente email aziendale e prova autorizzata. Se il provider impone download o invio di una copia al firmatario incompatibile con il requisito CRM, l’incompatibilità deve essere risolta con Antonio prima dell’attivazione. Nessun provider specifico è stato qualificato o contattato.

Riferimento esclusivamente funzionale: [HighLevel Documents & Contracts](https://help.gohighlevel.com/support/solutions/articles/155000000594). Nessun accesso a sessioni, API o dati HighLevel/LeadConnector è parte del flusso.

## Qualifica delle regressioni

I test storici dei contratti condivisi con Amministrazione ora attendono il diniego dei byte, verificando invece il download Admin della stessa versione. I documenti di pagamento conservano le aspettative precedenti. Il controllo del callback Calendar continua a provare la sua baseline storica a schema 78 e il candidato a schema 79. Il nuovo riferimento alle evidenze di firma usa l’identità di OperationalDocument nel grafo amministrativo, senza confonderla con il file Document.

La CI del candidato ha rilevato [GHSA-ghv9-86vm-4v8m](https://github.com/advisories/GHSA-ghv9-86vm-4v8m), pubblicato nel database GitHub il 1 dicembre 2026: il solo pacchetto di sviluppo `cross-spawn` nel lockfile passa da 7.0.6 a 7.1.2. Nessuna dipendenza runtime o regola di audit è cambiata. Il test della copia link esercita il pulsante con un clipboard isolato nel browser, preservando gli appunti di sistema dell’operatore.
