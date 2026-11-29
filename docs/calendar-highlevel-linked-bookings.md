# Prenotazioni Google e HighLevel: dipendenza della PR267

> Storico superato dal chiarimento diretto di Antonio del 29 novembre 2026: GoHighLevel e LeadConnector sono fuori perimetro, incluse lettura, browser, API e scritture indirette via sincronizzazione. Il percorso sotto è conservato come provenienza e **non è un piano da eseguire**. Il perimetro corrente è [Calendari CRM](calendar-crm-actions.md).

Antonio ha richiesto che modifica, duplicazione e cancellazione dal CRM restino coerenti anche con la prenotazione HighLevel. La sola consultazione di Google non soddisfa questo requisito.

## Evidenza acquisita e limite

Il 29 novembre 2026 Desktop Commander, Edge sull'ASUS e la sessione FAI già aperta hanno mostrato il calendario personale del referente pilota, collegamento Google e sincronizzazione predefinita unidirezionale selezionata. Il calendario è coerente con quello indicato nei link di prenotazione delle immagini fornite. Sono stati letti soltanto configurazione e controlli; Annulla ha chiuso il dialogo e la scheda CRM è stata ripristinata. Nessuna impostazione, prenotazione, contatto o invio è stato modificato.

La documentazione distingue l'importazione di eventi come occupazioni dall'importazione bidirezionale, che può creare contatti e attivare automazioni. Cambiare quella preferenza non è una correzione locale del CRM. Inoltre, le prenotazioni Services v2 con più servizi non supportano il ritorno delle modifiche esterne: vanno gestite in HighLevel. Il tipo e il comportamento della specifica prenotazione non sono stati qualificati con una mutazione reale. La preferenza osservata da sola non dimostra né esclude il ritorno di una modifica su una prenotazione già collegata. [Calendari collegati](https://help.gohighlevel.com/support/solutions/articles/155000002374-setting-up-linked-calendars-conflict-calendars), [Services v2](https://help.gohighlevel.com/support/solutions/articles/155000008437-third-party-calendar-sync-with-services-v2-).

Il repository non contiene un adapter per le prenotazioni HighLevel. Non sono stati aperti pannelli credenziali né acquisiti token. I link di descrizione non provano identità, permessi o corrispondenza tra un evento Google e una prenotazione.

## Percorso minimo da qualificare

1. Qualificare accesso API al sotto-account e al solo calendario pilota, con ambiente e prenotazione sintetici. Usare la custodia vigente; nessun segreto in repository o rapporto.
2. Leggere appuntamento, calendario, assegnatario, contatto e tipo dalla fonte HighLevel; dimostrare il collegamento stabile con l'evento Google. Non associare per titolo, nome, orario o solo link della descrizione.
3. Per una prenotazione HighLevel modificare la fonte autorevole e rileggere entrambi i sistemi. Per una prenotazione CRM conservare il comando esistente, autorizzazioni, versioni e controlli sugli slot. Un evento senza origine certa resta consultabile senza comandi distruttivi.
4. Distinguere annullamento da eliminazione e singola istanza da serie. Duplicare richiede una nuova prenotazione e un solo nuovo evento, senza riutilizzare identificativi, link di annullamento o invitati senza conferma.
5. Verificare notifiche e automazioni, conflitti concorrenti, ritardo di propagazione e risposta incerta. Prima di ritentare una scrittura riconciliare lo stato; nessuna doppia scrittura cieca sui due provider.

L'API HighLevel documenta lettura, creazione, aggiornamento ed eliminazione. L'aggiornamento richiede token del sotto-account e scope calendars/events.write; consente toNotify=false, ma gli effetti reali del percorso completo devono essere collaudati. Cambiare l'orario senza preservare esplicitamente lo stato può ripristinare lo stato predefinito. Non vanno disabilitate le verifiche di disponibilità. [API appuntamenti](https://marketplace.gohighlevel.com/docs/ghl/calendars/calendar-events/index.html), [Update Appointment](https://marketplace.gohighlevel.com/docs/ghl/calendars/edit-appointment/index.html).

## Stato e autorizzazione residua

La PR267 rimane in bozza e non attiva HighLevel. Sono disponibili griglia Giorno/Settimana, dettagli Google del solo titolare pilota, Meet, partecipanti, copia e accesso ai link presenti nella descrizione. Non contiene pulsanti di modifica, duplicazione o cancellazione che promettano una sincronizzazione non provata.

Serve un mandato circoscritto per qualificare/collegare l'accesso HighLevel necessario e un caso di prova autorizzato, con notifiche e automazioni controllate, prima delle operazioni sui provider. Anche il rilascio della PR267 richiede un mandato dedicato: il rilascio PR266 concluso non autorizza questo candidato. Nel frattempo l'alternativa minima è aprire la prenotazione nella fonte HighLevel dai collegamenti già forniti, senza presumere che una modifica fatta solo in Google aggiorni sempre HighLevel.

Il rapporto della delivery conserva la prova privata del solo pannello di sincronizzazione e il suo hash; repository e PR non contengono dati reali di appuntamenti, identificativi di calendari o recapiti.
