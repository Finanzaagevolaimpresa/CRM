# Cartella Drive del cliente e della pratica

Mandato `FAI-CRM-FASCICOLI-DRIVE-20261204-R01`. Base PR271, `b4b6d3e2a1f92607b49be156e49ba431c873544a`, schema 79. Sviluppo e prove isolati; nessuna attivazione Google o modifica dei dati produttivi.

Completamento applicativo isolato `FAI-CRM-FASCICOLI-DRIVE-COMPLETAMENTO-20261207-R02`, base PR273 `5164fb0cfedc29eac2203c00e48f356778843ff1`, schema 79. Le concessioni Google reali del pilota sono qualificate separatamente nel fascicolo riservato della delivery; non sono evidenze di questa PR.

## Percorso

**Cliente → File condivisi** offre «Apri cartella Drive» su ogni associazione attiva e corrente. Se ci sono più fascicoli, l'operatore sceglie la voce identificata; nessuna cartella è scelta per posizione o somiglianza del nome.

**Pratica → Cartella Drive della pratica** compare sia nella scheda ordinaria sia nella vista tecnica protetta e nell'incarico personale. L'Admin collega una pratica tramite il suo ID e una cartella tramite l'ID stabile nell'URL Google. Il collegamento generale di un cliente non viene riutilizzato automaticamente per le sue pratiche. Una cartella mancante è «da completare» per l'Admin.

Una cartella già collegata al cliente può essere associata esplicitamente a una sola pratica dello stesso cliente, dopo verifica dell'identità. Il riferimento generale, il suo storico e i suoi destinatari restano invariati. Non si può riutilizzare la stessa cartella per un altro cliente o per due pratiche: quando esistono più fascicoli occorrono le rispettive cartelle verificate.

Se i caricamenti tecnici hanno una destinazione distinta, l'Admin crea un secondo riferimento scegliendo **Cartella di caricamento tecnico**. La pratica mostra **Apri cartella Drive** per il fascicolo e **Carica documenti in Drive** per la sottocartella selezionata. Entrambi passano per gli stessi controlli server; i destinatari sono scelti separatamente. Per ogni pratica è attivo al massimo un riferimento per ciascun uso, anche con attivazioni concorrenti. L'uso di un riferimento già creato non può essere cambiato.

L'apertura esegue nuovamente l'autorizzazione sul server, anche per GET/HEAD diretti. La scheda richiede accesso corrente al cliente/pratica; il fascicolo richiede anche il permesso di sezione, la selezione nominativa, l'abilitazione del pubblicatore e le generazioni correnti di account e contesto. Le assegnazioni personali usano il giornale firmato e la stessa autorità delle viste tecniche. Revoca e scadenza chiudono anche il percorso diretto. Nessun permesso di ruolo viene aggiunto.

L'Admin può gestire una bozza dal percorso amministrativo preesistente; il pulsante contestuale apre solo associazioni attive, non scadute e correnti. Per cambiare cliente, pratica o URL occorre prima ritirare il riferimento in bozza. Una riassegnazione invalida la vecchia associazione anche se il responsabile torna quello iniziale: serve riconferma esplicita.

| Attore | Scheda cliente | Pratica e cartella | Gestione riferimento |
| --- | --- | --- | --- |
| Admin | Perimetro Admin corrente | Associazione esatta, attiva e verificata | Con permesso e conferma personale preesistenti |
| Commerciale | Solo cliente autorizzato e cartella selezionata | Anche autorizzazione corrente alla pratica | No |
| Tecnico A/B | Nessuna estensione | Solo pratica ordinaria autorizzata o incarico personale vigente, più cartella nominativa | No |
| Non assegnato, disabilitato o revocato | Nessun nuovo accesso | Diniego di scheda/cartella, senza metadati estranei | No |

I fascicoli storici generali conservano il loro perimetro nominativo indipendente; il nuovo collegamento non concede l'anagrafica cliente. I documenti finanziari e riservati non sono pubblicati dalla funzione. La conferma amministrativa di contenuto tecnico continua a essere obbligatoria per destinatari tecnici.

L'attestazione di archivio di una proforma controlla tutti i riferimenti allo stesso ID fisico Drive, anche quando gli URL usano account o resourcekey diversi. Se uno dei riferimenti seleziona un destinatario tecnico, l'attestazione è negata anche passando l'altro riferimento. I destinatari e i giornali restano separati; il controllo finanziario e le modifiche concorrenti delle selezioni condividono il lock transazionale esistente. Questo controllo CRM non certifica le ACL o il contenuto effettivo di Drive.

