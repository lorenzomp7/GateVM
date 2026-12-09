#!/usr/bin/env python3
"""Controllo delle chiavi nei file della repo: nessuna chiave privata o token tra i file tracciati da git.

  python3 scripts/controlla_segreti.py [cartella]          (predefinita: la cartella corrente)

Controlla tutti i file tracciati della repo che contiene la cartella (git ls-files), letti dal disco così come sono
adesso: non la storia git. Salta i link simbolici, i submodule, i file tracciati ma cancellati e se stesso.
Uscita 0 = nessun segreto, 1 = trovato almeno un possibile segreto, 2 = uso sbagliato, git che non risponde, cartella
fuori da una repo o ECCEZIONI scritta male. Le segnalazioni vanno su stderr, una per riga, come
«percorso:riga: tipo (impronta 1a2b3c4d5e6f)»: il segreto non si stampa mai, l'impronta sono i primi 12 caratteri
dello sha256 del valore trovato.

Cosa cerca (MODELLI, una riga alla volta): chiavi private (PEM, OpenSSH anche senza intestazione, PuTTY, service
account di Google), token di GitHub, chiavi di Anthropic, OpenRouter, OpenAI, xAI e Google, chiavi dei servizi usati
dai progetti (aisstream, HERE, openrouteservice, TomTom, CARTO) scritte accanto al loro nome e chiavi negli indirizzi
(«?key=», «&apiKey=»). I valori che sembrano finti (lettere ripetute, sequenze, «esempio», «placeholder»…) non
contano, tranne per le chiavi private, che contano sempre. Un valore finto che serve davvero, per esempio in un test,
si costruisce con concatenazioni oppure si aggiunge a ECCEZIONI.
I file si leggono come byte, binari compresi; i file UTF-16 si riconoscono solo dal BOM: un file UTF-16 senza BOM
non si controlla bene.

Copia identica in tutte le repo di lorenzomp7, versione 1 del 09/12/2026: si cambia in una e si ricopia nelle altre.
"""
import base64
import hashlib
import os
import re
import subprocess
import sys

# I modelli sono spezzati dove servirebbe: questo file non deve contenere niente che il controllo segnalerebbe
# (una sua copia in un'altra cartella lo controllerebbe).
TRATTINI = '-' * 5
OPENSSH = base64.b64encode(b'openssh-key-v1\0').decode()[:19]

# (tipo, espressione, filtra): filtra=False vuol dire che conta sempre, anche se sembra finto, e non ha eccezioni.
MODELLI = [
    ('chiave privata', TRATTINI + r'BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?' + TRATTINI, False),
    ('chiave privata OpenSSH', re.escape(OPENSSH), False),
    ('chiave privata PuTTY', 'PuTTY-User-Key-' + r'File-[0-9]+:', False),
    ('service account Google', r'"private_key_id"\s*:\s*"[0-9a-f]{40}"', False),
    ('token GitHub', r'\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,})', True),
    ('chiave Anthropic', r'\bsk-ant-[A-Za-z0-9_\-]{20,}', True),
    ('chiave OpenRouter', r'\bsk-or-[A-Za-z0-9_\-]{20,}', True),
    ('chiave OpenAI', r'\bsk-(?:(?:proj|svcacct|admin)-[A-Za-z0-9_\-]{20,}|[A-Za-z0-9]{20,})', True),
    ('chiave xAI', r'\bxai-[A-Za-z0-9]{20,}', True),
    ('chiave Google', r'\bAIza[0-9A-Za-z_\-]{35}', True),
    ('chiave di servizio', r'(?i:\b(?:aisstream|here|ors|openrouteservice|tomtom|carto)[a-z_]*(?:key|token))'
     r'''["']?\s*[:=]\s*["']?([A-Za-z0-9_\-]{32,})''', True),
    ('chiave in un indirizzo', r'[?&](?i:api_?key|key)=([A-Za-z0-9_\-]{32,})', True),
]
MODELLI = [(tipo, re.compile(espr), filtra) for tipo, espr, filtra in MODELLI]
FINTO = re.compile(r'(?i)(.)\1{7}|abcdefgh|bcdefghi|12345678|23456789|esempio|example|placeholder|dummy|finta|prova'
                   r'|chiave-di')
