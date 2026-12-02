# GateVM

(Fino al 02/12/2026 la repo si chiamava VMGate: GitHub reindirizza ancora il vecchio indirizzo.)

Cancello delle chiavi di deploy della VM Oracle Cloud (Always Free, `89.168.24.182`) che ospita i backend dei progetti
di Lorenzo. Ogni progetto pubblica sulla VM con una chiave SSH sua (secret `VM_SSH_KEY` della sua repo), e la chiave può
pubblicare **solo quel progetto**: non apre una shell, non diventa amministratore, non tocca gli altri progetti.

Questa repo contiene il **sorgente**. Quello che lavora davvero è la copia installata sulla VM (sezione «Sulla VM»):
cambiare la repo non cambia la VM finché non si rilancia l'installazione con la chiave personale di Lorenzo. È voluto:
se il cancello si potesse aggiornare da GitHub, chi ha accesso a una repo potrebbe togliere i limiti a tutte le chiavi.

Fino al 02/12/2026 il codice stava nella cartella `vm/` di BoatRadar: spostato qui perché è in comune a tutti i progetti.

## Progetti

| Progetto | File | Indirizzo |
|---|---|---|
| BoatRadar | `progetti/boatradar.conf` | `boatradar.89-168-24-182.sslip.io` |
| FreeWay | `progetti/freeway.conf` | `freeway.89-168-24-182.sslip.io` |
| DressIt | `progetti/dressit.conf` | `dressit.89-168-24-182.sslip.io` |
| QuantTradingSystem | `progetti/quanttradingsystem.conf` | `quant.89-168-24-182.sslip.io` |
| DriveNow | `progetti/drivenow.conf` | `drivenow.89-168-24-182.sslip.io` |

Ogni repo ha il suo workflow «Deploy backend», che manda alla VM il pacchetto del progetto attraverso il cancello.

## Come funziona

In `~ubuntu/.ssh/authorized_keys` ogni chiave di progetto ha davanti
`restrict,command="/usr/local/sbin/deploy-gate <progetto>"`: niente shell, terminale o inoltri, solo `check` e `deploy`.

- `cancello.sh` (`/usr/local/sbin/deploy-gate`): accetta solo `check` («cancello: <progetto>») e `deploy`.
- `deploy.sh`: riceve il pacchetto (tar.gz) su stdin e lo pubblica con file della VM, mai con script del pacchetto.
  Estrae senza uscire dalla cartella (`cancello.py estrai`: niente percorsi assoluti, `..`, link, oltre 300 MB),
  mette la cartella al posto di `/opt/apps/<progetto>` (root, leggibile solo dal gruppo `cg-<progetto>`), legge
  `deploy/compose.yml` con `docker compose config` **come utente `cg-<progetto>`** (un `env_file` o un `extends`
  verso i file di un altro progetto non si legge), controlla il risultato e avvia **esattamente quello**, con i limiti
  del cancello (`cancello.py prepara`). Se qualcosa non va rimette la cartella e la configurazione di prima.
- Cosa rifiuta il controllo (elenco chiuso: una chiave nuova di compose va aggiunta a `cancello.py`): container
  privilegiati, `cap_add`, dispositivi, rete/processi/utenti della VM (`network_mode`, `pid`, `userns_mode`…), porte
  pubblicate (si passa solo da Caddy), cartelle della VM montate (`bind`, anche `docker.sock`), volumi e reti esterni o
  con il nome di un altro progetto, `ipam`, alias o indirizzi fissi sulla rete `web`, servizi sulla rete `web` con il
  nome di un altro progetto o `caddy`, `container_name` senza il prefisso del progetto, `build` fuori dalla cartella o
  che dà all'immagine il nome di un'altra (`image` deve iniziare con `<progetto>-`, niente `build.tags`), `mem_limit`
  oltre 3 GB, `ulimits`, etichette `com.docker.*`, segreti e config da file.
- Cosa aggiunge (`rinforza`): `cap_drop: [NET_RAW]` (niente ARP spoofing sulla rete `web`), `pids_limit: 1024`,
  `mem_limit` di 1 GB se manca, log ruotati (10 MB × 3).
