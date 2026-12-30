# PR277 · Recupero finito WP19

Riferimento FAI-CRM-PR277-GATE-B-MERGE-RILASCIO-RECUPERO-20261228-R01 v1. Il ramo prepara la qualifica. La build CI non avvia il canale, non apre la finestra e non autorizza modifiche al servizio.

## Cosa cambia

La sorgente di confronto è il runtime 5164fb0, con 79 migrazioni. Main 03a7216 contiene già la protezione degli ID fisici Drive e le correzioni di PR275/276 su notifiche e wrapper WordPress. Restano da riconciliare in esercizio il digest del wrapper e il binding del consumer. Restano escluse PR274, le variazioni di accesso e le modifiche a clienti o fascicoli.

Il lotto proviene dal sito autorizzato, modulo 19. Il lettore privato conserva ID ordinati numericamente, date UTC, ultima modifica e impronta dei campi grezzi. La decisione e la versione della riga compongono con la chiave il digest di piano. Il codice rifiuta conteggio, ordine, fonte, campi, scelta di servizio o quarantena differenti. Non è ammesso aggiungere richieste più recenti. I valori individuali rimangono nel fascicolo protetto sul target.

I campi 1 e 20 forniscono nome e cognome, 2 e 3 i recapiti, 5 e 6 il comune e la provincia, 7 e 8 denominazione e interesse. Le risposte 9–13 e 15 rimangono dichiarazioni testuali. I campi 16 e 17 restano alla fonte. La scelta obbligatoria 18 documenta il servizio solo con corrispondenza tra originale, definizione pubblicata e informativa attiva. Le 24 risposte non contengono una domanda marketing. Si conserva `NOT_COLLECTED` con una sola evidenza di servizio.

## Installazione e conservazione

La ricetta aggiuntiva riusa l'immagine candidata del medesimo job dopo la sua verifica. Il registro deve contenere il prefisso invariato e un'unica migrazione ulteriore `20261228180000_wp19_finite_recovery`. SHA-256 SQL `d9cdb7ee15bd6203fcf6eaaef4e0e268f5c9798df21477f4f4c2c2a3246bc2a8`. Il percorso operativo costruisce una sola transazione serializzabile tramite `migration.transaction`. Una prova sulla copia ripristinata deve confermare catalogo, titolare e vincoli prima del consumo del PASS di rilascio. Il frammento isolato non viene eseguito sul target. Nessuna rimozione del prefisso, modifica di ruoli o concessione di privilegi.

La nuova tabella Wp19RecoveryAdmission è vincolata al produttore attivo e alla coppia produttore/richiesta, con chiave e contenuto univoci. Un trigger ne impedisce aggiornamento, cancellazione e svuotamento. Gli altri controlli riguardano il perimetro di BusinessInboxEvent, il vincolo contestuale e le ricevute di LeadProjectionLedger e il blocco di WorkflowEnrollment e BusinessOutboxEvent per il lotto. Le funzioni e i trigger corrispondono al riferimento isolato. Si confrontano tabelle, colonne, tipi, vincoli, indici, trigger, funzioni e privilegi nel catalogo. Il modello Prisma è composto nell'immagine del Gate B.

## Ingressi e recupero

La guardia MU è resa solo dal controllore con impronte di tentativo e sorgente. Al rientro dei moduli il solo testimone locale protetto riapre il salvataggio, senza riaprire consumo o cancellazioni. Il wrapper resta sospeso. I controlli comprendono chiamate dirette, coda WordPress, WP-Cron, pianificazione e pulizia a 365 giorni, spam e voci di modello. Il filtro di selezione di Action Scheduler dipende dal DBStore verificato. L'inventario pubblicato resta 4/6/19, l'ammissione ordinaria solo 4. Il 6 resta estraneo. Una guardia installata non prova da sola la fine di operazioni precedenti. Il controllore verifica separatamente processi, richieste, figli, cgroup, lock, invocazioni e attività DB.

L'immagine chiude il comando ordinario. La procedura finita confronta il piano esterno, le ammissioni, l'evento e la ricevuta prima di selezionare un singolo ID. Una risposta persa richiede riconciliazione. Qualsiasi discordanza ferma la sequenza. La proiezione verifica nuovamente la decisione sotto il lock di identità. Il caso in quarantena deve produrre una ricevuta con REVIEW_REQUIRED, senza nuova scheda né assegnazione. Le due richieste WP4 in attesa restano fuori dalla selezione.

## Prove e rientro

La CI mantiene le prove del Gate A. Aggiunge la derivazione operativa e il ciclo su dati sintetici popolati, con rientro dopo DDL e a 0, 5 e 24 proiezioni. I componenti WordPress con licenza sono verificati localmente su archivio in sola lettura. Il pacchetto di esecuzione separato deve qualificare le immagini ufficiali del merge, le guardie reali, il canale del revisore, le scadenze, il backup e l'eventuale rientro. Le prove isolate non valgono come PASS personali.

Prima del primo effetto si riconcilia senza rientro. Prima del commit SQL e con zero effetti sul lotto si può ripristinare solo la baseline esatta. Dopo il commit è ammessa solo l'immagine privata conservativa, senza elaborazioni, login o uso pubblico. L'app pubblica resta in manutenzione in tale esito. Stato incerto comporta isolamento e arresto del tentativo. Si conservano ricevute, originali, sessioni, protezioni e decisioni. Vietati downgrade, restore distruttivi e secondo tentativo.

La finestra è singola. Consumo PRE_T0 entro la scadenza con almeno 30 secondi residui, poi al massimo 120 secondi di drenaggio. Gli effetti possono iniziare entro 1.500 secondi solo se rimane tempo sufficiente. Postflight o avvio del rientro entro 1.800 secondi, riserva di 900 secondi. I due riesami effettivi sono distinti e vincolati alle prove correnti.
