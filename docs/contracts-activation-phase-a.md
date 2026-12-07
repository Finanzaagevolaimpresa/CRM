# Invio e firma Contratti — preparazione isolata

Aggiornamento del 7 dicembre2026: il servizio durevole indipendente dal fornitore prosegue in [Contratti: richieste durevoli e archivio](contracts-durable-delivery.md). Antonio ha indicato **assistenza@finanzaagevolaimpresa.it** come mittente. Le descrizioni sotto documentano la consegna PR272; il limite del solo giornale in memoria è affrontato dalla nuova qualifica PostgreSQL, senza attivare provider o migrazioni operative.

Mandato `FAI-CRM-CONTRATTI-INVIO-FIRMA-20261204-R01 · v1`, fase A approvata direttamente da Antonio. Base PR271 `b4b6d3e2a1f92607b49be156e49ba431c873544a`, schema79. Le fasi B–D restano chiuse. Questa PR non attiva posta, firme o provider e non modifica il flusso Contratti già consegnato, salvo l'allineamento server delle scadenze ammesse a 1/7/30 giorni.

## Lacuna provata

Il percorso `contract-workspace` invia esclusivamente al simulatore e la firma simulata avviene dentro la transazione. Questo è corretto per il simulatore senza effetti esterni; non è un adattatore remoto sicuro. La base SQL79 limita `ContractSigningMail.outcome` a `PENDING`, `SIMULATED_ACCEPTED`, `UNKNOWN` e `ContractSigningEvidence.kind` a `SIMULATED_NOT_QUALIFIED`. Un'opzione d'ambiente non può trasformarlo in un servizio reale.

Mancano il prodotto e il tenant scelti, il mittente qualificato per Contratti, un intento durevole per la firma remota, osservazioni autenticate e archivio riconciliabile dell'artefatto reale. Le tabelle storiche non vanno convertite e le ricevute simulate non vanno riclassificate.

## Lavoro indipendente dal provider

`scripts/contracts/activation-protocol.ts` è una specifica eseguibile fuori dall'applicazione: produce istruzioni descrittive in prove sintetiche, senza rete, persistenza reale, credenziali, callback HTTP o worker. Non è importata da `src` e non si abilita con variabili d'ambiente.

La conferma vincola proprietario/generazione, versione/digest, originale, firmatari e ordine, mittente/Reply-To e revisione della configurazione, contenuto, scadenza, modalità email/link e contratto dell'adattatore. Riusa la regola di titolarità già esistente. Una chiave di operazione stabile accompagna ogni osservazione.

Le prove esercitano doppio clic serializzato, timeout senza reinvio, riconciliazione, ricevute duplicate o discordanti, firma incompleta/non valida, archivio fallito e recupero dello stesso artefatto, revoca durante la richiesta incerta, annullamento remoto da attestare ed eventi tardivi su revisioni vecchie. Accettazione della pratica di firma e accettazione/consegna della mail hanno ricevute distinte. L'unico tipo di firma del modello è `SIMULATED_NOT_QUALIFIED`.

Scadenza e revoca chiudono l'accesso del firmatario senza interrompere l'archiviazione server di un artefatto già verificato per quella revisione. Il recupero richiede gli stessi digest e conserva i dinieghi di accesso e nuovo invio. Una revoca ripetuta, anche con una nuova ricevuta, non riapre l'annullamento già confermato né reinvia quello in attesa o incerto. Le regressioni PR272-R1/R2 comprendono questi casi e la revoca ripetuta prima di qualsiasi invio.

**Limite esplicito:** il giornale del modello è in memoria. I valori `authenticated` e `independentlyVerified` rappresentano risultati simulati, non una verifica di callback o certificato. Non è qualificata la durabilità del futuro servizio, la crittografia del prestatore o una firma reale. Prima della fase esterna occorrono adattatore concreto, prova di crash e concorrenza PostgreSQL, verifica degli originali e pacchetto di esecuzione pertinente.

## Persistenza proposta e rientro

La singola proposta SQL è [contract-remote-intents.sql](proposals/contract-remote-intents.sql), fuori da `prisma/migrations`. Aggiunge intenti immutabili, osservazioni con unicità e catena, riferimenti a originale firmato e rapporto di verifica; conserva i vincoli del simulatore. È una proposta non applicata, da completare e qualificare sul servizio scelto, con payload immutabile/cifrato, ammissione del writer, archivio e controlli dei destinatari. Non è un pacchetto eseguibile approvato. Il rapporto della delivery ne registra SHA256 esatto.

La futura persistenza richiede schema80: il mandato della fase C dovrà identificarlo esplicitamente, sostituendo l'ipotesi schema79 invariato. Prima occorrono SQL finale/hash, backup e ripristino isolato, verifica delle richieste pendenti e immagine compatibile. Nessuna tabella reale è creata in fase A. Il rientro di questa PR a PR271 conserva schema79, originali e inviti; nessuna operazione di rete può essere stata prodotta dalla specifica. Dopo una futura attivazione, il rientro dovrà prima chiudere nuove richieste e riconciliare quelle in corso, senza cancellare database o giornali.

