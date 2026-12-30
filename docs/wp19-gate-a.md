# WP19 · Qualifica isolata del lotto finito

## Limite dell'ammissione

Il connettore continuo ammette il modulo 4. Il 6 resta escluso. L'inventario pubblicato
[4, 6, 19] è un controllo separato. Non esiste un ingresso automatico per il 19.
La bozza aggiunge un adattatore usabile solo da riga di comando su un'origine sintetica
riservata e prove isolate. Nessun nuovo endpoint, launcher o attivatore. Il parser PHP e
il contratto CRM sono modificati sul ramo. La versione installata resta fuori prova.

Il primo candidato fermava il profilo a 17 campi. Ora la configurazione sintetica attesta
esplicitamente che il modulo non raccoglie la decisione marketing. Solo in quel caso
il messaggio canonico conserva `NOT_COLLECTED` nel campo privacy.marketing.decision.
Il campo 18 attesta la sola presa visione per il servizio. Il registro conserva l'unica
ricevuta documentata. Se la decisione era richiesta, l'assenza o un valore contraddittorio
bloccano la preparazione. Il campo 9019 esiste solo nelle prove di scelte esplicite.
Per ogni chiave reale restano da accertare modulo effettivo, data, informativa e identità.

Lo schema 79 richiede due ricevute. La proposta SQL 20261227110000 in
`ops/wordpress-intake/wp19` si applica esclusivamente alla base sintetica vuota dopo
le 79 migrazioni. Non è registrata tra le migrazioni. Verifica il conteggio delle evidenze,
impedisce di alterare le ammissioni e rifiuta iscrizioni e outbox provenienti dal lotto.
Il lettore del registro controlla piano, chiavi, contenuti, ricevute ed effetti al rientro.
Rifiuta registri parziali, incoerenti e stati ambigui. Nessun automatismo di ripetizione.

## Provenienza e limiti della proiezione

| Origine WPForms | Destinazione o vincolo |
| --- | --- |
| sito, modulo 19, ID intero dell'invio | vincolo del lotto con origine esplicita, submissionId WPFORM:19:ENTRY:ID, contratto WORDPRESS |
| data dell'invio | UTC con controllo del calendario e conversione in occurredAt |
| 1, 20 | firstName, lastName |
| 2, 3 | email e phone con verifica sintattica, normalizzazione e segnali d'identità del CRM |
| 5, 6 | city, province del progetto, senza deduzioni sulla residenza |
| 7, 8 | companyName come testo dichiarato per impresa o progetto, interestText per il settore |
| 9, 10, 11, 12, 13, 15 | parti etichettate di message. La fascia di budget non diventa un importo |
| 16, 17 | risposte finanziarie richieste nella forma sorgente, escluse dalla proiezione e dai log |
| 18 | presa visione per il servizio, distinta dalla scelta marketing |
| 9019 | solo prova sintetica con GRANTED o DENIED documentato |

Si applicano limiti, normalizzazioni e verifica canonica di EventContract. Nessuna
attribuzione pubblicitaria, assegnazione, modifica dei diritti o aggiornamento del Foglio.
I nuovi lead sono senza assegnatario. Le regole di lista e dettaglio si verificano sui
ruoli CRM senza simulare un accesso interattivo. Un conflitto d'identità rimane in esame.

## Controlli

- Il manifesto sintetico vincola 24 chiavi intere ordinate, origine, decisioni ADMIT/HOLD
  e impronte del contenuto. I due digest usano SHA-256 di righe separate da LF senza
  separatore finale. La provenienza è vincolata prima della deduplicazione del gateway.
  La convenzione del banco non sostituisce la riconciliazione riservata delle chiavi reali.
- La coda MySQL usa un prefisso effimero esclusivo. Il worker ordinario non deve essere
  puntato su una coda condivisa per recuperare un lotto. Nel CRM il consumer usa gli ID
  N12 risolti a partire dalle sole chiavi del lotto. Le due ricevute WP4 e l'evento WP19
  estraneo sono preesistenti. Si confrontano anche tentativi, dati originari ed effetti.
- Prima della consegna e dopo l'accettazione si interrompe un processo dedicato. Per la
  risposta persa si controllano chiave, impronta, evento canonico e ricevuta N12.
  Esito assente, difforme o incerto non autorizza un nuovo invio. La ripresa verifica i
  primi cinque effetti, due consumer concorrenti e un ultimo passaggio a zero.
