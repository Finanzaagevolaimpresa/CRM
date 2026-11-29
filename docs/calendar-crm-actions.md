# Calendari: consultazione Google e azioni CRM locali

Il chiarimento di Antonio del 29 novembre 2026 limita questa prosecuzione al CRM FAI e ai banchi isolati. GoHighLevel e LeadConnector sono esclusi: nessuna consultazione, navigazione, API, configurazione o scrittura diretta/indiretta sui servizi. Non serve un accesso a quei servizi per qualificare questo candidato.

Gli eventi Google del titolare pilota si aprono nel CRM con descrizione, partecipanti, promemoria, Meet, copia e collegamento originale. La griglia distingue appuntamenti CRM, eventi Google e occupazioni anonime. I link esterni sono collegamenti espliciti senza prefetch: nessun contenuto remoto viene incorporato. Il banco ne verifica destinazione e copia senza leggere le fonti esterne.

Un appuntamento CRM visibile offre «Apri appuntamento», copia dei dettagli e del link alla scheda. «Modifica appuntamento» e «Annulla appuntamento» sono disponibili soltanto quando il calendario è LOCAL, non contiene riferimenti o credenziali Google e l'appuntamento ha syncState LOCAL senza ID/etag esterni. Il server ricontrolla questi vincoli nella stessa transazione del comando: nascondere un pulsante non costituisce la protezione.

La modifica aggiorna ora di Roma e durata dello stesso appuntamento. Riusa autorizzazioni correnti sulla scheda, sessione registrata, fasce, blocco del calendario, sovrapposizioni, versioni e audit. L'annullamento richiede una conferma esplicita, libera lo slot locale e conserva l'evento nella cronologia. Non viene eliminata una scheda, duplicata una prenotazione o riaperto un appuntamento chiuso. Il replay dello stesso esito non incrementa la versione né crea altri eventi.

Il nuovo comando non costruisce adapter provider e non invoca la sincronizzazione Google. I flussi già esistenti nelle schede restano invariati. Un appuntamento con collegamento esterno resta consultabile: non si promette di poterlo modificare senza effetti su altri sistemi. La copia dei dettagli è distinta dalla duplicazione di un appuntamento, non introdotta qui.

Admin e Setter conservano la selezione dei referenti e la sola disponibilità Google anonima. I dettagli CRM e le azioni seguono i permessi della relativa scheda; il Tecnico non acquisisce accesso alle schede Lead. Il collegamento Google rimane limitato al pilota esistente.

## Qualifica

- `local-calendar.test.ts`: rifiuto di stati e riferimenti esterni residui.
- `local-calendar-db.test.ts`: spostamento, annullamento, replay, conflitti concorrenti, slot occupato, DST, sessioni revocate/scadute, dinieghi di ruolo/scheda, residui Google e mancata creazione. Database effimero con sentinella; HTTP vietato.
- Workflow `Commercial calendar agenda`: build effettiva, precedenti scenari Google/ruoli/Ufficio Tecnico e scenario browser aggiunto per modifica/annullamento locale, clipboard, tastiera, mobile, conferma e chiamata diretta negata su appuntamento collegato. Il simulatore ammette solo letture Google sintetiche e nega ogni altra uscita.

Nessuna migrazione, scope, credenziale, provider, worker o configurazione nuova. La PR rimane in bozza: il candidato isolato non è un rilascio e non autorizza operazioni reali. Il precedente PASS di consultazione non copre automaticamente questo nuovo diff. Per ritirare il candidato prima del rilascio non servono operazioni produttive.
