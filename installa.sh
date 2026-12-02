#!/usr/bin/env bash
# Installa (o aggiorna) il cancello delle chiavi di deploy sulla VM Oracle. Da eseguire come root:
#   sudo bash installa.sh                         installa o aggiorna
#   sudo env DOMINIO=<dominio della VM> bash installa.sh   prima installazione (es. <ip con i trattini>.sslip.io)
#   sudo bash installa.sh --lega boatradar        e limita al progetto la chiave pubblica letta da stdin
# Dal PC, per installare o aggiornare il cancello dopo una modifica di questa repo (serve la tua chiave personale, oracle-vm.key):
#   ssh -i "$HOME\.ssh\oracle-vm.key" ubuntu@<IP della VM> "rm -rf /tmp/cancello && git clone -q --depth 1 https://github.com/lorenzomp7/GateVM /tmp/cancello && sudo bash /tmp/cancello/installa.sh"
set -euo pipefail
SRC="$(cd "$(dirname "$0")" && pwd)"
fail() { echo "installa: $*" >&2; exit 1; }
[ "$(id -u)" = 0 ] || fail "serve root (sudo)"
python3 -c 'import tarfile; tarfile.data_filter' 2>/dev/null || fail "python3 senza tarfile.data_filter (serve Python 3.8.17, 3.9.17, 3.10.12, 3.11.4 o più recente)"
command -v flock >/dev/null || fail "manca flock (util-linux)"

# prima di toccare la VM: i file dei progetti e il dominio devono andare bene (altrimenti non cambia niente)
DOMINIO="${DOMINIO:-}" python3 "$SRC/cancello.py" progetti "$SRC/progetti" /etc/deploy-gate --prova \
  || fail "file dei progetti o dominio non validi: niente installato"

install -d -m 755 /usr/local/lib/deploy-gate /etc/deploy-gate
install -m 755 "$SRC/cancello.sh" /usr/local/sbin/deploy-gate
install -m 755 "$SRC/aggiungi-chiave.sh" /usr/local/sbin/deploy-gate-add-key
install -m 755 "$SRC/deploy.sh" /usr/local/lib/deploy-gate/deploy.sh
install -m 755 "$SRC/bootstrap.sh" /usr/local/lib/deploy-gate/bootstrap.sh
install -m 644 "$SRC/cancello.py" /usr/local/lib/deploy-gate/cancello.py
# indirizzi dei progetti: @DOMINIO@ diventa il dominio della VM, che non sta nella repo (DOMINIO=… alla prima
# installazione; poi lo legge da /etc/deploy-gate/dominio)
DOMINIO="${DOMINIO:-}" python3 /usr/local/lib/deploy-gate/cancello.py progetti "$SRC/progetti" /etc/deploy-gate \
  || fail "file dei progetti non installati"
for f in "$SRC"/progetti/*.conf; do
  # utente senza accesso che legge il compose del suo progetto (deploy.sh): niente file degli altri progetti
  u="cg-$(basename "$f" .conf)"
  id "$u" >/dev/null 2>&1 || useradd --system --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin "$u"
done
echo "installa: cancello installato ($(ls /etc/deploy-gate | tr '\n' ' '))"

if [ "${1:-}" = "--lega" ]; then
  [ -n "${2:-}" ] || fail "uso: installa.sh --lega <progetto> < chiave.pub"
  /usr/local/sbin/deploy-gate-add-key "$2"
fi