- Il banco isola gli spazi di rete delle due basi dati, controlla il solo loopback e usa
  pipe per il protocollo. Le tabelle di messaggi, intenti, workflow, outbox e autorizzazioni
  si confrontano prima, durante e dopo, con un effetto estraneo già presente.
- Il predicato di quiescenza richiede la copertura di ogni ingresso e osservazioni complete.
  Il solo errore terminale modellato è quello del producer con causa verificata e uscita 2.
  Un PID nullo, da solo, è insufficiente. Mancanza di controllo, job, lock, figli,
  invocazioni in attesa, attività del cgroup o scadenza fermano la qualifica.
- Nel banco gli hook del core WordPress bloccano recupero, worker cron, acquisizione e
  salvataggio dei moduli interessati. Il controllo esclusivo è associato a processo,
  invocazione e piano. Prima si chiudono i nuovi ingressi, poi si attende il rilascio
  delle richieste già ammesse. La perdita del titolare mantiene la chiusura. Nello stato
  finale si riapre il solo filtro di presentazione dei moduli. Restano esclusi l'invio,
  i worker ordinari, lo scarico delle code e la cancellazione. Durata invariata di 365 giorni.
- Il vincolo segue la ricevuta e la busta canonica immutabile. Il filtro dei due
  pianificatori precede i limiti di selezione. Iscrizione esplicita, preparazione,
  riesame dell'origine e outbox verificano nuovamente la provenienza. Si confrontano
  due regole attivate in momenti distinti su copie indipendenti, con una seconda origine
  WP4 per lo stesso contatto e la risoluzione senza sovrascrittura.

## Riproduzione

Dalla radice del checkout con gli strumenti già presenti:

```sh
python3 -B tests/wp19/test_control.py -v
php tests/wp19/cases.php
python3 -B tests/wp19/bench.py
```

La CI esegue predicati, mapping, hook e processi concorrenti con il core WordPress
fissato dal job VNX-02. Il banco locale richiede le quattro immagini già presenti
identificate in bench.py. Verifica engine locale, impronte, basi temporanee e assenza
di interfacce esterne. Il codice CRM è quello del checkout montato in sola lettura
sul runtime di prova. Il gateway HTTP riceve richieste firmate in memoria via pipe.
L'immagine di supporto non è una build del candidato da rilasciare.

Senza archivio il test dei job usa contatori. Per la prova completa aggiungere
`--wpforms-archive` con il percorso locale autorizzato dell'archivio privato corrispondente
all'impronta in bench.py. Non copiarlo nel progetto. La composizione usa i metodi WPForms
di processo, modulo, task e builder, le funzioni Action Scheduler e wp-cron.php del core.
Il deposito delle opzioni, il backend del pianificatore, le dipendenze del modulo, i
transient e l'uscita verso l'utente sono sostituiti. Il controllo positivo legge solo
conteggi su righe MySQL di 364 e 366 giorni. Nessun ID raggiunge una funzione di cancellazione.
Il confronto dei quattro sorgenti pertinenti non certifica l'intero pacchetto commerciale.

## Limiti che impediscono il recupero

Il rientro provato è privato, senza scrittori né spedizioni, con il lettore compatibile
e le evidenze intatte. La ripresa richiede lo stesso candidato. Dopo le prime proiezioni
il vecchio codice con scrittori attivi non è un'opzione di ritorno. I ripristini su nuove
basi disconnesse riguardano solo dati sintetici. Nessun ripristino distruttivo.

La barriera coordina i processi del banco. Non è installata su PHP, sulle unità reali
o sui loro launcher. La copertura dei percorsi manuali è limitata a quelli vincolati
al controllore. Servono ancora prove sul perimetro effettivo di ciascun ingresso e
delle versioni installate, inclusa la distinzione tra wrapper corrente e correttivo.
Non assumere quiescenza remota. Non esiste un piano operativo implicito per applicare
il DDL, cambiare la configurazione, recuperare il lotto o riattivare la retention.

## PR277 · base privata di prova del 28 dicembre

Il job PR140 costruisce C dal commit della PR e R dalla base Git
`03a721667efddb65cce2a9f37f80b37be018642f`. La prova storica PR264 resta
**non eseguita per archivio indisponibile**. Il lettore `archive` rimane legato ai pin
storici. Il percorso `alternative` richiede il contratto distinto
`CI_ALTERNATIVE_SOURCE_BUILD_GATE_A` e la ricevuta dello stesso tentativo. Il vecchio
esito negativo rimane valido per i suoi byte.

