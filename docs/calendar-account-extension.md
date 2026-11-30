# Agenda personale e collegamenti Google nominativi

Mandato FAI-CRM-ESTENSIONE-CALENDARI-20261130-R01, versione 1. Base PR268, commit `baed0423a8a88df3304774e31b0c5909d8515e76`, schema 78. Questa consegna prepara codice e prove isolate: non attiva persone, provider o consensi reali e non comprende merge o rilascio.

## Permessi effettivi

L'agenda personale e l'editor delle proprie fasce richiedono un'identità CRM attiva con un ruolo operativo riconosciuto. Non richiedono `lead.read`. La lettura delle schede continua a verificare separatamente ruolo, permessi correnti e visibilità del singolo record; le azioni richiedono anche `lead.write` e i controlli del comando appuntamento esistente.

| Ruolo CRM | Agenda e fasce proprie | Selezione altri referenti | Dettagli Google propri | Schede e azioni Lead |
| --- | --- | --- | --- | --- |
| admin | Sì | Sì, con `lead.read` e fuori perimetro tecnico | Solo se nominato e con consenso personale | Permessi e visibilità esistenti |
| direzione | Sì | No | Solo se nominato e con consenso personale | Permessi e visibilità esistenti |
| commerciale | Sì | No; eccezione Setter nominata | Solo se nominato e con consenso personale | Permessi e visibilità esistenti |
| consulente | Sì | No | Solo se nominato e con consenso personale | Perimetro tecnico: nessuna estensione Lead |
| backoffice | Sì | No | Solo se nominato e con consenso personale | Perimetro tecnico: nessuna estensione Lead |
| amministrazione | Sì | No | Solo se nominato e con consenso personale | Permessi e visibilità esistenti |
| revisore | Sì | No | Solo se nominato e con consenso personale | Permessi e visibilità esistenti |
| collaboratore_limitato | Sì | No | Solo se nominato e con consenso personale | Permessi e visibilità esistenti |

La Setter non è un nuovo ruolo: è la singola identità `CALENDAR_SETTER_USER_ID`, commerciale attiva con `lead.read`, non tecnica. Admin e Setter vedono gli altri calendari CRM secondo i permessi già acquisiti, le fasce e gli intervalli Google anonimi. Per gli eventi Google altrui non ricevono titoli, descrizioni, invitati, identificativi, Meet o link origine, neppure nei payload RSC. I dettagli Google propri non concedono accesso a una scheda Lead. Profili inattivi/eliminati sono esclusi e le sessioni sono ricontrollate dal registro.

## Consenso e consultazione Google

La nuova variabile server `GOOGLE_CALENDAR_READONLY_USER_IDS` è un array JSON di ID CRM stabili, distinti, massimo 500. Assente o `[]` non abilita altri utenti. Formato malformato, ID duplicati o inclusione del pilota disabilitano la configurazione. Restano necessari i gate e la custodia Calendar esistenti. Nessun valore reale viene introdotto in questa PR. La futura scelta nominativa e l'attivazione richiedono il mandato dedicato di Antonio.

Pulsante, avvio OAuth, callback prima dello scambio e prima della persistenza, e accesso alle credenziali applicano la stessa ammissione nominativa. Il callback PR265 e il cookie generale SameSite=Strict restano invariati. State e PKCE restano legati a persona e sessione, scadono dopo dieci minuti e sono consumati prima dello scambio. Non si ritenta un codice dall'esito incerto.

I nuovi consensi richiedono esattamente:

- `openid`: verifica dell'identità Google tramite `sub`;
- `calendar.events.owned.readonly`: dettagli degli eventi del calendario posseduto;
- `calendar.freebusy`: disponibilità personale;
- `calendar.calendarlist.readonly`: identificazione e verifica del calendario primario posseduto.

