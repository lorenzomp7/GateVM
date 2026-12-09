#!/usr/bin/env python3
"""Controllo delle chiavi nei file della repo: nessuna chiave privata o token tra i file tracciati da git.

  python3 scripts/controlla_segreti.py [cartella]          (predefinita: la cartella corrente; su Windows py o python)

Controlla tutti i file tracciati della repo che contiene la cartella (git ls-files), con il contenuto che hanno sul
disco adesso: non la storia git e non la versione messa nell'indice con git add se poi il file è cambiato (in CI
coincidono). Salta i link simbolici, i submodule e i file tracciati ma cancellati; controlla anche se stesso.
Uscita 0 = nessun segreto, 1 = trovato almeno un possibile segreto, 2 = uso sbagliato, git che non risponde, cartella
fuori da una repo, ECCEZIONI scritta male o un file che non si legge: in quest'ultimo caso l'uscita è 2 anche se ci
sono segnalazioni, che si stampano lo stesso.
Le segnalazioni vanno su stderr, una per riga, come «percorso:riga: tipo (impronta 1a2b3c4d5e6f)»: il segreto non si
stampa mai, l'impronta sono i primi 12 caratteri dello sha256 del valore trovato (per i file di chiave: del percorso,
alla riga 0).

Cosa cerca (MODELLI, una riga alla volta): chiavi private (PEM, anche codificate in base64 se l'intestazione è
all'inizio del testo codificato, OpenSSH anche senza intestazione, PuTTY, service account di Google), token di GitHub, chiavi di Anthropic, OpenRouter, OpenAI, xAI e
Google, chiavi dei servizi usati dai progetti (aisstream, HERE, openrouteservice, TomTom, CARTO) e chiavi di API
generiche scritte accanto al loro nome, anche con prefissi come quelli di Vite o Expo, chiavi e token negli indirizzi.
Per nome (NOMI_CHIAVE): file di chiavi SSH, *_deploy senza estensione o con .key, .pem, .priv o .txt, PuTTY, PKCS#12
e keystore Java/Android.
I valori che sembrano finti (lettere ripetute, sequenze, «esempio», «placeholder»…) non contano, tranne per le
chiavi private, che contano sempre e non hanno eccezioni. Un valore finto che serve davvero, per esempio in un test,
si costruisce con concatenazioni oppure si aggiunge a ECCEZIONI.
I file si leggono come byte, binari compresi; i file UTF-16 si riconoscono solo dal BOM: un file UTF-16 senza BOM
non si controlla bene.

Copia identica in tutte le repo di lorenzomp7, versione 1 del 09/12/2026: si cambia in una e si ricopia nelle altre.
"""
import base64
import binascii
import hashlib
import os
import re
import subprocess
import sys