- L'indirizzo HTTPS e il resto di Caddy vengono da `/etc/deploy-gate/<progetto>.conf` (`progetti/`), mai dal pacchetto;
  Caddy si ricarica solo se la configurazione resta valida. Un deploy alla volta su tutta la VM; registro in
  `/var/log/deploy-gate/<progetto>.log`; il deploy finisce anche se GitHub chiude la connessione a metà.
- `bootstrap.sh`: Docker, porte 80/443 nel firewall della VM, rete Docker `web` e Caddy condiviso. Lo esegue
  `deploy.sh` a ogni deploy (idempotente).
- `aggiungi-chiave.sh` (`/usr/local/sbin/deploy-gate-add-key`) autorizza la chiave di un progetto. Le chiavi senza
  limiti presenti alla prima installazione (quella di Lorenzo) sono registrate in `/etc/deploy-gate/admin-keys`: non si
  legano mai a un progetto e almeno una resta sempre senza limiti, così non si resta chiusi fuori dalla VM.

Limiti noti: i progetti condividono Docker, Caddy e la rete `web` (un container può chiamare le porte interne di un altro
progetto, come farebbe chiunque da Internet passando da Caddy); i build possono riempire il disco; la chiave dell'host
della VM è presa con `ssh-keyscan` a ogni deploy.

## Sulla VM

| Cosa | Dove |
|---|---|
| Cancello | `/usr/local/sbin/deploy-gate` |
| Aggiunta delle chiavi | `/usr/local/sbin/deploy-gate-add-key` |
| Script di supporto | `/usr/local/lib/deploy-gate/` (`deploy.sh`, `bootstrap.sh`, `cancello.py`) |
| Progetti ammessi | `/etc/deploy-gate/<progetto>.conf` |
| Chiavi di amministrazione | `/etc/deploy-gate/admin-keys` |
| Utenti senza accesso | `cg-<progetto>` |
| Progetti pubblicati | `/opt/apps/<progetto>` |
| Registri | `/var/log/deploy-gate/<progetto>.log` |

## Installare o aggiornare

Serve la chiave personale di Lorenzo (`ssh oracle` da PowerShell). Da PowerShell sul PC:

```powershell
ssh oracle "rm -rf /tmp/cancello && git clone -q --depth 1 https://github.com/lorenzomp7/GateVM /tmp/cancello && sudo bash /tmp/cancello/installa.sh"
```

Va rilanciato dopo ogni modifica di questa repo. Non tocca i progetti già pubblicati né le chiavi già autorizzate.
Togliere un file da `progetti/` non lo toglie dalla VM: va cancellato a mano da `/etc/deploy-gate/`.

## Aggiungere un progetto

1. Un file `progetti/<progetto>.conf` con `HOST`, `UPSTREAM` e `PREFIX` (come gli altri), poi i test.
2. Installazione aggiornata dalla VM (comando qui sopra).
3. Una chiave di deploy solo per quel progetto. Da PowerShell:
   ```powershell
   ssh-keygen -t ed25519 -f "$HOME\.ssh\<progetto>_deploy" -C "<progetto>-deploy"
   Get-Content "$HOME\.ssh\<progetto>_deploy.pub" | ssh oracle "sudo deploy-gate-add-key <progetto>"
   ```
   La chiave privata (`$HOME\.ssh\<progetto>_deploy`) va nel secret `VM_SSH_KEY` della repo del progetto.
4. Nella repo del progetto il workflow «Deploy backend» che manda il pacchetto con `ssh … deploy < pacchetto.tgz`
   (esempio: `.github/workflows/deploy-backend.yml` di BoatRadar).

## Prima installazione su una VM nuova

Con la chiave personale, lo stesso comando di «Installare o aggiornare». Poi, per ogni progetto, il punto 3 di
«Aggiungere un progetto». (Il 02/12/2026 la prima installazione l'aveva fatta il workflow «Cancello VM» di BoatRadar,
con la chiave di BoatRadar ancora senza limiti; non serve più ed è stato tolto.)

## Verifica

`npm test` (Node ≥ 22, Python 3 e bash; `docker compose` facoltativo: senza, due test si saltano). Gira anche in CI.
`test/fixtures/boatradar/deploy/compose.yml` è una copia di quello di BoatRadar: se BoatRadar lo cambia, va ricopiato.
