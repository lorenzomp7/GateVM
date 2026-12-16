#!/usr/bin/env python3
"""Controlli del cancello di deploy della VM Oracle (installato in /usr/local/lib/deploy-gate/cancello.py).

  cancello.py estrai <cartella>                              pacchetto tar.gz da stdin → cartella
  cancello.py controlla <progetto> <prefisso> <cartella> <config.json> [<prefissi degli altri progetti>]
  cancello.py prepara   <progetto> <prefisso> <cartella> <config.json> <prefissi altri> <uscita.json>
  cancello.py progetti  <cartella progetti/> <cartella /etc/deploy-gate> [--prova]   [DOMINIO=<dominio>]
  cancello.py stato     <avvio.json> <ps.json> <riavvii-inizio.txt> <riavvii-ora.txt>

«prepara» controlla e scrive la configurazione da avviare con i limiti del cancello (rinforza): il deploy avvia
esattamente quella, non i file del pacchetto.

«estrai» rifiuta percorsi assoluti, «..», link, file speciali e pacchetti oltre MAX_PACCHETTO byte (compresso)
o MAX_ESTRATTO byte (estratto). «controlla» legge l'uscita di «docker compose config --format json» e rifiuta
tutto ciò che darebbe a un progetto il controllo della VM o degli altri progetti: container privilegiati,
cartelle della VM montate, porte aperte, reti o volumi non suoi, nomi di container di altri. Le chiavi non
previste sono rifiutate (elenco chiuso): meglio un deploy fermo con un messaggio chiaro che un buco.
«progetti» installa i .conf mettendo al posto di @DOMINIO@ il dominio della VM (DOMINIO, oppure il file
dominio o gli HOST già installati): l'indirizzo della VM non sta mai in questa repo, che è pubblica.
«stato» legge (senza chiamare docker) l'uscita di «docker compose ps -a --format json» e le righe «<id> <riavvii>»
di «docker inspect» prese subito dopo l'avvio e adesso: uscita 0 = ogni servizio di avvio.json è «running» (e
«healthy» se ha un healthcheck), 1 = un contenitore si è riavviato dall'avvio, 3 = non ancora pronto, 2 = uso sbagliato.
Uscita 0 = va bene, 1 = rifiutato (motivi su stderr), 2 = uso sbagliato.
"""
import json
import os
import re
import sys
import tarfile

MAX_PACCHETTO = 300 * 1024 * 1024
MAX_ESTRATTO = 1024 * 1024 * 1024
MAX_FILE = 100_000

SERVIZIO = {
    'build', 'image', 'container_name', 'restart', 'environment', 'env_file', 'command', 'entrypoint',
    'mem_limit', 'mem_reservation', 'memswap_limit', 'cpus', 'cpu_shares', 'pids_limit', 'networks', 'volumes',
    'depends_on', 'healthcheck', 'stop_grace_period', 'stop_signal', 'profiles', 'labels', 'user', 'working_dir',
    'init', 'read_only', 'cap_drop', 'expose', 'tmpfs', 'shm_size', 'pull_policy', 'platform',
    'hostname', 'tty', 'stdin_open', 'extra_hosts', 'logging', 'domainname',
}
BUILD = {'context', 'dockerfile', 'dockerfile_inline', 'args', 'target', 'labels', 'cache_from', 'pull',
         'no_cache', 'platforms'}
RETE = {'name', 'ipam', 'driver', 'internal', 'labels', 'attachable', 'external', 'enable_ipv6'}
VOLUME = {'name', 'driver', 'labels', 'external'}
LOGGING = {'json-file', 'local', 'none'}
MEM_MAX = 3 * 1024 ** 3          # al più 3 GB per container (la VM ne ha 12 per tutti i progetti)
MEM_DEFAULT = 1024 ** 3          # mem_limit messo dal cancello se manca
PIDS_DEFAULT = 1024
LOG_DEFAULT = {'driver': 'json-file', 'options': {'max-size': '10m', 'max-file': '3'}}


def byte(v):
    """mem_limit di «docker compose config» (byte in stringa o numero) → int, None se non leggibile."""
    try:
        return int(str(v))
    except ValueError:
        return None