# I modelli sono spezzati o calcolati dove servirebbe: questo file si controlla da solo, come tutti gli altri
# (se si saltasse, un segreto scritto qui dentro passerebbe).
TRATTINI = '-' * 5
INTESTAZIONE = re.compile(TRATTINI + r'BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?' + TRATTINI)
OPENSSH = base64.b64encode(b'openssh-key-v1\0').decode()[:19]
# solo i caratteri fissi del base64 di «-----BEGIN »: quelli dopo dipendono dal testo che segue
BEGIN64 = base64.b64encode((TRATTINI + 'BEGIN ').encode()).decode()[:len(TRATTINI + 'BEGIN ') * 4 // 3]


def privata_base64(valore):
    """Il base64 trovato, decodificato, inizia con l'intestazione di una chiave privata (non pubblica o certificato).
    Bastano i primi 200 caratteri (150 byte): l'intestazione è all'inizio."""
    valore = valore[:200]
    valore = valore[:len(valore) // 4 * 4]
    try:
        return bool(INTESTAZIONE.match(base64.b64decode(valore).decode('latin-1')))
    except (binascii.Error, ValueError):
        return False


# Regole: SEMPRE = conta anche se sembra finto e non ha eccezioni (chiavi private); TOKEN = salvo i valori finti;
# CIFRA = in più serve una cifra; VALORE = in più servono una cifra e una lettera (valori dopo un nome).
SEMPRE, TOKEN, CIFRA, VALORE = 'sempre', 'token', 'cifra', 'valore'
NOME = r'(?<![A-Za-z0-9])'
ASSEGNA = r'''["'`]?\s*[:=]\s*["'`]?([A-Za-z0-9_\-]{32,})'''
# (tipo, espressione, regola, controllo in più sul valore o None)
MODELLI = [
    ('chiave privata', INTESTAZIONE.pattern, SEMPRE, None),
    ('chiave privata in base64', re.escape(BEGIN64) + r'[A-Za-z0-9+/=]*', SEMPRE, privata_base64),
    ('chiave privata OpenSSH', re.escape(OPENSSH), SEMPRE, None),
    ('chiave privata PuTTY', 'PuTTY-User-Key-' + r'File-[0-9]+:', SEMPRE, None),
    ('service account Google', r'"private_key_id"\s*:\s*"[0-9a-f]{40}"', SEMPRE, None),
    ('token GitHub', r'\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,})', TOKEN, None),
    ('chiave Anthropic', r'\bsk-ant-[A-Za-z0-9_\-]{20,}', TOKEN, None),
    ('chiave OpenRouter', r'\bsk-or-[A-Za-z0-9_\-]{20,}', TOKEN, None),
    ('chiave OpenAI', r'\bsk-(?:(?:proj|svcacct|admin)-[A-Za-z0-9_\-]{20,}|[A-Za-z0-9]{20,})', CIFRA, None),
    ('chiave xAI', r'\bxai-[A-Za-z0-9]{20,}', CIFRA, None),
    ('chiave Google', r'\bAIza[0-9A-Za-z_\-]{35}', TOKEN, None),
    # {0,40} e non *: con * una riga come «here-here-…» costerebbe tempo quadratico (minuti per 1 MB)
    ('chiave di servizio', NOME + r'(?i:(?:aisstream|here|ors|openrouteservice|tomtom|carto)[a-z0-9_.\-]{0,40}'
     r'(?:key|token))' + ASSEGNA, VALORE, None),
    ('chiave di API', NOME + r'(?i:api[._\-]?key)' + ASSEGNA, VALORE, None),
    ('chiave in un indirizzo', r'[?&](?i:api_?key|key|access_token)=([A-Za-z0-9_\-]{32,})', VALORE, None),
]
MODELLI = [(tipo, re.compile(espr), regola, controllo) for tipo, espr, regola, controllo in MODELLI]
FINTO = re.compile(r'(?i)(.)\1{7}|abcdefgh|bcdefghi|12345678|23456789|esempio|example|placeholder|dummy|finta|prova'
                   r'|chiave-di')
CIFRA_O_LETTERA = {CIFRA: (re.compile(r'[0-9]'),), VALORE: (re.compile(r'[0-9]'), re.compile(r'[A-Za-z]'))}
# per nome del file (solo il nome, non la cartella): .pem e .key no, ci pensa il contenuto
# *_deploy senza estensione o con un'estensione da chiave (.pub e le altre, come .py o .sh, no): uno script senza
# estensione chiamato *_deploy va in ECCEZIONI
NOMI_CHIAVE = re.compile(r'^id_(?:rsa|dsa|ecdsa|ed25519)(?:_sk)?$|(?i:_deploy(?:\.(?:key|pem|priv|txt))?)$'
                         r'|(?i:\.(?:ppk|p12|pfx|jks|keystore))$')

# Valori segnalati che non sono segreti: (percorso dalla radice della repo, impronta stampata dal controllo, motivo).
# Valgono solo per quel valore in quel file (per un file di chiave: per quel percorso); le chiavi private non ne hanno.
ECCEZIONI = [
]
IMPRONTA = re.compile(r'[0-9a-f]{12}')


def impronta(testo):
    return hashlib.sha256(testo.encode('utf-8', 'surrogatepass')).hexdigest()[:12]


def eccezioni_valide():
    """{(percorso, impronta): numero della voce} di ECCEZIONI, None se è scritta male (la voce non si stampa mai:
    al posto dell'impronta potrebbe esserci il segreto)."""
    if not isinstance(ECCEZIONI, (list, tuple)):
        print('controlla_segreti: ECCEZIONI deve essere una lista di (percorso, impronta, motivo)', file=sys.stderr)
        return None
    valide = {}
    for n, e in enumerate(ECCEZIONI, 1):
        if not isinstance(e, (tuple, list)) or len(e) != 3 or not all(isinstance(x, str) for x in e):
            errore = 'serve (percorso, impronta, motivo), tre testi'
        elif not e[0].strip():
            errore = 'percorso vuoto'
        elif not IMPRONTA.fullmatch(e[1]):
            errore = 'impronta non valida (12 caratteri 0-9a-f)'
        elif not e[2].strip():
            errore = 'motivo vuoto'
        else:
            valide.setdefault((e[0], e[1]), n)
            continue
        print(f'controlla_segreti: ECCEZIONI, voce n. {n}: {errore}', file=sys.stderr)
        return None
    return valide


def testo(dati):
    """Byte → testo: UTF-16 se c'è il BOM, altrimenti latin-1 (ogni byte un carattere, mai errori)."""
    if dati[:2] in (b'\xff\xfe', b'\xfe\xff'):
        return dati.decode('utf-16', errors='replace')
    return dati.decode('latin-1')


def scarta(valore, regola):
    if regola == SEMPRE:
        return False
    if FINTO.search(valore):
        return True
    return not all(r.search(valore) for r in CIFRA_O_LETTERA.get(regola, ()))


def trova(percorso, contenuto, eccezioni, usate):
    """Segnalazioni (percorso, riga, tipo, impronta) di un file, senza doppioni."""
    trovati = []
    visti = set()
    for n, riga in enumerate(contenuto.split('\n'), 1):
        for tipo, espr, regola, controllo in MODELLI:
            for m in espr.finditer(riga):
                valore = m.group(m.lastindex or 0)
                if scarta(valore, regola) or (controllo and not controllo(valore)):
                    continue
                imp = impronta(valore)
                if regola != SEMPRE and (percorso, imp) in eccezioni:
                    usate.add((percorso, imp))
                    continue
                chiave = (percorso, n, tipo, imp)
                if chiave not in visti:
                    visti.add(chiave)
                    trovati.append(chiave)
    return trovati


def main(argv):
    for flusso in (sys.stdout, sys.stderr):
        flusso.reconfigure(errors='replace')
    if len(argv) > 2:
        print(__doc__, file=sys.stderr)
        return 2
    eccezioni = eccezioni_valide()
    if eccezioni is None:
        return 2
    cartella = argv[1] if len(argv) == 2 else '.'

    def git(*args):
        r = subprocess.run(['git', *args], capture_output=True)
        if r.returncode != 0:
            righe = r.stderr.decode('utf-8', 'replace').strip().splitlines() or [f'uscita {r.returncode}']
            print(f'controlla_segreti: git {args[2]} non riuscito: {righe[0]}', file=sys.stderr)
            return None
        return r.stdout

    try:
        radice = git('-C', cartella, 'rev-parse', '--show-toplevel')
        elenco = None if radice is None else git('-C', os.fsdecode(radice.rstrip(b'\r\n')), 'ls-files', '-z')
    except OSError as e:
        print(f'controlla_segreti: git non si avvia: {e}', file=sys.stderr)
        return 2
    if elenco is None:
        return 2
    radice = os.fsdecode(radice.rstrip(b'\r\n'))
    controllati = 0
    illeggibili = 0
    trovati = []
    usate = set()
    for nome in sorted(os.fsdecode(n) for n in elenco.split(b'\0') if n):
        file = os.path.join(radice, nome)
        if not os.path.lexists(file):
            continue
        if NOMI_CHIAVE.search(os.path.basename(nome)):
            imp = impronta(nome)
            if (nome, imp) in eccezioni:
                usate.add((nome, imp))
            else:
                trovati.append((nome, 0, 'file di chiave', imp))
        if os.path.islink(file) or not os.path.isfile(file):
            continue
        try:
            with open(file, 'rb') as f:
                dati = f.read()
        except OSError as e:
            print(f'controlla_segreti: {nome}: non si legge ({e.strerror})', file=sys.stderr)
            illeggibili += 1
            continue
        controllati += 1
        trovati += trova(nome, testo(dati), eccezioni, usate)
    for (percorso, imp), n in eccezioni.items():
        if (percorso, imp) not in usate:
            print(f'controlla_segreti: ECCEZIONI, voce n. {n} ({percorso}): non serve più, toglila', file=sys.stderr)
    for percorso, riga, tipo, imp in trovati:
        print(f'{percorso}:{riga}: {tipo} (impronta {imp})', file=sys.stderr)
    if trovati:
        print(f'controlla_segreti: {len(trovati)} possibili segreti. Se è vero: toglilo e cambialo subito (la repo è '
              'pubblica, è già esposto). Se è finto: costruiscilo nel test con concatenazioni, oppure aggiungi '
              '(percorso, impronta, motivo) a ECCEZIONI.', file=sys.stderr)
    if illeggibili:
        print(f'controlla_segreti: {illeggibili} file non letti: controllo incompleto', file=sys.stderr)
        return 2
    if trovati:
        return 1
    print(f'controlla_segreti: {controllati} file controllati, nessun segreto')
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv))
