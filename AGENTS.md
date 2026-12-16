# GateVM

Cancello delle chiavi di deploy della VM Oracle in comune a BoatRadar, FreeWay, QuantTradingSystem e DriveNow.
Cosa fa, cosa c'è sulla VM e come si installa: `README.it.md` (italiano) e `README.md` (inglese, principale: vanno tenuti allineati). Lavora su `main_claude` salvo indicazione diversa;
`main` e `main_claude` restano allineati.

## Regole

- È codice di sicurezza: ogni modifica a `cancello.py`, `deploy.sh`, `cancello.sh` o `aggiungi-chiave.sh` va con un test
  in `test/cancello.test.js` e con una revisione indipendente del diff prima di chiudere.
- Nessun segreto in questa repo (è pubblica): solo chiavi pubbliche negli esempi, mai private.
- I segreti li cerca `scripts/controlla_segreti.py` (copia identica in tutte le repo di lorenzomp7, workflow «Segreti»;
  controlla anche se stesso): nei test i campioni di chiavi si costruiscono con concatenazioni, mai interi nel sorgente.
- Nemmeno l'indirizzo della VM, né l'IP né il dominio sslip.io con i trattini: nei `.conf` va `@DOMINIO@`
  (lo controlla un test).
- Una modifica qui non arriva sulla VM da sola: va detto all'utente che deve rilanciare l'installazione con la sua
  chiave personale (comando in `README.it.md`, «Installare o aggiornare»; in inglese «Install or update» di `README.md`). Non aggiungere workflow che installano sulla VM.
- Un progetto nuovo: un file in `progetti/` e i passi di `README.it.md`, «Aggiungere un progetto» (in inglese «Add a project»).

## Verifica

| Scopo | Comando |
|---|---|
| Sintassi | `for f in *.sh; do bash -n "$f"; done; python3 -m py_compile cancello.py scripts/controlla_segreti.py` |
| Segreti | `python3 scripts/controlla_segreti.py` |
| **Verifica standard** | `npm test` |