def estrai(dest, src=None):
    src = src or sys.stdin.buffer
    if not hasattr(tarfile, 'data_filter'):
        print('python3 senza tarfile.data_filter: aggiorna Python', file=sys.stderr)
        return 1
    letti = 0

    class Limitato:
        def read(self, n=-1):
            nonlocal letti
            b = src.read(n if n and n > 0 else 1 << 20)
            letti += len(b)
            if letti > MAX_PACCHETTO:
                raise ValueError(f'pacchetto oltre {MAX_PACCHETTO // 1024 // 1024} MB')
            return b

    totale = 0
    contati = 0
    try:
        with tarfile.open(fileobj=Limitato(), mode='r|gz') as tf:
            for m in tf:
                contati += 1
                if contati > MAX_FILE:
                    raise ValueError(f'oltre {MAX_FILE} file')
                nome = m.name
                parti = nome.replace('\\', '/').split('/')
                if nome.startswith('/') or '..' in parti:
                    raise ValueError(f'percorso non ammesso: {nome}')
                if not (m.isfile() or m.isdir()):
                    raise ValueError(f'tipo di file non ammesso (link o speciale): {nome}')
                totale += m.size
                if totale > MAX_ESTRATTO:
                    raise ValueError('pacchetto estratto oltre 1 GB')
                tf.extract(m, dest, filter='data')
    except (ValueError, tarfile.TarError, OSError, EOFError) as e:
        print(f'pacchetto rifiutato: {e}', file=sys.stderr)
        return 1
    if contati == 0:
        print('pacchetto vuoto', file=sys.stderr)
        return 1
    return 0


def dentro(percorso, base):
    p = os.path.realpath(percorso)
    b = os.path.realpath(base)
    return p == b or p.startswith(b + os.sep)