## Scheda attuativa unica — decisioni per la fase B

| Voce | Stato e scelta da acquisire |
| --- | --- |
| Mittente | Riferimento storico: Register.it, `comunicazioni@finanzaagevolaimpresa.it`, `authsmtp.securemail.pro`, TLS465. Antonio conferma mittente e Reply-To, responsabile e diritto d'uso. Non è una verifica attuale del servizio. |
| Servizio di firma | Nessun prodotto selezionato. Confronto documentale dei due candidati sotto; scelta esplicita di Antonio, nessun acquisto o contatto commerciale eseguito. |
| Account e credenziali | Tenant/ID, endpoint del piano FAI, riferimenti di custodia, scope minimi e ruoli da acquisire. Nessun valore segreto in questa scheda. |
| Trattamento e costi | Contratto/DPA, ubicazione, conservazione, SLA, costo di attivazione, ricorrenze, identificazione, singola firma e limite della prova da acquisire. Spesa nuova autorizzata in fase A: zero. |
| Persone e casi | ID stabili di Admin, Commerciale A e B; persone consenzienti e recapiti controllati; PDF sintetico preciso; numero di inviti, OTP, firme e durata da approvare. Nessuna email o identità dedotta. |
| Firma singola/multipla | Confermare i firmatari necessari e il loro ordine/potere sul caso; l'identificazione e la firma sono azioni personali. Il modello prova la completezza dell'insieme ma non il potere reale. |
| Notifiche e copie | Qualificare inviti/reminder inviati dal provider, disattivabilità e copie scaricabili/consegnate. Una copia obbligatoria incompatibile con il requisito necessita una decisione esplicita prima di attivare. |
| Verifiche e archivio | Recupero dello stesso originale/artefatto/rapporto, validazione indipendente, replay/callback autentici, esito incerto e annullamento; da provare sul servizio scelto. |

La copia link non invia l'invito iniziale; l'OTP successivo richiede comunque il trasporto ammesso. Il divieto di download riguarda gli endpoint CRM, non la possibilità materiale del lettore di copiare testo o fare una foto.

## Confronto documentale, non qualifica del piano FAI

Fonti pubbliche ufficiali consultate il 4 dicembre 2026. Nessun accesso autenticato ai fornitori.

- **Namirial Sign Enterprise:** la documentazione REST descrive gestione dei workflow, ambienti dimostrativi e firma con certificato remoto qualificato; la reference dei webhook tratta le notifiche. Va confermato il prodotto/contratto effettivo, l'identificazione del cliente, l'abilitazione API del piano FAI, l'autenticità degli esiti e la disponibilità degli originali. [API](https://docs.namirial.app/products/namirialsignenterprise/namirialsignenterprise-knowledge-center/03-developer-documentation/01-api-reference/api-reference), [webhook](https://docs.namirial.app/products/namirialsignenterprise/namirialsignenterprise-knowledge-center/03-developer-documentation/01-api-reference/webhook-reference).
- **Tinexta InfoCert Sign / GoSign:** il portale API elenca casi di firma qualificata PDF/P7M con identificazione, annullamento della pratica e interrogazione dello stato. Va verificata la corrispondenza tra nome commerciale, servizio API e piano acquistabile per FAI, insieme a sandbox, validazione, copie e costi. [API e casi d'uso](https://developers.infocert.digital/infocert-sign/api-reference/), [allegato tecnico GoSign](https://www.infocert.it/pdf/infocert/ALLEGATO_C-Tecnico_GoSign.pdf).

Entrambi meritano la verifica commerciale/tecnica; le fonti pubbliche non attestano un account FAI disponibile né i suoi costi. La scelta può privilegiare il servizio che dimostra identificazione qualificata, recupero e validazione degli artefatti, riconciliazione affidabile e compatibilità delle copie. Nessun fornitore è dichiarato già qualificato.

## Prove e perimetro

La matrice di [Contratti](contract-workspace.md) resta invariata: Admin; due titolari indipendenti; ruoli esclusi; firmatario della sola versione invitata; PDF e originali riservati all'Admin. Il workflow `Contracts workspace` esegue specifica sintetica, servizio PostgreSQL preesistente, regressioni dei documenti e tre percorsi browser. Il nuovo test di servizio verifica che scadenze diverse da 1/7/30 siano negate prima di scrivere un invito o inviare una mail di prova.

La CI va riferita alla testa finale. Un PASS di fase A non autorizza il contatto esterno: servono scheda nominativa approvata per B e pacchetto qualificato specifico per C. HighLevel, LeadConnector, Calendari, Moduli, Pagamenti e operazioni reali restano fuori da questa fase.
