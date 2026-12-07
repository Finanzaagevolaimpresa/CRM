# Correzione del blocco CI della PR275

La CI del candidato `dbc0f1892f53165a1bf8fce7ecc59cb2cb9409ce` ha respinto l'inventario nel workflow [Tooling removal compatibility, esecuzione 47806691198](https://github.com/Finanzaagevolaimpresa/CRM/actions/runs/47806691198). L'audit npm di riscontro identifica `GHSA-3924-r96c-gp9w` nel pin `minimatch` 11.0.8 già presente nella base. Il [bollettino ufficiale](https://github.com/isaacs/minimatch/security/advisories/GHSA-3924-r96c-gp9w) indica 11.0.10 come versione corretta.

Si riusa la sola correzione di tooling già qualificata nel candidato PR274 `b94381f67ef914ba1fa2042f2e6ed2aaeaf67780`: pin e lock 11.0.10, contratti del matcher e regressione della cache. Le modifiche Contratti restano separate. Il controllo OSV, le soglie, le prove negative e `glob` 14.0.6 restano invariati. La CI viene rieseguita sulla nuova testa effettiva della PR275.

Nessuna modifica a configurazione produttiva, schema, ruoli o integrazioni. Il ripristino del candidato si effettua tramite revert della PR nel normale flusso di rilascio, senza ripristinare il database.