def motivi(app, prefisso, cartella, cfg, altri=()):
    m = []
    if not isinstance(cfg, dict):
        return ['configurazione non leggibile']
    for k in cfg:
        if k not in ('name', 'services', 'networks', 'volumes') and not k.startswith('x-'):
            m.append(f'chiave principale non ammessa: {k}')
    if cfg.get('name') != app:
        m.append(f'nome del progetto diverso da «{app}»: {cfg.get("name")!r}')
    nostro = f'{app}_'

    reti = cfg.get('networks') or {}
    for n, r in reti.items():
        r = r or {}
        for k in r:
            if k not in RETE and not k.startswith('x-'):
                m.append(f'rete {n}: chiave non ammessa: {k}')
        ipam = r.get('ipam') or {}
        if any(k != 'driver' for k in ipam):
            m.append(f'rete {n}: indirizzi della rete (ipam) non ammessi')
        if r.get('external'):
            if r.get('name', n) != 'web':
                m.append(f'rete {n}: solo la rete esterna «web» è ammessa')
        else:
            if not str(r.get('name', '')).startswith(nostro):
                m.append(f'rete {n}: il nome deve iniziare con «{nostro}»')
            if r.get('driver') not in (None, 'bridge'):
                m.append(f'rete {n}: driver non ammesso: {r.get("driver")}')

    volumi = cfg.get('volumes') or {}
    for n, v in volumi.items():
        v = v or {}
        for k in v:
            if k not in VOLUME and not k.startswith('x-'):
                m.append(f'volume {n}: chiave non ammessa: {k}')
        if v.get('external'):
            m.append(f'volume {n}: i volumi esterni (di altri progetti) non sono ammessi')
        if not str(v.get('name', '')).startswith(nostro):
            m.append(f'volume {n}: il nome deve iniziare con «{nostro}»')
        if v.get('driver') not in (None, 'local'):
            m.append(f'volume {n}: driver non ammesso: {v.get("driver")}')

    servizi = cfg.get('services') or {}
    if not servizi:
        m.append('nessun servizio')
    for s, d in servizi.items():
        d = d or {}
        for k in d:
            if k not in SERVIZIO and not k.startswith('x-'):
                m.append(f'servizio {s}: chiave non ammessa: {k}')
        su_web = any(reti.get(n, {}) and (reti.get(n) or {}).get('external') for n in (d.get('networks') or {}))
        if su_web and (s == 'caddy' or any(s == p or s.startswith(p + '-') for p in altri)):
            m.append(f'servizio {s}: sulla rete «web» il nome non può essere quello di un altro progetto o di Caddy')
        nome = d.get('container_name')
        if nome is not None and nome != prefisso and not str(nome).startswith(prefisso + '-'):
            m.append(f'servizio {s}: container_name deve essere «{prefisso}» o iniziare con «{prefisso}-»')
        for k in ('labels',):
            lab = d.get(k) or {}
            chiavi = lab.keys() if isinstance(lab, dict) else [str(x).split('=')[0] for x in lab]
            for c in chiavi:
                if str(c).startswith('com.docker.'):
                    m.append(f'servizio {s}: etichetta riservata a Docker: {c}')
        log = d.get('logging') or {}
        if log and log.get('driver') not in (None, *LOGGING):
            m.append(f'servizio {s}: driver dei log non ammesso: {log.get("driver")}')
        mem = d.get('mem_limit')
        if mem is not None and (byte(mem) is None or byte(mem) > MEM_MAX):
            m.append(f'servizio {s}: mem_limit oltre 3 GB')
        b = d.get('build')
        img = d.get('image')
        if b is not None and img is not None and not (str(img).startswith(app + '-') or str(img).startswith(app + '_')):
            m.append(f'servizio {s}: con build l\'immagine deve chiamarsi «{app}-…» (non si sovrascrivono immagini di altri)')
        if b is not None:
            b = b if isinstance(b, dict) else {'context': b}
            for k in b:
                if k not in BUILD and not k.startswith('x-'):
                    m.append(f'servizio {s}: build.{k} non ammesso')
            ctx = b.get('context', '.')
            if '://' in str(ctx) or str(ctx).startswith('git@') or not os.path.isabs(str(ctx)) \
                    or not dentro(str(ctx), cartella):
                m.append(f'servizio {s}: build.context deve stare dentro {cartella}')
            df = b.get('dockerfile')
            if df and not dentro(os.path.join(str(ctx), str(df)), cartella):
                m.append(f'servizio {s}: build.dockerfile deve stare dentro {cartella}')
        for v in d.get('volumes') or []:
            if not isinstance(v, dict):
                m.append(f'servizio {s}: volume in forma non prevista: {v!r}')
                continue
            t = v.get('type')
            if t == 'volume':
                src = v.get('source')
                if src and src not in volumi:
                    m.append(f'servizio {s}: volume {src} non dichiarato nel progetto')
            elif t == 'tmpfs':
                pass
            else:
                m.append(f'servizio {s}: montaggio «{t}» non ammesso (solo volumi del progetto e tmpfs): '
                         f'{v.get("source")}')
        reti_s = d.get('networks') or {}
        for n in (reti_s if isinstance(reti_s, (dict, list)) else []):
            if n not in reti:
                m.append(f'servizio {s}: rete {n} non dichiarata nel progetto')
            if isinstance(reti_s, dict) and reti_s.get(n):
                m.append(f'servizio {s}: opzioni della rete {n} (alias, indirizzi) non ammesse')
    return m


def rinforza(cfg):
    """Aggiunge i limiti che il compose non mette: niente CAP_NET_RAW (niente ARP spoofing sulla rete «web»),
    al più PIDS_DEFAULT processi, MEM_DEFAULT di memoria e log ruotati, se mancano."""
    for d in (cfg.get('services') or {}).values():
        # «config» ha già tenuto solo i servizi dei profili attivi: senza profili partono tutti quelli rimasti
        d.pop('profiles', None)
        drop = list(d.get('cap_drop') or [])
        if 'ALL' not in drop and 'NET_RAW' not in drop:
            drop.append('NET_RAW')
        d['cap_drop'] = drop
        d.setdefault('pids_limit', PIDS_DEFAULT)
        if d.get('mem_limit') is None:
            d['mem_limit'] = str(MEM_DEFAULT)
        if not d.get('logging'):
            d['logging'] = json.loads(json.dumps(LOG_DEFAULT))
    return cfg


