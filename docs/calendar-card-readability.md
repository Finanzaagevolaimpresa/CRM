# Riquadri dell’agenda più leggibili

La vista Giorno e la vista Settimana usano 120 pixel per ora anziché 60. I riquadri brevi hanno almeno 96 pixel di spazio, anziché 36, per mostrare ora e titolo. Le linee delle mezz’ore e le etichette dell’asse seguono la stessa scala.

L’altezza minima riguarda soltanto la rappresentazione: l’orario stampato resta quello dell’evento. Il calcolo delle colonne considera i rettangoli visualizzati per evitare che gli eventi brevi si coprano. Anche un evento alle 23:59 mantiene l’altezza minima; lo scorrimento dell’agenda include lo spazio necessario sotto l’ultima etichetta 24:00. I giorni del cambio d’ora conservano la lista ordinata già prevista.

Nessuna modifica a dati, permessi, sorgenti, collegamenti o azioni. I testi eccezionalmente lunghi mantengono lo scorrimento interno come protezione; i dettagli restano apribili. Non sono previsti migrazioni, configurazioni o accessi a provider per questa modifica.

## Verifica

- `tests/calendar-week.test.ts`: intervalli, sovrapposizioni e leggibilità a mezzanotte.
- `tests/calendar-agenda/agenda.spec.ts`: rettangoli brevi di 15 e 30 minuti e di un minuto a mezzanotte, contenuti interamente visibili nella griglia desktop, apertura da tastiera, viste Giorno/Settimana, mobile e permessi esistenti.
- Il workflow `Commercial calendar agenda` usa esclusivamente dati sintetici e provider simulato, conserva le prove dei ruoli e delle azioni locali CRM e produce le schermate del candidato.

Il rientro della modifica consiste nel ripristino della precedente versione applicativa secondo la procedura di rilascio; non richiede cambiamenti allo schema o ai dati.
