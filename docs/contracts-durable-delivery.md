# Contratti: richieste durevoli e archivio

Prosecuzione del 7 dicembre 2026 nella delivery «Implementa flusso lead e documenti», su richiesta diretta di Antonio di completare l'implementazione. Base verificata: main/runtime PR272+PR273, `5164fb0cfedc29eac2203c00e48f356778843ff1`, schema79. Il rilascio R05 rimane concluso e non viene riaperto.

Antonio ha indicato **assistenza@finanzaagevolaimpresa.it** come mittente dei contratti. Il nuovo piano usa questo indirizzo anche come Reply-To. La scelta sostituisce il riferimento storico a comunicazioni@; non attesta credenziali, ammissione SMTP o un invio reale. Antonio ha confermato che FAI non ha ancora un servizio di firma attivo e che lo attiverà a breve; il prodotto non è ancora indicato. Non è stata scelta o contattata un'integrazione concorrente.

## Implementazione

Il protocollo è ora riusabile dal servizio CRM in `src/lib/contract-activation-protocol.ts`; il vecchio ingresso di qualifica lo riesporta e conserva le regressioni precedenti. `contract-remote-journal.ts` implementa anteprima, conferma, giornale PostgreSQL, ammissione singola delle operazioni, riconciliazione, revoca e archiviazione. Le chiamate al simulatore avvengono soltanto dopo il commit dell'intento e fuori dalla transazione; nessun processo in background è installato.

La conferma è cifrata e vincolata alla sessione e all'attore, con durata di 15 minuti. Contiene destinatari, ordine, revisione, contenuto, originale, mittente, Reply-To, scadenza di 1/7/30 giorni e configurazione del prestatore. I controlli correnti di scheda, titolarità, account, generazione, dinieghi e sessione sono riutilizzati sul server. L'originale PDF è conservato prima dell'ammissione all'invio e ricontrollato prima del contatto simulato.

Piano e stati sono cifrati con AES-256-GCM e associati a intento/revisione. Il giornale append-only verifica digest, ordine e catena prima di usarli; non salva destinatari o riferimenti remoti in chiaro nelle osservazioni. La chiave della prova nasce nel test e non è una credenziale produttiva. Non sono presenti loader di segreti reali.

Due conferme concorrenti della stessa versione non ammettono due richieste attive. La richiesta e l'eventuale cancellazione hanno ciascuna una registrazione durevole unica: doppio clic, risposta persa, riavvio del processo e accettazione tardiva non autorizzano un secondo invio. Dopo un'interruzione si interroga la stessa chiave di operazione. Un'assenza di ricevuta non viene trasformata in prova che l'invio non sia avvenuto.

Il finding indipendente PR274-R1 ha riprodotto il caso in cui, persa la prima accettazione, il recupero restituisce direttamente cancellazione o firma conclusa. La ricevuta terminale deve attestare la stessa chiave di operazione e il vincolo al piano prima di acquisire un riferimento ancora ignoto; non viene fabbricato un evento di accettazione. Riferimenti già noti discordanti, chiavi errate, richieste mai inviate ed evidenze incomplete restano respinti. La firma simulata di una richiesta ancora valida può passare direttamente al recupero dell'artefatto; una ricevuta tardiva dopo revoca o scadenza conserva l'accesso chiuso e richiede riesame manuale. Un adattatore reale dovrà verificare l'autenticità di questa correlazione, non limitarsi a copiare il valore richiesto nella risposta.

L'archiviazione richiede i byte dello stesso artefatto e rapporto, i digest dell'originale e dell'insieme dei firmatari. Conserva file, versioni e riferimenti nel fascicolo documentale esistente, anche quando deve recuperare un archivio fallito. L'evento remoto `ARCHIVED` da solo è respinto: soltanto la transazione che verifica e salva i file può completare il giornale. Download di originali, artefatti e rapporti resta riservato all'Admin; i trigger proteggono gli oggetti referenziati. Le evidenze di prova restano `SIMULATED_NOT_QUALIFIED` e non aggiornano lo stato legale dell'incarico.

Il rapporto JSON generato dal servizio ha un percorso privato dedicato e un limite di 100 kB. La lista dei formati caricabili dagli utenti rimane invariata. Anche una richiesta di archiviazione già completata ricontrolla i byte salvati: un file mancante o alterato non produce una nuova attestazione positiva.

| Attore | Proprio contratto | Contratto di altro titolare | Originale, artefatto e rapporto |
|---|---|---|---|
| Commerciale attivo autorizzato alla scheda | Anteprima, conferma e gestione della richiesta | Negato lato server | Download negato |
| Admin | Gestione nel perimetro documentale corrente | Consentita con gli stessi controlli su titolare e revisione | Download consentito |
| Ufficio Tecnico e altri ruoli senza permesso Contratti | Negato | Negato | Regole documentali esistenti, nessuna nuova concessione |
| Account disabilitato o sessione non corrente | Negato | Negato | Negato |

La riattivazione di un account non riabilita una richiesta vincolata a una generazione precedente. Una revisione successiva chiude l'accesso alla precedente, ma permette di conservare un artefatto già verificato per quella versione.

## Qualifica e limite operativo

La proposta SQL resta fuori da `prisma/migrations`. È applicabile esclusivamente al database isolato `fai_crm_test` con sentinella, a partire dal ledger79: aggiunge le strutture proposte senza registrare o dichiarare una migrazione80. Il test dimostra rollback della transazione con errore intenzionale, concorrenza PostgreSQL, processo terminato dopo il commit, recupero, isolamento di due Commerciali e Admin, tentativi diretti di download e protezione degli originali. Le regressioni Contratti preesistenti restano nel medesimo workflow CI.

Il servizio richiede contemporaneamente i gate di simulazione esistenti, `CONTRACT_REMOTE_QUALIFICATION=1`, database/origine loopback, sentinella e runtime non produttivo. Accetta solo destinatari sintetici. Nessuna route pubblica, callback del provider, email reale, firma qualificata o attivazione della UI produttiva viene aggiunta. Il simulatore non è convertibile in provider reale con una variabile d'ambiente.

La CI iniziale ha rilevato anche due problemi della base: un client Prisma non generato nella diagnosi email e l'audit del matcher di lint. Le correzioni circoscritte e la regressione di sicurezza sono descritte in [TOOLING_MINIMATCH_20261207_R01.md](TOOLING_MINIMATCH_20261207_R01.md); soglie e controlli restano attivi.

Restano da collegare il prodotto di firma scelto, il trasporto effettivo della casella assistenza@, la verifica autenticata delle ricevute e la validazione della firma reale. Il futuro adattatore dovrà rispettare questo protocollo, senza fidarsi dei booleani o delle evidenze del simulatore. Solo dopo tale qualifica potranno essere identificati SQL produttivo80 definitivo, custodia, prova esterna nominativa, autorizzazione di attivazione e rientro. Queste dipendenze non impediscono di completare e provare ora il servizio durevole indipendente dal fornitore.

## Rientro

Questa PR non modifica schema/produzione, provider, credenziali o i flussi Calendari, HighLevel e LeadConnector. L'app PR273 continua a usare le tabelle79 e i propri gate. Il banco conserva separatamente database, file sintetici e risultati. Nessuna cancellazione o riscrittura di dati storici è parte del rientro. Una futura migrazione operativa richiederà verifica delle richieste pendenti e compatibilità dell'immagine di rientro sullo schema effettivo.
