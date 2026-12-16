#!/usr/bin/env bash
# Pubblica un progetto sulla VM (eseguito come root dal cancello: /usr/local/lib/deploy-gate/deploy.sh <progetto>).
# Riceve il pacchetto tar.gz su stdin e lavora solo con file della VM, mai con script del pacchetto:
#  1. estrae il pacchetto in una cartella nuova (cancello.py estrai: niente percorsi assoluti, «..», link o file
#     speciali, al massimo 300 MB) e la mette al posto di /opt/apps/<progetto>, tenendo la vecchia per tornare indietro;
#  2. legge deploy/compose.yml con «docker compose config» come utente cg-<progetto>, che legge solo la cartella del
#     suo progetto (un env_file o un extends verso i file di un altro progetto fallisce);
#  3. controlla la configurazione e le aggiunge i limiti (cancello.py prepara); prima del build controlla lo spazio
#     su disco (pulisce la cache vecchia di build e le immagini inutilizzate, mai i volumi; se non basta si ferma
#     senza toccare i container); avvia esattamente quella configurazione; se l'avvio fallisce rimette la cartella
#     e la configurazione di prima;
#     poi aspetta fino a 90 s che ogni servizio sia «running», senza riavvii, «healthy» se ha un healthcheck e, se
#     il .conf ha HEALTH, che Caddy riceva un 2xx da UPSTREAM+HEALTH; altrimenti scrive gli ultimi log nel registro
#     e rimette la versione di prima;
#  4. scrive l'indirizzo HTTPS da /etc/deploy-gate/<progetto>.conf (mai dal pacchetto) e ricarica Caddy solo se la
#     configurazione resta valida.
# Il registro di ogni deploy è anche in /var/log/deploy-gate/<progetto>.log. Se GitHub chiude la connessione a metà,
# il deploy va avanti fino alla fine (SIGHUP e SIGPIPE ignorati).
set -euo pipefail
umask 077
APP="${1:-}"
LIB=/usr/local/lib/deploy-gate
CONF_DIR=/etc/deploy-gate
STATE=/var/lib/deploy-gate
DISCO_MIN_GB=5        # spazio libero minimo su DOCKER_DIR prima di un build
DISCO_MAX_USO=90      # percentuale massima di spazio usato su DOCKER_DIR
SALUTE_MAX=90         # secondi massimi per il controllo del servizio dopo l'avvio
SALUTE_PASSO=3        # secondi tra un controllo e l'altro
DOCKER_DIR=/var/lib/docker
fail() { echo "cancello: $*" >&2; exit 1; }
[[ "$APP" =~ ^[a-z][a-z0-9-]{1,30}$ ]] || fail "progetto non valido"
CONF="$CONF_DIR/$APP.conf"
[ -f "$CONF" ] || fail "nessuna configurazione per «$APP» in $CONF_DIR"
USR="cg-$APP"
id "$USR" >/dev/null 2>&1 || fail "manca l'utente $USR: esegui di nuovo installa.sh di GateVM"
conf() { sed -n "s/^$1=//p" "$2" | tail -n 1; }
HOST="$(conf HOST "$CONF")"; UPSTREAM="$(conf UPSTREAM "$CONF")"; PREFIX="$(conf PREFIX "$CONF")"; DELAY="$(conf STREAM_CLOSE_DELAY "$CONF")"; HEALTH="$(conf HEALTH "$CONF")"
[[ "$HOST" =~ ^[a-z0-9][a-z0-9.-]{1,200}$ ]] || fail "HOST non valido in $CONF"
[[ "$PREFIX" =~ ^[a-z][a-z0-9-]{1,30}$ ]] || fail "PREFIX non valido in $CONF"
[[ "$UPSTREAM" =~ ^$PREFIX(-[a-z0-9-]+)?:[0-9]{2,5}$ ]] || fail "UPSTREAM non valido in $CONF"
[ -z "$DELAY" ] || [[ "$DELAY" =~ ^[0-9]{1,3}[sm]$ ]] || fail "STREAM_CLOSE_DELAY non valido in $CONF"
[ -z "$HEALTH" ] || [[ "$HEALTH" =~ ^/[A-Za-z0-9/_.-]{0,200}$ ]] || fail "HEALTH non valido in $CONF"
# prova: solo dall'ambiente di root, può solo irrigidire la soglia dello spazio libero
[ -z "${GATE_PROVA_DISCO_MIN_GB:-}" ] || [[ "$GATE_PROVA_DISCO_MIN_GB" =~ ^(0|[1-9][0-9]{0,6})$ ]] || fail "GATE_PROVA_DISCO_MIN_GB non valido"
ALTRI="$(for f in "$CONF_DIR"/*.conf; do conf PREFIX "$f"; done | paste -sd, -)"

