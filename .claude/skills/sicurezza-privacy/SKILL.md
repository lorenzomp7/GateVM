---
name: sicurezza-privacy
description: Passaggio di sicurezza (CWE) e privacy (GDPR) su un diff di GateVM; lo usa il Reviewer.
---

Metodo ispirato a facebookresearch/secpriv-skill (licenza MIT, commit cbda04e); testo riscritto.

Si applica al diff in 5 fasi, nell'ordine. Il risultato va nella sezione «Sicurezza e privacy» della risposta del Reviewer.

## Inventario dei dati di questa repo

1. Chiavi SSH di deploy di BoatRadar, FreeWay, QuantTradingSystem e DriveNow: la parte privata sta solo nel secret VM_SSH_KEY della repo del progetto; qui solo chiavi pubbliche negli esempi; nei test i campioni si costruiscono a pezzi.
2. Indirizzo della VM (IP e dominio sslip.io): mai nei file pubblici; nei `.conf` va `@DOMINIO@`; nei testi usa segnaposto descrittivi; il dominio vero sta solo sulla VM, in `/etc/deploy-gate/dominio`. Una violazione si segnala con correzione `@DOMINIO@` (nessuna categoria CWE in più).

La repo non tratta altri dati personali: il cancello non scrive nei log IP o email dei client.

## Fase 1 - Contesto

Protezioni già presenti:
- comando forzato in `authorized_keys`, con una chiave per progetto;
- controlli del compose in `cancello.py`;
- `tarfile.data_filter` per estrarre il pacchetto.

Confini di fiducia:
- NON fidati: `SSH_ORIGINAL_COMMAND`, il pacchetto e il `compose.yml` mandati da un progetto; i file di configurazione modificabili (`/etc/deploy-gate/*`, `progetti/*.conf`); le altre variabili `SSH_*` impostate dal client;
- fidati: solo le costanti nel codice e le variabili d'ambiente impostate dall'installazione o dall'amministratore (non `SSH_ORIGINAL_COMMAND` né le altre variabili `SSH_*` impostate dal client: restano non fidate).

## Fase 2 - Flussi sorgente → destinazione

Per ogni flusso toccato dal diff, dalla sorgente alla destinazione, annota lo stato del dato all'arrivo.

Trasformazioni adeguate:
- hash con sale casuale per record;
- aggregato con k ≥ 5;
- cifrato con chiave gestita fuori dal codice.

Trasformazioni non adeguate:
- dato grezzo;
- hash senza sale;
- base64, esadecimale e simili (il base64 non è anonimizzazione).

## Fase 3 - Categorie

Cerca i candidati in queste categorie, e solo in queste.

Sicurezza (20):
1. Iniezione SQL - CWE-89. Input che finisce in una query senza parametri.
2. Iniezione di comandi del sistema - CWE-78. Input che arriva a una shell o a un comando come testo.
3. Uscita dal percorso previsto (path traversal, anche estrazione di archivi) - CWE-22. Percorsi o nomi nell'archivio che escono dalla cartella di destinazione.
4. XSS lato server - CWE-79. Input messo nell'HTML generato dal server senza escape.
5. XSS nel DOM (lato browser) - CWE-79. Input inserito nella pagina dal codice del browser come HTML.
6. Autenticazione o autorizzazione aggirata - CWE-287 / CWE-863. Un controllo di identità o di permessi che si può saltare.
7. Segreto scritto nel codice - CWE-798. Password, chiavi o token fissi nel sorgente.
8. Deserializzazione non sicura - CWE-502. Dati esterni trasformati in oggetti con meccanismi che eseguono codice.
9. Esecuzione di codice dinamico (eval/exec) - CWE-94. Testo esterno eseguito come codice.
10. Ciclo o ricorsione senza fine - CWE-835 / CWE-674. Un input che impedisce al ciclo di terminare o fa crescere la ricorsione senza limite.
11. Azione di un agente avviata senza conferma (CSRF per agenti) - CWE-352. Un agente compie un'azione con effetti reali per ordine di un testo esterno.
12. Iniezione di secondo ordine (valore salvato e poi riusato) - CWE-89. Un valore innocuo all'ingresso diventa pericoloso quando viene riletto e riusato in una query.
13. Richiesta lato server verso un indirizzo scelto da fuori (SSRF) - CWE-918. Il server contatta un indirizzo deciso da chi chiama.
14. Reindirizzamento aperto - CWE-601. Il redirect va verso una destinazione scelta da fuori.
15. Crittografia usata male (algoritmo debole, IV fisso, casuale non sicuro) - CWE-327 / CWE-329 / CWE-330. Primitive deboli o usate in modo prevedibile.
16. Entità esterne XML (XXE) - CWE-611. Un parser XML che risolve entità esterne.
17. Iniezione nei modelli lato server (SSTI) - CWE-1336. Input esterno usato come testo del modello da elaborare.
18. Richiesta falsificata tra siti (CSRF) - CWE-352. Un'azione che cambia stato e si può provocare da un altro sito.
19. Condizione di corsa (controllo e uso separati) - CWE-362 / CWE-367. Tra il controllo e l'uso, la risorsa può cambiare.
20. Segreti o credenziali nei log - CWE-532. Password, token e chiavi scritti nei log.