def controlla(app, prefisso, cartella, file, altri='', uscita=None):
    try:
        with open(file, encoding='utf-8') as f:
            cfg = json.load(f)
    except (OSError, ValueError) as e:
        print(f'configurazione non leggibile: {e}', file=sys.stderr)
        return 1
    m = motivi(app, prefisso, cartella, cfg, [x for x in altri.split(',') if x and x != prefisso])
    for x in m:
        print(f'cancello: {x}', file=sys.stderr)
    if m:
        return 1
    if uscita:
        fd = os.open(uscita, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, 'w', encoding='utf-8') as f:
            json.dump(rinforza(cfg), f)
    return 0


SEGNAPOSTO = '@DOMINIO@'
NOME_PROGETTO = re.compile(r'^[a-z][a-z0-9-]{1,30}$')
DOMINIO = re.compile(r'(?=.{4,160}\Z)[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+')


def scrivi(file, testo):
    tmp = f'{file}.nuovo'
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o644)
    with os.fdopen(fd, 'w', encoding='utf-8') as f:
        f.write(testo)
        f.flush()
        os.fsync(f.fileno())
    os.chmod(tmp, 0o644)
    os.replace(tmp, file)


def host_installato(dst):
    """Dominio dagli HOST dei .conf già installati (installazioni di prima, con l'indirizzo scritto per intero)."""
    trovati = set()
    for nome in sorted(os.listdir(dst)) if os.path.isdir(dst) else []:
        if not nome.endswith('.conf'):
            continue
        with open(os.path.join(dst, nome), encoding='utf-8') as f:
            for riga in f:
                if riga.startswith('HOST=') and '.' in riga:
                    trovati.add(riga.strip()[5:].split('.', 1)[1])
    validi = {d for d in trovati if DOMINIO.fullmatch(d)}
    if len(validi) > 1:
        return 'diversi'
    return validi.pop() if validi else None


def progetti(src, dst, dominio=None, prova=False):
    """Installa i .conf di src in dst sostituendo SEGNAPOSTO con il dominio della VM, che non sta mai nella repo.

    Il dominio viene, in ordine: dalla variabile DOMINIO, da dst/dominio, dagli HOST dei .conf già installati.
    Lo scrive in dst/dominio, così gli aggiornamenti dopo non lo chiedono più. Un DOMINIO diverso da quello già
    salvato si accetta solo con CAMBIA_DOMINIO=1 (un errore di battitura cambierebbe gli indirizzi di tutti).
    Con prova=True controlla e non scrive niente."""
    file_dominio = os.path.join(dst, 'dominio')
    salvato = None
    if os.path.isfile(file_dominio):
        with open(file_dominio, encoding='utf-8') as f:
            salvato = f.read().strip()
    origine = 'variabile DOMINIO'
    if dominio and salvato and dominio != salvato and os.environ.get('CAMBIA_DOMINIO') != '1':
        print(f'progetti: DOMINIO diverso da quello in {file_dominio}: per cambiarlo davvero aggiungi CAMBIA_DOMINIO=1',
              file=sys.stderr)
        return 1
    if not dominio and salvato is not None:
        dominio, origine = salvato, file_dominio
    if not dominio:
        dominio, origine = host_installato(dst), 'HOST già installati'
        if dominio == 'diversi':
            print('progetti: domini diversi negli HOST installati: rilancia con DOMINIO=<dominio>', file=sys.stderr)
            return 1
    if not dominio:
        print('progetti: manca il dominio della VM: rilancia con DOMINIO=<dominio> (es. a-b-c-d.sslip.io)',
              file=sys.stderr)
        return 1
    if not DOMINIO.fullmatch(dominio):
        print(f'progetti: dominio non valido ({origine})', file=sys.stderr)
        return 1
    nuovi = {}
    for nome in sorted(os.listdir(src)):
        if not nome.endswith('.conf'):
            continue
        if not NOME_PROGETTO.match(nome[:-5]):
            print(f'progetti: nome non valido: {nome}', file=sys.stderr)
            return 1
        with open(os.path.join(src, nome), encoding='utf-8') as f:
            testo = f.read()
        host = [r for r in testo.splitlines() if r.startswith('HOST=')]
        if len(host) != 1 or not host[0].endswith('.' + SEGNAPOSTO):
            print(f'progetti: {nome}: serve una riga HOST=<nome>.{SEGNAPOSTO}', file=sys.stderr)
            return 1
        nuovi[nome] = testo.replace(SEGNAPOSTO, dominio)
    if not nuovi:
        print('progetti: nessun file .conf', file=sys.stderr)
        return 1
    if prova:
        return 0
    os.makedirs(dst, exist_ok=True)
    scrivi(file_dominio, dominio + '\n')
    for nome, testo in nuovi.items():
        scrivi(os.path.join(dst, nome), testo)
    print(f'progetti: {len(nuovi)} progetti con il dominio da {origine}')
    return 0