Sono esclusi scope di modifica. Il callback rifiuta anche un consenso che restituisce scope aggiuntivi di scrittura. La lettura riguarda il solo calendario primario con `accessRole=owner`. Riferimenti: [scope Calendar](https://developers.google.com/workspace/calendar/api/auth), [freeBusy](https://developers.google.com/workspace/calendar/api/v3/reference/freebusy/query), [calendarList.get](https://developers.google.com/workspace/calendar/api/v3/reference/calendarList/get), [events.list](https://developers.google.com/workspace/calendar/api/v3/reference/events/list).

Una transazione serializzabile e un lock comune impediscono che la stessa identità Google sia associata a due persone CRM, anche con callback concorrenti. Un'identità già associata non cambia silenziosamente e resta riservata al titolare dopo la disconnessione. I token restano cifrati e vincolati al titolare sul server. L'audit conserva attore, data, scope, modalità e digest dell'identità; non include token, codici OAuth, state o dettagli degli eventi.

I nuovi calendari usano `GOOGLE_READ_ONLY`, valore della colonna testuale già presente. Nessuna migrazione. L'adapter rifiuta la sincronizzazione prima di qualsiasi chiamata e ammette soltanto GET e POST `/freeBusy`. Non genera eventi, invitati, duplicazioni o scritture Google. Gli appuntamenti CRM restano `LOCAL`, anche se erano già presenti prima del consenso. Modifica e annullamento locali conservano ID, versioni, cronologia, permessi Lead e controllo delle sovrapposizioni. Per prenotare/spostare si controlla anche Google libero/occupato; nessun evento Google viene escluso come se fosse l'appuntamento locale.

## Revoca e indisponibilità

Assenza di consenso, identità disabilitata, rimozione dall'elenco nominativo, credenziale incoerente o revoca impediscono le letture. Un errore non equivale a una fascia libera. Un 401/403 o refresh rifiutato mostra collegamento da rinnovare senza payload del provider. La nuova acquisizione richiede un nuovo consenso personale. In caso di sola indisponibilità dei dettagli si può conservare il libero/occupato anonimo verificato; in caso di revoca si nascondono entrambi.

“Scollega il mio Google Calendar dal CRM” agisce soltanto sul titolare autenticato di un nuovo collegamento in consultazione. Elimina localmente il materiale cifrato dei token, incrementa la versione, consuma i tentativi OAuth ancora aperti e registra `DISCONNECTED`. Non chiama Google, non revoca l'accesso di altre applicazioni e non cancella appuntamenti o l'associazione dell'identità. Il callback di un consenso iniziato prima della disconnessione non può ripristinarla. Il successivo consenso esplicito deve appartenere alla stessa identità.

Le letture ricontrollano proprietario e versione prima e dopo la risposta; la pagina ricontrolla anche la sessione e i diritti del consultante prima di restituire i dettagli. Non esiste una cache persistente di eventi Google da ripulire. Il browser già aperto non è un canale push: il cambio di stato è rilevato alla richiesta successiva. Dopo disconnessione le consultazioni CRM e l'annullamento locale restano disponibili; nuove prenotazioni o spostamenti attendono la verifica della disponibilità tramite un nuovo consenso, evitando di interpretare Google come libero.

Il pilota `GOOGLE_CALENDAR_PILOT_USER_ID` conserva ammissione, scope, token e percorso di sincronizzazione precedenti. Non viene convertito automaticamente. Appuntamenti con esiti esterni preesistenti impediscono la conversione di un altro calendario al nuovo modo: occorre prima una riconciliazione autorizzata separata.

## Qualifica e rientro

Le prove usano soltanto fixture sintetiche, database con sentinel e Google simulato. `calendar-extension.test.ts` copre ammissione degli otto ruoli, configurazione chiusa, scope e blocco delle scritture. `calendar-extension-db.test.ts` verifica due titolari, binding di sessione, replay, scadenza, dinieghi, identità duplicata concorrente, revoca, disconnessione durante callback/lettura, rientro tramite nuovo consenso e appuntamenti locali. Restano le regressioni del pilota e dei comandi locali.

Il workflow **Commercial calendar agenda**, sull'esatto SHA della PR, prova il vero server, nove scenari browser (Edge nel banco Windows, Chromium in CI), i ruoli effettivi, payload anonimi, dettagli e copia personali, eventi CRM locali, settimana vuota, errore/revoca, mobile/tastiera, assegnazioni e Ufficio Tecnico. Il simulatore rifiuta tutte le richieste esterne non previste e tutte le scritture evento. Gli altri workflow conservano il callback cross-site, WordPress, permessi, schema e build canonica. La griglia PR268 (120 px/ora e riquadri brevi non tagliati) non cambia.

Il candidato può essere scartato senza alcun rientro produttivo: questa fase non cambia produzione, schema o configurazione. Prima di un futuro rilascio occorre riconfermare PR268/runtime, schema78 e salute, qualificare l'immagine esatta e il ciclo candidata → immagine precedente → candidata in isolamento con sessioni e dati conservati. Finché nessun nuovo collegamento è attivato e non esistono righe `GOOGLE_READ_ONLY`, il piano di rientro è applicativo alla baseline con configurazione precedente preservata, senza ripristino DB.

Dopo l'eventuale attivazione reale, un ritorno diretto a PR268 non è qualificato: quel codice non conosce `GOOGLE_READ_ONLY`. Prima di autorizzarlo servirà una versione compatibile con tale stato o una procedura di rientro specifica provata in isolamento. Non convertire i calendari in `LOCAL` o `GOOGLE`, non cancellare credenziali/associazioni e non ripristinare il database per aggirare questo limite. L'elenco nominativo vuoto interrompe le nuove letture Google e mantiene chiusi i nuovi spostamenti, ma da solo non rende compatibile la vecchia applicazione.

HighLevel e LeadConnector sono fuori perimetro. Non sono consultati né contattati; i link descrittivi eventualmente già presenti negli eventi non diventano sincronizzazioni o associazioni CRM. Contratti non fa parte di questa consegna.
