# WP19 · Qualifica isolata del lotto finito

## Limite dell'ammissione

Il connettore continuo ammette il modulo 4. Il 6 resta escluso. L'inventario pubblicato
[4, 6, 19] è un controllo separato. Non esiste un ingresso automatico per il 19.
La bozza aggiunge un adattatore usabile solo da riga di comando su un'origine sintetica
riservata e prove isolate. Nessun caricamento del codice tramite plugin, cron, route,
unità o launcher. Restano invariati pacchetto 1.4.0, schema, ruoli e consumer ordinario.

**Il profilo a 17 campi si ferma prima della coda.** Il 18 attesta la presa visione
dell'informativa. La specifica VNX-02 e il contratto CRM richiedono anche un campo distinto
per la decisione marketing. Una risposta assente non consente di produrre né GRANTED né
DENIED. Anche con i dati completi si devono validare versione dell'informativa, riferimenti
e valori accettati. Il campo 9019 esiste soltanto nel caso sintetico positivo.
Non aggiungerlo alle richieste storiche. Qualsiasi supporto del caso «non raccolto»
richiede una decisione sul contratto applicativo e un nuovo riesame.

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
| 9019 | ipotesi artificiale con rifiuto esplicito, solo per esercitare i passaggi successivi |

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
  salvataggio dei moduli interessati. Il doppio della procedura nativa copre pianificazione,
  registrazione tardiva e chiamata diretta a process tramite il filtro degli argomenti.
  La durata di 365 giorni è invariata. Nessun aggiornamento del marcatore di retention.

## Riproduzione

Dalla radice del checkout con gli strumenti già presenti:

```sh
python3 -B tests/wp19/test_control.py -v
php tests/wp19/cases.php
python3 -B tests/wp19/bench.py
```

La CI esegue i predicati, il mapping e gli hook in WordPress con la stessa immagine
fissata dal job VNX-02. Il banco completo richiede le quattro immagini locali identificate
in bench.py, senza pull o build. Verifica engine locale, impronte, schema 79 nel solo
storage temporaneo e assenza di interfacce esterne. Usa il gateway e il consumer
nell'immagine CRM, il connettore del checkout e il core WordPress. Non fornire dati,
configurazioni, volumi, indirizzi di servizi o chiavi dall'esterno.

## Limiti che impediscono il recupero

La prova locale non attesta il blocco globale delle richieste già partite, la neutralizzazione
di accessi PHP manuali, l'esecuzione di WPForms Pro completo o l'assenza di cancellazioni
alla riapertura. Il wrapper installato e quello del ramo principale sono distinti.
Il banco non installa nessuno dei due. Nessun passaggio al lotto reale senza evidenza
sulla decisione marketing, verifica delle identità, blocco di tutti gli ingressi concorrenti
e della retention, journal durevole e rientro verificato prima e dopo effetti parziali.
Mantenere ricevute, originali, sessioni e deduplicazione. Nessun ripristino distruttivo.