| Oggetto | Necessità | Verifica |
|---|---|---|
| Workflow PR140 e `scripts/pr140/build-gate-a.sh` | Costruire sul runner e conservare la coppia | Checkout esatto, audit delle due composizioni, archivi e ricevute locali prima del caricamento, rilettura delle immagini |
| `scripts/pr140/gate_a.py`, `tests/wp19/private-return-inputs.json` | Separare l’inventario statico dai comandi e verificarne l’impronta. Limitare la derivazione a nove file | Oggetti Git fissati, intero diff e tree R `26d6d3b4ba5a1de8e1b726fd22bb524652ff7682`, distinta dei livelli e delle configurazioni |
| `scripts/pr140/qualify-release.sh` | Mantenere il collaudo R05 e aggiungere i due cicli sulla coppia privata | Regressioni PR140 invariate, continuità con sessioni vive, poi banco WP19 separato |
| `scripts/calendar-perimeter/qualify-return.sh`, `tests/personal-calendar/return-state.ts` | Sostituire il solo confronto fisico con l'archivio scaduto | Distinzione delle ricevute, stessa identità di DB, cookie, ruoli, segreti sintetici, documenti e dinieghi durante il ritorno |
| `tests/wp19/bench.py`, `tests/wp19/loopback.mjs` | Rendere osservabili le pause del consumer | Disconnessione, inventario completo di tabelle e sequenze, inclusi i controlli separati sulle 86 tabelle, ripristini su destinazioni nuove |
| `tests/wp19/return_ci.py` | Verificare a 0, 5 e 24 proiezioni | Nove istanze, confronto prima e dopo ciascun passaggio, rifiuto delle scritture, ripresa 5+19+0, nessun invio o accodamento del lotto |
| `tests/wp19/test_gate_a.py` | Arrestare prima degli effetti in caso di incertezza | Provenienza incompleta, archivio errato, rimozione di guardie, istanze scambiate, blocchi o risposta di arresto persa |

La derivazione riusa il lock con le sei correzioni semver e cinque componenti
esatti del candidato. `lead-event-contract` riconosce la provenienza, `privacy-evidence`
preserva la mancata raccolta del consenso, `business-event-backbone` e
`lead-duplicate-resolution` mantengono le protezioni sugli effetti e
`journal.ts` legge il piano vincolato e le ricevute. Solo R modifica in memoria
di build `middleware.ts` e `instrumentation.ts` per limitare le rotte e richiedere
la modalità privata, il registro sessioni, il ruolo PostgreSQL di lettura e
transazioni di sola lettura. Nel solo layout di R, `src/app/layout.tsx`,
vengono sospesi conteggio e aggiornamento periodico delle notifiche. Il conteggio
ordinario richiede un blocco `FOR SHARE` incompatibile con la sola lettura
(SQLSTATE 25006). Sessioni, autorizzazioni e blocchi del CRM restano intatti.
Il collaudo esige il segno distintivo di questa vista soltanto in R e verifica
il rifiuto anche del blocco diretto. I documenti sono montati in sola lettura. I lettori Drive
e le regole su assegnazioni, contratti e originali restano quelli della base.

Il banco WP19 riceve le 79 migrazioni intatte più la sola proposta isolata con
SHA-256 `471f21cf6f4c1b4921b8462bab33755e96543adc4c07e32cb51a018d9283f522`.
La CI usa il connettore su dipendenze simulate. Il pacchetto commerciale WPForms
resta fuori dalla CI. Le prove precedenti su componenti invariati vanno citate
separatamente con impronte e limiti. In caso di errore il banco resta isolato,
senza ripresa automatica. L'arresto richiede sia la risposta con l'identificativo
completo dell'istanza sia la rilettura di processo terminato e PID zero.
Con risposta persa o inattesa il controllore non ripete l'arresto. Se la prova
fallisce durante una pausa verificata, il solo processo sintetico sospeso riceve
`ABORT` e la chiusura del canale prima di essere sbloccato per terminare.
Il banco richiede l'esito di annullamento e non invia `CONTINUE`. I limiti
temporali restano invariati. Il sigillo del build precede il collaudo e non lo certifica.
Il Gate B resta chiuso anche in caso di esito positivo.