trap '' HUP PIPE
install -d -m 700 /var/log/deploy-gate "$STATE"
exec 3>&1
exec > >(tee -p -a "/var/log/deploy-gate/$APP.log" >&3) 2>&1
echo "=== $(date -u '+%Y-%m-%d %H:%M:%S') UTC: deploy di $APP"

# un deploy alla volta su tutta la VM (Caddy è in comune)
mkdir -p /run/lock
exec 9>/run/lock/deploy-gate.lock
flock -w 900 9 || fail "un altro deploy non finisce da 15 minuti"

DIR="/opt/apps/$APP"; OLD="/opt/apps/.vecchio-$APP"; LAST="$STATE/$APP.json"
install -d -m 755 /opt/apps
# una cartella vecchia rimasta da un deploy interrotto è l'unica copia se manca quella del progetto
if [ ! -d "$DIR" ] && [ -d "$OLD" ]; then mv "$OLD" "$DIR"; fi
STAGE="$(mktemp -d "/opt/apps/.nuovo-$APP.XXXXXX")"
WORK="$(mktemp -d /run/deploy-gate.XXXXXX)"
SITE_BAK=""
pulisci() { rm -rf "$STAGE" "$WORK"; [ -z "$SITE_BAK" ] || rm -f "$SITE_BAK"; }
trap pulisci EXIT

python3 "$LIB/cancello.py" estrai "$STAGE" || fail "pacchetto rifiutato"
[ -f "$STAGE/deploy/compose.yml" ] || fail "nel pacchetto manca deploy/compose.yml"

rm -rf "$OLD"
had_old=0
if [ -d "$DIR" ]; then mv "$DIR" "$OLD"; had_old=1; fi
mv "$STAGE" "$DIR"
# solo la cartella principale è chiusa agli altri utenti (750): i file dentro tengono il loro modo, così le immagini
# che girano con un utente non root (node, postgres…) li leggono dopo il COPY
chgrp -R "$USR" "$DIR"; chmod -R g+rX "$DIR"; chmod 750 "$DIR"
torna_indietro() {
  rm -rf "$DIR"
  if [ "$had_old" = 1 ]; then mv "$OLD" "$DIR"; fi
}

# spazio su DOCKER_DIR: ok se liberi almeno DISCO_MIN_GB (base 1024) e usati non oltre DISCO_MAX_USO per cento
spazio_ok() {
  local min="$DISCO_MIN_GB" avail size pcent
  if [ -n "${GATE_PROVA_DISCO_MIN_GB:-}" ] && [ "$GATE_PROVA_DISCO_MIN_GB" -gt "$min" ]; then min="$GATE_PROVA_DISCO_MIN_GB"; fi
  read -r avail size pcent < <(df -B1 --output=avail,size,pcent "$DOCKER_DIR" | tail -n 1)
  pcent="${pcent%\%}"
  DISCO_LIBERO="$(awk -v a="$avail" 'BEGIN { printf "%.1f", a / 1073741824 }')"
  DISCO_TOTALE="$(awk -v a="$size" 'BEGIN { printf "%.1f", a / 1073741824 }')"
  [ "$avail" -ge $((min * 1073741824)) ] && [ "$pcent" -le "$DISCO_MAX_USO" ]
}
controlla_disco() {
  if spazio_ok; then return 0; fi
  echo "cancello: poco spazio su disco ($DISCO_LIBERO GB liberi su $DISCO_TOTALE GB): pulisco la cache di build e le immagini inutilizzate (i volumi non si toccano)"
  docker builder prune -f --filter until=168h >/dev/null || true
  docker image prune -f >/dev/null || true
  if spazio_ok; then return 0; fi
  docker system df || true
  torna_indietro
  fail "spazio su disco insufficiente: $DISCO_LIBERO GB liberi su $DISCO_TOTALE GB"
}
# 0 = pronto, 1 = un contenitore si è riavviato, 3 = non ancora pronto (cancello.py stato guarda solo i file)
servizio_pronto() {
  local ids rc=0
  ids="$(docker compose -p "$APP" -f "$WORK/avvio.json" ps -a -q --no-trunc)" || return 3
  docker compose -p "$APP" -f "$WORK/avvio.json" ps -a --no-trunc --format json > "$WORK/ps.json" || return 3
  : > "$WORK/riavvii.txt"
  # shellcheck disable=SC2086
  [ -z "$ids" ] || docker inspect --format '{{.Id}} {{.RestartCount}}' $ids > "$WORK/riavvii.txt" || return 3
  python3 "$LIB/cancello.py" stato "$WORK/avvio.json" "$WORK/ps.json" "$WORK/riavvii-0.txt" "$WORK/riavvii.txt" || rc=$?
  [ "$rc" = 0 ] || return "$rc"
  if [ -n "$HEALTH" ]; then
    docker exec caddy wget -q -O /dev/null -T 5 "http://$UPSTREAM$HEALTH" >/dev/null 2>&1 || return 3
  fi
  return 0
}
controlla_servizio() {
  local ids rc
  ids="$(docker compose -p "$APP" -f "$WORK/avvio.json" ps -a -q --no-trunc)" || ids=""
  : > "$WORK/riavvii-0.txt"
  # shellcheck disable=SC2086
  [ -z "$ids" ] || docker inspect --format '{{.Id}} {{.RestartCount}}' $ids > "$WORK/riavvii-0.txt" || true
  SECONDS=0
  while true; do
    rc=0
    servizio_pronto || rc=$?
    if [ "$rc" = 0 ]; then return 0; fi
    if [ "$rc" = 1 ]; then echo "cancello: un servizio si è riavviato dopo l'avvio" >&2; return 1; fi
    if [ "$SECONDS" -ge "$SALUTE_MAX" ]; then echo "cancello: il servizio non è pronto dopo $SALUTE_MAX secondi" >&2; return 1; fi
    sleep "$SALUTE_PASSO"
  done
}
# rimette in funzione la configurazione salvata; --build perché l'immagine con il tag è già quella nuova
rimetti_prima() {
  [ -f "$LAST" ] && docker compose -p "$APP" -f "$LAST" up -d --build --remove-orphans || true
}