CIFRA = re.compile(r'[0-9]')
LETTERA = re.compile(r'[A-Za-z]')

# Valori segnalati che non sono segreti: (percorso dalla radice della repo, impronta stampata dal controllo, motivo).
# Valgono solo per quel valore in quel file; le chiavi private non hanno eccezioni.
ECCEZIONI = [
]
IMPRONTA = re.compile(r'[0-9a-f]{12}')


def impronta(testo):
    return hashlib.sha256(testo.encode('utf-8', 'surrogatepass')).hexdigest()[:12]


def eccezioni_valide():
    """Insieme di (percorso, impronta) di ECCEZIONI, None se una voce è scritta male."""
    valide = set()
    for e in ECCEZIONI:
        if (not isinstance(e, (tuple, list)) or len(e) != 3 or not all(isinstance(x, str) for x in e)
                or not e[0].strip() or not IMPRONTA.fullmatch(e[1]) or not e[2].strip()):
            print(f'controlla_segreti: voce di ECCEZIONI non valida (serve percorso, impronta di 12 caratteri 0-9a-f, '
                  f'motivo): {e!r}', file=sys.stderr)
            return None
        valide.add((e[0], e[1]))
    return valide


def testo(dati):
    """Byte → testo: UTF-16 se c'è il BOM, altrimenti latin-1 (ogni byte un carattere, mai errori)."""
    if dati[:2] in (b'\xff\xfe', b'\xfe\xff'):
        return dati.decode('utf-16', errors='replace')
    return dati.decode('latin-1')


def trova(percorso, contenuto, eccezioni):
    """Segnalazioni (percorso, riga, tipo, impronta) di un file, senza doppioni."""
    trovati = []
    visti = set()
    for n, riga in enumerate(contenuto.split('\n'), 1):
        for tipo, espr, filtra in MODELLI:
            for m in espr.finditer(riga):
                valore = m.group(m.lastindex or 0)
                if filtra:
                    if FINTO.search(valore):
                        continue
                    if m.lastindex and not (CIFRA.search(valore) and LETTERA.search(valore)):
                        continue
                imp = impronta(valore)
                if filtra and (percorso, imp) in eccezioni:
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
    try:
        r = subprocess.run(['git', '-C', cartella, 'rev-parse', '--show-toplevel'], capture_output=True)
        if r.returncode != 0:
            print(f'controlla_segreti: {cartella} non è in una repo git', file=sys.stderr)
            return 2
        radice = os.fsdecode(r.stdout.rstrip(b'\r\n'))
        r = subprocess.run(['git', '-C', radice, 'ls-files', '-z'], capture_output=True)
        if r.returncode != 0:
            print('controlla_segreti: git ls-files non riuscito: '
                  + r.stderr.decode('utf-8', 'replace').strip(), file=sys.stderr)
            return 2
    except OSError as e:
        print(f'controlla_segreti: git non si avvia: {e}', file=sys.stderr)
        return 2
    io_stesso = os.path.realpath(__file__)
    controllati = 0
    trovati = []
    for nome in sorted(os.fsdecode(n) for n in r.stdout.split(b'\0') if n):
        file = os.path.join(radice, nome)
        if os.path.islink(file) or not os.path.isfile(file) or os.path.realpath(file) == io_stesso:
            continue
        try:
            with open(file, 'rb') as f:
                dati = f.read()
        except OSError as e:
            print(f'controlla_segreti: {nome}: non si legge ({e.strerror})', file=sys.stderr)
            return 2
        controllati += 1
        trovati += trova(nome, testo(dati), eccezioni)
    if trovati:
        for percorso, riga, tipo, imp in trovati:
            print(f'{percorso}:{riga}: {tipo} (impronta {imp})', file=sys.stderr)
        print(f'controlla_segreti: {len(trovati)} possibili segreti. Se è vero: toglilo e cambialo subito (la repo è '
              'pubblica, è già esposto). Se è finto: costruiscilo nel test con concatenazioni, oppure aggiungi '
              '(percorso, impronta, motivo) a ECCEZIONI.', file=sys.stderr)
        return 1
    print(f'controlla_segreti: {controllati} file controllati, nessun segreto')
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv))