def righe_ps(testo):
    """Uscita di «docker compose ps --format json»: array JSON oppure un oggetto per riga (NDJSON)."""
    testo = testo.strip()
    if not testo:
        return []
    if testo[0] == '[':
        dati = json.loads(testo)
    else:
        dati = [json.loads(r) for r in testo.splitlines() if r.strip()]
    if not isinstance(dati, list) or not all(isinstance(x, dict) for x in dati):
        raise ValueError('ps non è un elenco di contenitori')
    return dati


def riavvii(file):
    """File di righe «<id> <riavvii>» → {id: riavvii}."""
    r = {}
    with open(file, encoding='utf-8') as f:
        for riga in f:
            parti = riga.split()
            if not parti:
                continue
            if len(parti) != 2 or not parti[1].isdigit():
                raise ValueError(f'riga non valida: {riga.strip()!r}')
            r[parti[0]] = int(parti[1])
    return r


def stato(avvio, ps, inizio, ora):
    try:
        with open(avvio, encoding='utf-8') as f:
            servizi = list((json.load(f).get('services') or {}).keys())
        with open(ps, encoding='utf-8') as f:
            cont = righe_ps(f.read())
        prima = riavvii(inizio)
        adesso = riavvii(ora)
    except (OSError, ValueError, AttributeError) as e:
        print(f'cancello: stato non leggibile: {e}', file=sys.stderr)
        return 2
    def abbina(tabella, cid):
        # compose ps può dare l'ID corto, docker inspect quello lungo: vale anche il prefisso (ID non vuoto)
        if not cid:
            return None
        for k, v in tabella.items():
            if k and (k.startswith(cid) or cid.startswith(k)):
                return v
        return None

    sconosciuti = []
    for c in cont:
        cid = str(c.get('ID') or '')
        n_ora = abbina(adesso, cid)
        if n_ora is not None and n_ora > (abbina(prima, cid) or 0):
            print(f'cancello: {c.get("Service")} si è riavviato dall\'avvio', file=sys.stderr)
            return 1
        if n_ora is None and c.get('State') == 'running':
            sconosciuti.append(f'{c.get("Service")}: contenitore non nel file dei riavvii')
    attesa = []
    for s in servizi:
        mio = [c for c in cont if c.get('Service') == s]
        if not mio:
            attesa.append(f'{s}: nessun contenitore')
        for c in mio:
            if c.get('State') != 'running':
                attesa.append(f'{s}: {c.get("State")}')
            elif c.get('Health') not in (None, '', 'healthy'):
                attesa.append(f'{s}: {c.get("Health")}')
    attesa += sconosciuti
    for x in attesa:
        print(f'cancello: {x}', file=sys.stderr)
    return 3 if attesa else 0


def main(argv):
    if len(argv) == 3 and argv[1] == 'estrai':
        return estrai(argv[2])
    if len(argv) in (4, 5) and argv[1] == 'progetti' and argv[4:] in ([], ['--prova']):
        return progetti(argv[2], argv[3], os.environ.get('DOMINIO', '').strip() or None, prova=len(argv) == 5)
    if len(argv) in (6, 7) and argv[1] == 'controlla':
        return controlla(*argv[2:])
    if len(argv) == 8 and argv[1] == 'prepara':
        return controlla(*argv[2:7], uscita=argv[7])
    if len(argv) == 6 and argv[1] == 'stato':
        return stato(*argv[2:])
    print(__doc__, file=sys.stderr)
    return 2


if __name__ == '__main__':
    sys.exit(main(sys.argv))