bash "$LIB/bootstrap.sh" || { torna_indietro; fail "preparazione della VM non riuscita: rimessa la versione di prima"; }

cd "$DIR"
ARGS=(-p "$APP" -f deploy/compose.yml)
[ -f deploy/.env ] && ARGS+=(--env-file deploy/.env)
if ! runuser -u "$USR" -- env -i PATH=/usr/local/bin:/usr/bin:/bin HOME=/nonexistent DOCKER_CONFIG=/nonexistent \
     docker compose "${ARGS[@]}" config --format json > "$WORK/config.json"; then
  torna_indietro; fail "deploy/compose.yml non si legge (solo file del progetto): rimessa la versione di prima"
fi
if ! python3 "$LIB/cancello.py" prepara "$APP" "$PREFIX" "$DIR" "$WORK/config.json" "$ALTRI" "$WORK/avvio.json"; then
  torna_indietro; fail "deploy/compose.yml rifiutato: rimessa la versione di prima, container invariati"
fi

controlla_disco

cd "$WORK"
if ! docker compose -p "$APP" -f "$WORK/avvio.json" up -d --build --remove-orphans; then
  torna_indietro
  if [ -f "$LAST" ]; then
    echo "cancello: avvio non riuscito, riavvio la versione di prima" >&2
    docker compose -p "$APP" -f "$LAST" up -d --remove-orphans || true
  fi
  fail "avvio non riuscito: rimessa la versione di prima"
fi
if ! controlla_servizio; then
  docker compose -p "$APP" -f "$WORK/avvio.json" logs --no-color --tail 50 >> "/var/log/deploy-gate/$APP.log" 2>&1 || true
  torna_indietro
  echo "cancello: il servizio non risponde, riavvio la versione di prima" >&2
  rimetti_prima
  fail "il servizio non risponde: rimessa la versione di prima"
fi
install -m 600 "$WORK/avvio.json" "$LAST"

# indirizzo HTTPS: dal file della VM, mai dal pacchetto; si tiene solo se Caddy lo accetta
SITE="/opt/caddy/sites/$APP.caddy"
if [ -n "$DELAY" ]; then
  printf '%s {\n\treverse_proxy %s {\n\t\tstream_close_delay %s\n\t}\n}\n' "$HOST" "$UPSTREAM" "$DELAY" > "$WORK/site.caddy"
else
  printf '%s {\n\treverse_proxy %s\n}\n' "$HOST" "$UPSTREAM" > "$WORK/site.caddy"
fi
if [ -f "$SITE" ]; then SITE_BAK="$(mktemp)"; cp "$SITE" "$SITE_BAK"; fi
install -m 644 "$WORK/site.caddy" "$SITE"
if ! docker exec caddy caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null 2>&1; then
  if [ -n "$SITE_BAK" ]; then install -m 644 "$SITE_BAK" "$SITE"; else rm -f "$SITE"; fi
  fail "configurazione di Caddy non valida: rimessa quella di prima (container nuovi già avviati)"
fi
docker exec caddy caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile
docker image prune -f >/dev/null
docker builder prune -f --filter until=168h >/dev/null || true
rm -rf "$OLD"
docker compose -p "$APP" -f "$LAST" ps
echo "cancello: $APP pubblicato su https://$HOST"
