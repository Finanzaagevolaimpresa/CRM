# Correzione del blocco CI rilevato durante Contratti

La prima CI della PR274, commit `b3ff3eb8be908f1ab93d4548b89015ff7763675c`, ha fermato la qualifica dell'inventario sul matcher già presente nella base. L'audit npm di riscontro ha identificato `GHSA-3924-r96c-gp9w`, severità bassa, relativo a `minimatch` 11.0.6–11.0.9. Il [bollettino del manutentore](https://github.com/isaacs/minimatch/security/advisories/GHSA-3924-r96c-gp9w) indica 11.0.10 come versione corretta; la [correzione originale](https://github.com/isaacs/minimatch/commit/1c1198638b1df8fa0d688b55380bbfbe59fee908) impedisce alle opzioni di modificare il prototipo della copia usata nella cache.

Il candidato aggiorna esclusivamente il pin già esistente da 11.0.8 a 11.0.10, insieme ai contratti di compatibilità che lo verificano. Mantiene `glob` 14.0.6, le soglie di audit e tutte le prove negative precedenti. Una nuova regressione riproduce il risultato errato su 11.0.8: una chiamata con opzioni `__proto__` altera il risultato di una successiva chiamata ordinaria. La versione corretta deve mantenere la distinzione tra maiuscole e minuscole della seconda chiamata e consentire l'opzione esplicita `nocase`.

Il job storico di diagnosi email ha inoltre caricato il client Prisma senza i tipi generati. Il workflow ora esegue esplicitamente il comando di generazione già previsto dal repository prima delle prove: nessun modello o SQL cambia. Entrambe le correzioni sono sullo stesso ramo isolato per completare la CI del candidato; non modificano la produzione o i trasporti reali.

La consegna conserva separatamente il risultato negativo originario, la prova con il pacchetto aggiornato e la CI della testa finale. Il rapporto del 2 dicembre resta storico e invariato.