## Caricamenti: qualifica distinta

Il CRM non carica, copia, modifica o elenca i file Google e non chiama API Drive. Il pulsante apre Drive usando l'account personale già autorizzato. Le prove sintetiche attestano associazione e accessi CRM, **non** i permessi reali di caricamento.

Prima della prova reale occorrono, nel registro riservato: ID pratica, ID cartella e sottocartella di caricamento, proprietario, account Google nominativi dei due tecnici, autorizzazioni ereditate/dirette, contenuto ammesso e file innocuo preciso. Le corrispondenze soltanto nominali rimangono non qualificate.

La documentazione Google distingue gli accessi ereditati e le cartelle con accesso limitato. In Il mio Drive, Editor consente anche modifica, spostamento e cancellazione dei file: non è un permesso «solo caricamento». L'eventuale alternativa Contributor di un Drive condiviso dipende dalla collocazione e dai diritti effettivi. Il meccanismo e il perimetro vanno approvati prima di concedere diritti reali. Fonti ufficiali consultate il 4 dicembre 2026: [condivisione cartelle](https://support.google.com/drive/answer/7166529?hl=en), [accesso limitato](https://developers.google.com/workspace/drive/api/guides/limited-expansive-access), [Drive condivisi](https://support.google.com/a/users/answer/9310154).

La prova reale dovrà attestare separatamente per entrambi i tecnici: accesso alla sola cartella assegnata; caricamento del file autorizzato; permessi ereditati dal nuovo file; diniego sui fascicoli estranei e riservati; riconciliazione delle concessioni Google dopo revoca o scadenza CRM. Un link già copiato resta soggetto alle ACL Google. Nessun automatismo modifica tali ACL.

## Prove e rientro

La suite PostgreSQL `tests/drive-folders-db.test.ts` conserva le 27 prove PR273 e aggiunge sette casi: collegamento esplicito dalla cartella cliente alla pratica, destinazione di caricamento con due incarichi e revoca indipendente, dinieghi di uso/cliente/contesto/account, attivazioni concorrenti, protezione finanziaria nei due versi cliente/pratica e modifica concorrente dei destinatari. La suite di consegna documentale prova anche il servizio effettivo di archivio proforma: entrambi i riferimenti equivalenti negano l'archivio senza persistenza quando la destinazione è tecnica. La suite browser mostra cliente e pratiche con soli dati sintetici, copre l'intero flusso Admin per una nuova pratica e blocca ogni navigazione esterna. Il workflow `Selective client Drive folders` pretende 34/34 prove database e 5/5 browser, senza skip.

Nessuna migrazione. I nuovi riferimenti di pratica riusano lo stesso giornale immutabile e audit dei fascicoli, con modello `DrivePracticeFolderReference`; i riferimenti storici restano `DriveFolderReference`, byte e hash invariati. La versione precedente ignora il nuovo modello: in caso di rientro i nuovi collegamenti scompaiono, senza diventare concessioni generali. Non cancellare i giornali. Le ACL Google e i file rimangono esterni e invariati. Un eventuale rilascio richiederà mandato proprio e qualifica dell'immagine esatta di rientro.

Le destinazioni di caricamento usano il modello aggiuntivo `DrivePracticeUploadFolderReference` nello stesso giornale, senza modifica allo schema. Il lettore PR273 ignora questo modello e continua a leggere fascicoli generali e di pratica con i loro hash originali. Nel rientro a PR273 scompare soltanto l'azione distinta di caricamento; i riferimenti non diventano concessioni generali. Il rientro applicativo non ripristina le ACL Google: la revoca di un incarico chiude il link CRM, mentre la concessione nominativa Drive va rimossa separatamente. Anche i diritti sui file creati dal tecnico richiedono verifica autonoma.

La compatibilità del giornale non basta a qualificare un rientro: PR273 contiene la precedente guardia finanziaria sul singolo riferimento. Dopo la creazione di coppie cliente/pratica per la stessa cartella, il ritorno diretto a quell'immagine reintroduce PR275-R1. Il futuro piano esecutivo deve quindi qualificare una versione di rientro che conservi il controllo per ID fisico, oppure un rientro prima di creare tali coppie. Nessuna immagine di rientro produttivo è autorizzata o qualificata da questa PR isolata; non cancellare associazioni o giornali per aggirare il vincolo.