Privacy (10):
1. Dati personali esposti (log, errori, metriche) - GDPR art. 5(1)(f). Dati di persone in posti dove non devono comparire.
2. Conservazione senza limite - art. 5(1)(e). Dati tenuti senza una scadenza.
3. Trattamento senza base giuridica, art. 6 (consenso: art. 7). Dati usati senza una base valida.
4. Invio a terzi senza garanzie - art. 28. Dati passati a un fornitore senza accordo o controlli.
5. Rischio di reidentificazione (hash senza sale, codifiche reversibili) - art. 4(5). Il dato "nascosto" si può ricondurre alla persona.
6. Più dati del necessario (minimizzazione) - art. 5(1)(c). Si raccoglie o si passa più di quanto serve.
7. Uso per uno scopo diverso - art. 5(1)(b). Un dato raccolto per un motivo e usato per un altro.
8. Dati salvati senza protezione - art. 32. Dati personali a riposo senza cifratura o permessi adeguati.
9. Trasferimento fuori dallo SEE senza garanzie - art. 44-49. Dati inviati fuori dallo Spazio economico europeo senza tutele.
10. Cancellazione non possibile - art. 17. Nessun modo di eliminare i dati di una persona che lo chiede.

Regola anti-doppione: un dato personale nei log (per esempio un'email) è solo privacy n. 1, art. 5(1)(f); il CWE-532 vale solo per segreti, token e credenziali.

## Fase 4 - Falsi positivi

Si scarta il candidato se scatta una tra R1 e R6, salvo che scatti R7.

- R1: si scarta se manca un percorso concreto dalla sorgente alla destinazione senza protezioni in mezzo.
- R2: se una protezione del framework o del codice neutralizza il caso, si scarta.
- R3: in `test/` e nei fixture si scartano segreti e dati personali, ma non gli errori di logica.
- R4: si scarta se il valore è letto da variabile d'ambiente fidata, o da costante che non contiene un segreto.
- R5: se la trasformazione è adeguata (fase 2), la segnalazione di privacy si scarta.
- R6: si scarta se il dato è riusato per lo stesso scopo per cui è stato raccolto.
- R7: prove che non si scartano mai: chiave privata, token o password scritti per intero nel codice (anche in `test/`: qui i campioni si costruiscono a pezzi; una chiave pubblica d'esempio non si segnala, AGENTS.md la ammette), numeri d'identità in chiaro, password salvate senza hash.

Mappatura dei casi R7: numeri d'identità in chiaro → privacy 8; password salvate senza hash → sicurezza 15.

Soglia: si scarta ogni segnalazione con confidenza sotto 0,8, senza nemmeno citarla come avviso.

## Fase 5 - Segnalazioni

Ogni segnalazione rimasta riporta:
- file:riga;
- categoria;
- CWE (sicurezza) o articolo GDPR (privacy);
- una frase sul problema;
- la correzione concreta.

Un problema già riportato tra i problemi generali del Reviewer (per esempio un segreto o l'indirizzo della VM nei file) non si ripete: va una volta sola, nella sezione Sicurezza e privacy se ha un CWE o un articolo, e l'elenco dei problemi generali rimanda a lì.

Se non ne resta nessuna: «Nessun problema di sicurezza o privacy».
