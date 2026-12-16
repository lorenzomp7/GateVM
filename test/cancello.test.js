'use strict';
// Cancello delle chiavi di deploy della VM (questa repo): ogni chiave pubblica un solo progetto e il compose.yml di un progetto
// non può prendersi la VM o gli altri progetti. Python e bash veri, niente rete; docker compose solo se c'è.
const test = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const VM = path.join(__dirname, '..');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'cancello-'));
const py = (args, input) => spawnSync('python3', [path.join(VM, 'cancello.py'), ...args], { input, encoding: input === undefined || typeof input === 'string' ? 'utf8' : undefined });

const ALTRI = 'boatradar,freeway,quanttradingsystem,drivenow';
function controlla(cfg, { app = 'boatradar', prefix = 'boatradar', dir = '/opt/apps/boatradar' } = {}) {
  const d = tmp();
  const f = path.join(d, 'c.json');
  const out = path.join(d, 'avvio.json');
  fs.writeFileSync(f, JSON.stringify({ name: app, ...cfg }));
  const r = py(['prepara', app, prefix, dir, f, ALTRI, out]);
  return { ok: r.status === 0, err: String(r.stderr), avvio: r.status === 0 ? JSON.parse(fs.readFileSync(out, 'utf8')) : null };
}

const WEB = { web: { name: 'web', ipam: {}, external: true } };
const base = (svc, extra = {}) => ({ networks: WEB, services: { s: { image: 'alpine', networks: { web: null }, ...svc } }, ...extra });

test('cancello: il compose di BoatRadar com\'è oggi passa', () => {
  const r = controlla({
    networks: WEB,
    services: { boatradar: { restart: 'unless-stopped', container_name: 'boatradar', command: null, entrypoint: null,
      environment: { A: 'b' }, mem_limit: '1073741824', networks: { web: null }, stop_grace_period: '20s',
      volumes: [{ type: 'volume', source: 'boatradar-data', target: '/data', volume: {} }],
      build: { context: '/opt/apps/boatradar', dockerfile: 'Dockerfile' } } },
    volumes: { 'boatradar-data': { name: 'boatradar_boatradar-data' } },
  });
  assert.ok(r.ok, r.err);
});

test('cancello: niente privilegi, porte, rete o processi della VM, capacità in più', () => {
  for (const svc of [{ privileged: true }, { ports: [{ target: 22, published: '22' }] }, { network_mode: 'host' },
    { pid: 'host' }, { cap_add: ['SYS_ADMIN'] }, { devices: [{ source: '/dev/sda', target: '/dev/sda' }] },
    { security_opt: ['apparmor:unconfined'] }, { userns_mode: 'host' }, { volumes_from: ['caddy'] }, { cgroup: 'host' }]) {
    assert.ok(!controlla(base(svc)).ok, JSON.stringify(svc));
  }
});

test('cancello: niente cartelle della VM né docker.sock montati', () => {
  for (const source of ['/', '/var/run/docker.sock', '/opt/apps/freeway', '/opt/apps/boatradar']) {
    assert.ok(!controlla(base({ volumes: [{ type: 'bind', source, target: '/x' }] })).ok, source);
  }
});

test('cancello: volumi e reti solo del progetto', () => {
  const vol = (v) => base({ volumes: [{ type: 'volume', source: 'dati', target: '/d', volume: {} }] }, { volumes: { dati: v } });
  assert.ok(controlla(vol({ name: 'boatradar_dati' })).ok);
  assert.ok(!controlla(vol({ name: 'freeway_freeway-data' })).ok, 'volume di un altro progetto');
  assert.ok(!controlla(vol({ name: 'freeway_freeway-data', external: true })).ok, 'volume esterno');
  assert.ok(!controlla(vol({ name: 'boatradar_dati', driver_opts: { type: 'none', o: 'bind', device: '/' } })).ok, 'driver_opts');
  const rete = { networks: { ...WEB, altra: { name: 'bridge', external: true } } };
  assert.ok(!controlla({ ...base({ networks: { altra: null } }), ...rete }).ok, 'rete esterna diversa da web');
});

test('cancello: nomi dei container e build dentro la cartella del progetto', () => {
  assert.ok(!controlla(base({ container_name: 'freeway-api' })).ok);
  assert.ok(controlla(base({ container_name: 'boatradar-worker' })).ok);
  assert.ok(!controlla(base({ build: { context: '/etc' } })).ok);
  assert.ok(!controlla(base({ build: { context: 'https://github.com/x/y.git' } })).ok);
  assert.ok(!controlla(base({ build: { context: '/opt/apps/boatradar', network: 'host' } })).ok);
  assert.ok(!controlla(base({ build: { context: '/opt/apps/boatradar', privileged: true } })).ok);
  assert.ok(!controlla(base({ labels: { 'com.docker.compose.project': 'freeway' } })).ok);
  assert.ok(!controlla({ ...base({}), name: 'freeway' }).ok, 'nome del progetto diverso');
});

test('cancello: niente furto del traffico o delle immagini degli altri progetti (revisione 1)', () => {
  assert.ok(!controlla(base({ networks: { web: { aliases: ['freeway-api'] } } })).ok, 'alias sulla rete web');
  assert.ok(!controlla(base({ networks: { web: { ipv4_address: '172.18.0.2' } } })).ok, 'indirizzo fisso');
  assert.ok(!controlla({ networks: WEB, services: { 'freeway-api': { image: 'alpine', networks: { web: null } } } }).ok, 'nome di servizio di un altro progetto');
  assert.ok(!controlla({ networks: WEB, services: { caddy: { image: 'alpine', networks: { web: null } } } }).ok, 'nome caddy');
  assert.ok(controlla({ networks: WEB, services: { api: { image: 'alpine', networks: { web: null } } } }).ok, 'nome generico');
  const ctx = { context: '/opt/apps/boatradar' };
  assert.ok(!controlla(base({ build: ctx, image: 'postgres:16-alpine' })).ok, 'build che sovrascrive un\'immagine');
  assert.ok(!controlla(base({ build: ctx, image: 'caddy:2' })).ok);
  assert.ok(controlla(base({ build: ctx, image: 'boatradar-server' })).ok);
  assert.ok(!controlla(base({ build: { ...ctx, tags: ['freeway-api'] } })).ok, 'build.tags');
  assert.ok(!controlla(base({ build: { ...ctx, dockerfile: '../freeway/deploy/.env' } })).ok, 'Dockerfile fuori dalla cartella');
  assert.ok(!controlla({ ...base({}), networks: { ...WEB, n: { name: 'boatradar_n', ipam: { config: [{ subnet: '169.254.169.0/24' }] } } } }).ok, 'ipam');
  assert.ok(!controlla(base({ mem_limit: String(8 * 1024 ** 3) })).ok, 'oltre 3 GB');
  assert.ok(!controlla(base({ ulimits: { nofile: 1048576 } })).ok, 'ulimits');
});

test('cancello: la configurazione avviata ha i limiti del cancello', () => {
  const r = controlla(base({ profiles: ['backup'], cap_drop: ['SYS_ADMIN'] }));
  assert.ok(r.ok, r.err);
  const s = r.avvio.services.s;
  assert.deepStrictEqual(s.cap_drop, ['SYS_ADMIN', 'NET_RAW']);
  assert.strictEqual(s.pids_limit, 1024);
  assert.strictEqual(s.mem_limit, String(1024 ** 3));
  assert.deepStrictEqual(s.logging, { driver: 'json-file', options: { 'max-size': '10m', 'max-file': '3' } });
  assert.strictEqual(s.profiles, undefined, 'servizi dei profili attivi: partono tutti');
  assert.strictEqual(controlla(base({ cap_drop: ['ALL'], mem_limit: '268435456' })).avvio.services.s.mem_limit, '268435456');
});

test('cancello: chiavi non previste rifiutate (elenco chiuso)', () => {
  assert.ok(!controlla(base({ qualcosa_di_nuovo: true })).ok);
  assert.ok(!controlla({ ...base({}), secrets: { s: { file: '/etc/shadow' } } }).ok);
});

test('cancello: il pacchetto non esce dalla sua cartella', () => {
  const mk = (code) => spawnSync('python3', ['-c', `import tarfile,io,sys
b=io.BytesIO()
with tarfile.open(fileobj=b,mode='w:gz') as t:
${code}
sys.stdout.buffer.write(b.getvalue())`]).stdout;
  const file = (n) => `    ti=tarfile.TarInfo(${JSON.stringify(n)}); ti.size=1; t.addfile(ti, io.BytesIO(b'x'))`;
  const ok = mk([file('deploy/compose.yml'), file('server.js')].join('\n'));
  const d = tmp();
  assert.strictEqual(py(['estrai', d], ok).status, 0);
  assert.ok(fs.existsSync(path.join(d, 'deploy', 'compose.yml')));
  for (const bad of [file('../fuori'), file('/etc/fuori'),
    "    ti=tarfile.TarInfo('l'); ti.type=tarfile.SYMTYPE; ti.linkname='/etc/passwd'; t.addfile(ti)"]) {
    const e = tmp();
    assert.notStrictEqual(py(['estrai', e], mk(bad)).status, 0, bad);
    assert.deepStrictEqual(fs.readdirSync(e), []);
  }
  assert.notStrictEqual(py(['estrai', tmp()], Buffer.from('non è un tar')).status, 0);
});

test('cancello: una chiave risponde solo «check» e «deploy» del suo progetto', () => {
  const run = (app, cmd) => spawnSync('bash', [path.join(VM, 'cancello.sh'), app], { env: { ...process.env, SSH_ORIGINAL_COMMAND: cmd }, encoding: 'utf8' });
  assert.strictEqual(run('freeway', 'check').stdout.trim(), 'cancello: freeway');
  for (const cmd of ['', 'id', 'bash -i', 'check; id', 'deploy boatradar', 'rsync --server . /']) {
    assert.strictEqual(run('freeway', cmd).status, 2, cmd);
  }
  assert.strictEqual(run('x;id', 'check').status, 2);
});

test('cancello: deploy-gate-add-key limita la chiave e non chiude fuori Lorenzo', () => {
  const d = tmp();
  fs.mkdirSync(path.join(d, 'conf'));
  fs.writeFileSync(path.join(d, 'conf', 'freeway.conf'), 'HOST=x\n');
  const key = (c) => `ssh-ed25519 ${Buffer.from(String(Math.random()).repeat(4)).toString('base64').replace(/=+$/, '')} ${c}`;
  const mio = key('lorenzo');
  const fw = key('freeway_deploy');
  const ak = path.join(d, 'authorized_keys');
  fs.writeFileSync(ak, `${mio}\n${fw}\n`);
  const admin = path.join(d, 'admin-keys');
  const add = (app, input) => spawnSync('bash', [path.join(VM, 'aggiungi-chiave.sh'), app], { input, encoding: 'utf8', env: { ...process.env, AUTHORIZED_KEYS: ak, GATE_CONF_DIR: path.join(d, 'conf'), GATE_ADMIN_KEYS: admin } });
  const r = add('freeway', `﻿${fw}\r\n`);
  assert.strictEqual(r.status, 0, r.stderr);
  const righe = fs.readFileSync(ak, 'utf8').trim().split('\n');
  assert.deepStrictEqual(righe, [mio, `restrict,command="/usr/local/sbin/deploy-gate freeway" ${fw}`]);
  assert.strictEqual(fs.readFileSync(admin, 'utf8').trim(), mio.split(' ')[1], 'la chiave di Lorenzo è registrata come amministrazione');
  assert.notStrictEqual(add('freeway', mio).status, 0, 'la chiave di Lorenzo non si lega');
  const dr = key('drivenow_deploy');
  fs.appendFileSync(ak, `${dr}\n`);
  fs.writeFileSync(path.join(d, 'conf', 'drivenow.conf'), 'HOST=x\n');
  assert.strictEqual(add('drivenow', dr).status, 0, 'un\'altra chiave di progetto si lega');
  assert.notStrictEqual(add('drivenow', mio).status, 0, 'neanche con altre chiavi senza limiti in giro');
  assert.notStrictEqual(add('boatradar', fw).status, 0, 'progetto senza configurazione');
  assert.notStrictEqual(add('freeway', 'ssh-ed25519 AAAA x').status, 0);
  assert.notStrictEqual(add('freeway', `${fw}\n${mio}`).status, 0, 'una sola chiave per volta');
});

test('cancello: un file per progetto con indirizzo, container e prefisso validi', () => {
  const dir = path.join(VM, 'progetti');
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.conf'));
  for (const p of ['boatradar', 'freeway', 'quanttradingsystem', 'drivenow']) assert.ok(files.includes(`${p}.conf`), p);
  for (const f of files) {
    const app = f.replace(/\.conf$/, '');
    const v = Object.fromEntries(fs.readFileSync(path.join(dir, f), 'utf8').split('\n')
      .filter((l) => /^[A-Z_]+=/.test(l)).map((l) => [l.split('=')[0], l.slice(l.indexOf('=') + 1)]));
    assert.match(v.HOST, /^[a-z0-9][a-z0-9-]*\.@DOMINIO@$/, f);
    assert.match(v.PREFIX, /^[a-z][a-z0-9-]{1,30}$/, f);
    assert.ok(new RegExp(`^${v.PREFIX}(-[a-z0-9-]+)?:[0-9]{2,5}$`).test(v.UPSTREAM), `${f}: UPSTREAM`);
    assert.match(app, /^[a-z][a-z0-9-]{1,30}$/);
  }
});

// copia di deploy/compose.yml di BoatRadar (test/fixtures/boatradar): se BoatRadar la cambia, va ricopiata qui
test('cancello: il compose vero di BoatRadar passa (con docker compose, se c\'è)', (t) => {
  const v = spawnSync('docker', ['compose', 'version'], { encoding: 'utf8' });
  if (v.status !== 0) return t.skip('docker compose non disponibile');
  const root = path.join(__dirname, 'fixtures', 'boatradar');
  const d = tmp();
  const env = path.join(d, '.env');
  fs.writeFileSync(env, "AISSTREAM_KEY='a$b'\n");
  const c = spawnSync('docker', ['compose', '-p', 'boatradar', '-f', path.join(root, 'deploy', 'compose.yml'), '--env-file', env, 'config', '--format', 'json'], { encoding: 'utf8' });
  assert.strictEqual(c.status, 0, c.stderr);
  const f = path.join(d, 'c.json');
  fs.writeFileSync(f, c.stdout);
  const out = path.join(d, 'avvio.json');
  const r = py(['prepara', 'boatradar', 'boatradar', root, f, ALTRI, out]);
  assert.strictEqual(r.status, 0, r.stderr);
  // la configurazione con i limiti si rilegge uguale: «up -f avvio.json» avvia proprio quella controllata
  const rt = spawnSync('docker', ['compose', '-p', 'boatradar', '-f', out, 'config', '--format', 'json'], { encoding: 'utf8' });
  assert.strictEqual(rt.status, 0, rt.stderr);
  assert.deepStrictEqual(JSON.parse(rt.stdout), JSON.parse(fs.readFileSync(out, 'utf8')));
});

test('cancello: un env_file che non si legge ferma «config» (sulla VM lo legge cg-<progetto>)', (t) => {
  // deploy.sh legge il compose come utente cg-<progetto>: qui basta vedere che env_file finisce in environment,
  // cioè che il controllo vero è il permesso di lettura (provato sulla VM), non il controllo del JSON
  const v = spawnSync('docker', ['compose', 'version'], { encoding: 'utf8' });
  if (v.status !== 0) return t.skip('docker compose non disponibile');
  const d = tmp();
  fs.mkdirSync(path.join(d, 'deploy'));
  fs.writeFileSync(path.join(d, 'deploy', 'compose.yml'), 'services:\n  a:\n    image: alpine\n    env_file: /nonesiste/altro/.env\n');
  const c = spawnSync('docker', ['compose', '-p', 'boatradar', '-f', path.join(d, 'deploy', 'compose.yml'), 'config', '--format', 'json'], { encoding: 'utf8' });
  assert.notStrictEqual(c.status, 0, 'un env_file che non si legge ferma «config»');
});

test('punto 54 di BoatRadar: Caddy con stream_close_delay da progetti/boatradar.conf, niente flush_interval', () => {
  // spostato da test/stream.test.js di BoatRadar: il sito di Caddy lo scrive deploy.sh dal file del progetto
  const conf = fs.readFileSync(path.join(VM, 'progetti', 'boatradar.conf'), 'utf8');
  assert.match(conf, /^STREAM_CLOSE_DELAY=5m$/m);
  const gate = fs.readFileSync(path.join(VM, 'deploy.sh'), 'utf8');
  assert.match(gate, /reverse_proxy %s \{\\n\\t\\tstream_close_delay %s\\n\\t\}/);
  assert.doesNotMatch(gate, /flush_interval/);
});

// L'indirizzo della VM non sta mai in questa repo (è pubblica): i .conf hanno @DOMINIO@, che installa.sh sostituisce sulla VM.
const progetti = (src, dst, dominio, { cambia = false, prova = false } = {}) => spawnSync('python3',
  [path.join(VM, 'cancello.py'), 'progetti', src, dst, ...(prova ? ['--prova'] : [])],
  { encoding: 'utf8', env: { ...process.env, DOMINIO: dominio === undefined ? '' : dominio, CAMBIA_DOMINIO: cambia ? '1' : '' } });
const leggi = (f) => fs.readFileSync(f, 'utf8');

test('repo: nessun indirizzo IP pubblico scritto nei file (nemmeno con i trattini di sslip.io)', () => {
  const ip = /(?<![0-9])([0-9]{1,3})([.-])([0-9]{1,3})\2([0-9]{1,3})\2([0-9]{1,3})(?![0-9])/g;
  // indirizzi privati e speciali (esempi nei test): non dicono dov'è la VM
  const privato = (a, b) => [0, 10, 127].includes(a) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)
    || (a === 169 && b === 254);
  const files = spawnSync('git', ['ls-files'], { cwd: VM, encoding: 'utf8' }).stdout.split('\n').filter(Boolean);
  assert.ok(files.length > 5, 'git ls-files');
  for (const f of files) {
    if (/\.(pyc|png|jpg)$/.test(f)) continue;
    for (const m of leggi(path.join(VM, f)).matchAll(ip)) {
      const n = [m[1], m[3], m[4], m[5]].map(Number);
      if (n.some((x) => x > 255) || privato(n[0], n[1])) continue;
      assert.fail(`${f}: ${m[0]}`);
    }
  }
});

test('repo: nessuna chiave privata né file di chiave tra i file tracciati', () => {
  // controllo indipendente da scripts/controlla_segreti.py: nomi dei file di chiave e intestazioni delle chiavi private
  const files = spawnSync('git', ['ls-files'], { cwd: VM, encoding: 'utf8' }).stdout.split('\n').filter(Boolean);
  assert.ok(files.length > 5, 'git ls-files');
  const intestazione = new RegExp('-{5}BEGIN [A-Z0-9 ]*PRIVATE KEY');
  const corpo = Buffer.from('openssh-key-v1\0').toString('base64').slice(0, 19);
  for (const f of files) {
    const nome = path.basename(f);
    for (const r of [/_deploy(\.(?!pub$)[^.\/]+)?$/, /^id_(rsa|dsa|ecdsa|ed25519)(_sk)?$/, /\.(pem|key|ppk|p12|pfx)$/,
      /^(authorized_keys2?|admin-keys)$/]) {
      assert.doesNotMatch(nome, r, `${f}: file di chiave`);
    }
    if (!fs.existsSync(path.join(VM, f))) continue;
    const testo = fs.readFileSync(path.join(VM, f)).toString('latin1');
    assert.doesNotMatch(testo, intestazione, `${f}: chiave privata`);
    assert.ok(!testo.includes(corpo), `${f}: chiave privata OpenSSH`);
  }
});

// Segreti: scripts/controlla_segreti.py (copia identica in tutte le repo). I campioni si costruiscono qui a pezzi,
// così nemmeno questo file contiene una chiave intera.
const SEGRETI = path.join(VM, 'scripts', 'controlla_segreti.py');
const segreti = (dir, script = SEGRETI, env) => spawnSync('python3', [script, dir], { encoding: 'utf8', env });
// il filtro dei valori finti letto dallo script (FINTO): un campione che ci cade non proverebbe niente
const FINTI = (() => {
  const r = spawnSync('python3', ['-B', '-c', 'import sys; sys.path.insert(0, sys.argv[1]); import controlla_segreti as c; print(c.FINTO.pattern)',
    path.dirname(SEGRETI)], { encoding: 'utf8' });
  assert.strictEqual(r.status, 0, r.stderr);
  const p = r.stdout.trim();
  assert.ok(p.startsWith('(?i)'), p);
  return new RegExp(p.slice(4), 'i');
})();
const finta = (seme, n, hex = false) => {
  let s = '';
  for (let i = 0; s.length < n; i++) {
    const h = crypto.createHash('sha256').update(seme + i);
    s += hex ? h.digest('hex') : h.digest('base64').replace(/[^A-Za-z0-9]/g, '');
  }
  s = s.slice(0, n);
  assert.doesNotMatch(s, FINTI, `finta('${seme}'): sembra finta, cambia seme`);
  return s;
};
function repoProva(file) {
  const d = tmp();
  spawnSync('git', ['init', '-q', d]);
  for (const [f, c] of Object.entries(file)) {
    fs.mkdirSync(path.dirname(path.join(d, f)), { recursive: true });
    fs.writeFileSync(path.join(d, f), c);
  }
  spawnSync('git', ['-C', d, 'add', '-A']);
  return d;
}
const TRATTINI = '-'.repeat(5);
const privata = (tipo) => `${TRATTINI}BEGIN ${tipo}PRIVATE KEY${TRATTINI}`;
const tokenGitHub = (seme) => 'gh' + 'p_' + finta(seme, 36);
const segnalazioni = (stderr) => stderr.split('\n').filter((l) => /^\S+:[0-9]+: /.test(l));
// copia dello script in una cartella a parte, con un pezzo di sorgente cambiato (ECCEZIONI)
const SORGENTE = fs.readFileSync(SEGRETI, 'utf8');
const copiaScript = (da, a) => {
  assert.strictEqual(SORGENTE.split(da).length, 2, da);
  const f = path.join(tmp(), 'controlla_segreti.py');
  fs.writeFileSync(f, SORGENTE.replace(da, a));
  return f;
};
const conEccezione = (voce) => copiaScript('ECCEZIONI = [', `ECCEZIONI = [${voce},`);

test('segreti: la repo di oggi passa, script compreso', () => {
  const r = segreti(VM);
  assert.strictEqual(r.status, 0, r.stderr);
  const tracciati = spawnSync('git', ['ls-files'], { cwd: VM, encoding: 'utf8' }).stdout.split('\n').filter(Boolean)
    .filter((f) => fs.existsSync(path.join(VM, f)));
  assert.match(r.stdout, new RegExp(`^controlla_segreti: ${tracciati.length} file controllati, nessun segreto$`, 'm'));
});

test('segreti: una chiave finta di ogni tipo fa fallire il controllo, senza stamparla', () => {
  const v = (seme, n = 40) => finta(seme, n);
  const campioni = [
    ['chiave privata', privata('OPENSSH ')],
    ['chiave privata', privata('RSA ')],
    ['chiave privata', privata('')],
    ['chiave privata', privata('ENCRYPTED ')],
    ['chiave privata', privata('EC ')],
    ['chiave privata OpenSSH', Buffer.from('openssh-key-v1\0none').toString('base64')],
    ['chiave privata PuTTY', 'PuTTY-User-Key-File-' + '3: ssh-ed25519'],
    ['service account Google', JSON.stringify({ type: 'service_' + 'account', private_key_id: finta('sa', 40, true) })],
    ...['p', 'o', 'u', 's', 'r'].map((x) => ['token GitHub', 'gh' + x + '_' + finta(`gh${x}`, 36)]),
    ['token GitHub', 'github' + '_pat_' + finta('pat', 82)],
    ['chiave OpenAI', 'sk' + '-' + finta('oa', 48)],
    ['chiave OpenAI', 'sk' + '-proj-' + finta('proj', 100)],
    ['chiave Anthropic', 'sk' + '-ant-api03-' + finta('ant', 95)],
    ['chiave OpenRouter', 'sk' + '-or-v1-' + finta('or', 64, true)],
    ['chiave xAI', 'xai' + '-' + finta('xai', 80)],
    ['chiave Google', 'AI' + 'za' + finta('g', 35)],
    ['chiave di servizio', 'AISSTREAM_KEY=' + finta('ais', 40, true)],
    ['chiave di servizio', '"HERE_API_KEY": "' + finta('here', 43) + '"'],
    ['chiave di servizio', "ORS_API_KEY='" + finta('ors', 56, true) + "'"],
    ['chiave di servizio', 'tomtomKey: "' + finta('tt', 32) + '"'],
    ['chiave di servizio', 'CARTO_API_KEY=' + finta('carto', 40)],
    // prefissi dei framework, nomi con il servizio dentro, separatori e backtick
    ['chiave di servizio', 'VITE_HERE_API_KEY=' + v('vite')],
    ['chiave di servizio', 'REACT_APP_TOMTOM_KEY=' + v('react')],
    ['chiave di servizio', 'EXPO_PUBLIC_ORS_API_KEY="' + v('expo') + '"'],
    ['chiave di servizio', 'NEXT_PUBLIC_CARTO_TOKEN: ' + v('next')],
    ['chiave di servizio', "config.here.apiKey = '" + v('cfg') + "'"],
    ['chiave di servizio', 'tomtom-api-key: ' + v('tomtom')],
    ['chiave di servizio', 'const aisstreamKey = `' + v('bt') + '`'],
    // nome generico esatto
    ['chiave di API', 'VITE_API_KEY=' + v('vapi')],
    ['chiave di API', '{"APIKey": "' + v('aismsg') + '"}'],
    ['chiave di API', 'apikey: ' + v('apikey')],
    ['chiave di API', "api-key = '" + v('apidash') + "'"],
    ['chiave in un indirizzo', 'https://router.hereapi.com/v8/routes?api' + 'Key=' + finta('url', 43)],
    ['chiave in un indirizzo', 'https://servizio.invalid/feed?x=1&access' + '_token=' + finta('at', 40)],
    ['chiave privata in base64', Buffer.from(`${privata('RSA ')}\n${finta('b64', 64)}\n`).toString('base64')],
    ['chiave privata in base64', 'key: ' + Buffer.from(`${privata('')}\n`).toString('base64')],
  ];
  const utf16 = tokenGitHub('utf16');
  const d = repoProva({
    'prova.txt': campioni.map(([, riga]) => riga).join('\n') + '\n',
    'utf16.txt': Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(`${utf16}\n`, 'utf16le')]),
  });
  const r = segreti(d);
  assert.strictEqual(r.status, 1, r.stderr);
  campioni.forEach(([tipo, riga], i) => assert.ok(r.stderr.includes(`prova.txt:${i + 1}: ${tipo} (impronta `), `${tipo}: ${riga.slice(0, 30)}`));
  assert.match(r.stderr, /^utf16\.txt:1: token GitHub \(impronta [0-9a-f]{12}\)$/m);
  for (const x of [utf16, ...campioni.flatMap(([, riga]) => riga.match(/[A-Za-z0-9+\/=_-]{20,}/g) || [])]) {
    assert.ok(!r.stderr.includes(x), `stampato: ${x.slice(0, 8)}…`);
  }
});

test('segreti: niente falsi allarmi su segnaposto, chiavi pubbliche e binari', () => {
  const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b; };
  const pubblica = Buffer.concat([u32(11), Buffer.from('ssh-ed25519'), u32(32), Buffer.from(finta('pub', 64, true), 'hex')]);
  const righe = [
    'AISSTREAM_KEY: ${AISSTREAM_KEY:?manca il secret AISSTREAM_KEY}',
    'AISSTREAM_KEY: ${{ secrets.AISSTREAM_KEY }}',
    "AISSTREAM_KEY='chiave-di-prova'",
    'HERE_API_KEY=' + 'x'.repeat(40),
    "FILTERS_KEY = '" + finta('f', 40) + "'",
    'VITE_HERE_API_KEY=' + 'abcdefghijklmnopqrstuvwxyz' + 'ABCDEFGHIJ0123',
    'const apiKey = process.env.VITE_API_KEY',
    "API_KEY_ID = '" + finta('id', 40, true) + "'",
    "googleApiKey = '" + finta('gak', 40) + "'",
    'API_KEY=' + 'SoloLettereSenzaNessunaCifraDentroQui',
    'Le chiavi ' + 'sk-ant-… vanno nel secret, i token ' + 'gh' + 'p_… mai nel codice',
    'cert-authority sk' + '-ssh-ed25519@openssh.com',
    'class sk' + '-PasswordResetTokenRequestHandler',
    'xai' + '-SoloLettereSenzaCifreDentro',
    `${TRATTINI}BEGIN PUBLIC KEY${TRATTINI}`,
    'ca: ' + Buffer.from(`${TRATTINI}BEGIN CERTIFICATE${TRATTINI}\n${finta('cert', 64)}\n`).toString('base64'),
    'pub: ' + Buffer.from(`${TRATTINI}BEGIN PUBLIC KEY${TRATTINI}\n${finta('pk', 64)}\n`).toString('base64'),
    `ssh-ed25519 ${pubblica.toString('base64')} boatradar-deploy`,
    'task' + '-' + finta('task', 40),
    'sk' + '-proj' + '1234567890' + 'abcdefghij',
    'gh' + 'p_' + 'ABCDEFGHIJKLMNOPQRSTUVWXYZ' + '0123',
  ];
  const binario = crypto.randomBytes(4096);
  binario[0] = 0;
  const d = repoProva({ 'note.md': righe.join('\n') + '\n', 'dati.bin': binario, 'chiavi/boatradar_deploy.pub': 'x\n',
    'certs/server.pem': 'x\n', 'certs/server.key': 'x\n', 'id_ed25519.pub': 'x\n', 'deploy.sh': 'x\n',
    'chiavi/DRIVENOW_DEPLOY.PUB': 'x\n', 'scripts/post_deploy.sh': 'x\n', 'tests/test_deploy.py': 'x\n' });
  const r = segreti(d);
  assert.strictEqual(r.status, 0, r.stderr);
  assert.match(r.stdout, /10 file controllati, nessun segreto/);
});

test('segreti: i file di chiave si segnalano dal nome, anche vuoti; eccezione per un keystore di debug', () => {
  const nomi = ['id_rsa', 'id_ed25519', 'id_ecdsa_sk', 'chiavi/boatradar_deploy', 'BOATRADAR_DEPLOY', 'chiavi/freeway_deploy.key',
    'freeway_deploy.txt', 'x.ppk', 'a.p12', 'b.PFX', 'release.jks', 'android/app/debug.keystore'];
  const d = repoProva(Object.fromEntries(nomi.map((n) => [n, 'x\n'])));
  const r = segreti(d);
  assert.strictEqual(r.status, 1, r.stderr);
  assert.strictEqual(segnalazioni(r.stderr).length, nomi.length, r.stderr);
  for (const n of nomi) assert.ok(r.stderr.includes(`${n}:0: file di chiave (impronta `), n);
  const imp = crypto.createHash('sha256').update('android/app/debug.keystore').digest('hex').slice(0, 12);
  const e = segreti(d, conEccezione(`('android/app/debug.keystore', '${imp}', 'keystore di debug di Android')`));
  assert.strictEqual(e.status, 1);
  assert.strictEqual(segnalazioni(e.stderr).length, nomi.length - 1, e.stderr);
  assert.doesNotMatch(e.stderr, /debug\.keystore/);
});

test('segreti: righe lunghe e ripetitive non rallentano il controllo (niente tempo quadratico)', () => {
  // con [a-z0-9_.-]* nel nome della chiave di servizio 40 KB costavano 3 s e 1 MB oltre 10 minuti
  const lunghe = ['here-'.repeat(210000), 'ors.'.repeat(260000), 'tomtom_'.repeat(150000)];
  const d = repoProva({ 'lunghe.txt': lunghe.join('\n') + '\n',
    'chiavi.txt': `VITE_HERE_API_KEY=${finta('lenta1', 40)}\nconfig.here.apiKey = '${finta('lenta2', 40)}'\n` });
  const inizio = Date.now();
  const r = segreti(d);
  const secondi = (Date.now() - inizio) / 1000;
  assert.ok(secondi < 5, `${secondi} s`);
  assert.strictEqual(r.status, 1, r.stderr);
  assert.deepStrictEqual(segnalazioni(r.stderr).map((l) => l.replace(/ \(impronta .*/, '')),
    ['chiavi.txt:1: chiave di servizio', 'chiavi.txt:1: chiave di API', 'chiavi.txt:2: chiave di servizio',
      'chiavi.txt:2: chiave di API']);
});

test('segreti: un\'eccezione dichiarata passa, solo per quel valore; quelle inutili si segnalano', () => {
  const primo = tokenGitHub('eccezione1');
  const d = repoProva({ 'prova.txt': `${primo}\n` });
  const r = segreti(d);
  assert.strictEqual(r.status, 1, r.stderr);
  const imp = r.stderr.match(/impronta ([0-9a-f]{12})/)[1];
  const ok = segreti(d, conEccezione(`('prova.txt', '${imp}', 'campione finto del test')`));
  assert.strictEqual(ok.status, 0, ok.stderr);
  assert.doesNotMatch(ok.stderr, /non serve più/);
  fs.writeFileSync(path.join(d, 'prova.txt'), `${primo}\n${tokenGitHub('eccezione2')}\n`);
  const due = segreti(d, conEccezione(`('prova.txt', '${imp}', 'campione finto del test')`));
  assert.strictEqual(due.status, 1, 'un altro token nello stesso file');
  assert.match(due.stderr, /^prova\.txt:2: token GitHub/m);
  assert.doesNotMatch(due.stderr, /^prova\.txt:1:/m);
  const k = repoProva({ 'chiave.txt': `${privata('OPENSSH ')}\n` });
  const rk = segreti(k);
  assert.strictEqual(rk.status, 1, rk.stderr);
  const impK = rk.stderr.match(/impronta ([0-9a-f]{12})/)[1];
  assert.strictEqual(segreti(k, conEccezione(`('chiave.txt', '${impK}', 'non vale')`)).status, 1, 'le chiavi private non hanno eccezioni');
  // un'eccezione che non serve: avviso, l'uscita non cambia
  const pulita = repoProva({ 'prova.txt': 'niente\n' });
  const inutile = segreti(pulita, conEccezione(`('prova.txt', '${imp}', 'non serve più')`));
  assert.strictEqual(inutile.status, 0, inutile.stderr);
  assert.match(inutile.stderr, /ECCEZIONI, voce n\. 1 \(prova\.txt\): non serve più/);
});

test('segreti: ECCEZIONI scritta male ferma il controllo (uscita 2) senza stampare la voce', () => {
  const d = repoProva({ 'prova.txt': 'niente\n' });
  const token = tokenGitHub('al-posto-dell-impronta');
  const voce = segreti(d, conEccezione(`('prova.txt', 'a1b2c3d4e5f6', 'ok'), ('prova.txt', '${token}', 'token incollato per sbaglio')`));
  assert.strictEqual(voce.status, 2, voce.stderr);
  assert.match(voce.stderr, /ECCEZIONI, voce n\. 2: impronta non valida/);
  assert.ok(!voce.stderr.includes(token) && !voce.stdout.includes(token), 'il token non si stampa');
  assert.ok(!voce.stderr.includes('incollato'), 'la voce non si stampa');
  for (const [nome, v] of [['motivo vuoto', `('prova.txt', 'a1b2c3d4e5f6', '')`], ['percorso vuoto', `(' ', 'a1b2c3d4e5f6', 'x')`],
    ['impronta corta', `('prova.txt', 'a1b2c3d4e5f', 'x')`], ['due campi', `('prova.txt', 'a1b2c3d4e5f6')`]]) {
    assert.strictEqual(segreti(d, conEccezione(v)).status, 2, nome);
  }
  const lista = segreti(d, copiaScript('ECCEZIONI = [', "ECCEZIONI = 'non una lista' or ["));
  assert.strictEqual(lista.status, 2, lista.stderr);
  assert.match(lista.stderr, /ECCEZIONI deve essere una lista/);
  assert.doesNotMatch(lista.stderr, /Traceback/);
});

test('segreti: lo script controlla anche se stesso (un token nella copia tracciata fa fallire)', () => {
  const copiaNellaRepo = path.join('scripts', 'controlla_segreti.py');
  const d = repoProva({ [copiaNellaRepo]: SORGENTE, 'altro.txt': 'niente\n' });
  const daSola = path.join(d, copiaNellaRepo);
  assert.match(segreti(d).stdout, /2 file controllati, nessun segreto/);
  assert.match(segreti(d, daSola).stdout, /2 file controllati, nessun segreto/, 'la copia si controlla da sola');
  fs.appendFileSync(daSola, `# ${tokenGitHub('commento')}\n`);
  const n = SORGENTE.split('\n').length;
  for (const r of [segreti(d), segreti(d, daSola)]) {
    assert.strictEqual(r.status, 1, r.stderr);
    assert.deepStrictEqual(segnalazioni(r.stderr).map((l) => l.replace(/ \(impronta .*/, '')), [`${copiaNellaRepo}:${n}: token GitHub`]);
  }
});

test('segreti: un file che non si legge ferma il controllo (uscita 2) ma le segnalazioni si stampano', () => {
  const d = repoProva({ 'a.txt': `${tokenGitHub('illeggibile')}\n`, 'rotto.txt': 'x\n', 'z.txt': `${tokenGitHub('dopo')}\n` });
  // open() che fallisce su rotto.txt: da root chmod non basta
  const codice = `import builtins, runpy, sys
apri = builtins.open
def open(f, *a, **k):
    if str(f).endswith('rotto.txt'):
        raise PermissionError(13, 'Permission denied', str(f))
    return apri(f, *a, **k)
builtins.open = open
sys.argv = [sys.argv[1], sys.argv[2]]
runpy.run_path(sys.argv[0], run_name='__main__')`;
  const r = spawnSync('python3', ['-B', '-c', codice, SEGRETI, d], { encoding: 'utf8' });
  assert.strictEqual(r.status, 2, r.stderr);
  assert.match(r.stderr, /rotto\.txt: non si legge/);
  assert.match(r.stderr, /^a\.txt:1: token GitHub/m);
  assert.match(r.stderr, /^z\.txt:1: token GitHub/m, 'continua con gli altri file');
});

test('segreti: uso sbagliato e messaggi di git', () => {
  const fuori = segreti(tmp(), SEGRETI, { ...process.env, LC_ALL: 'C', LANGUAGE: 'C' });
  assert.strictEqual(fuori.status, 2, 'cartella fuori da git');
  assert.match(fuori.stderr, /git rev-parse non riuscito: .*not a git repository/i);
  assert.strictEqual(segreti(path.join(tmp(), 'non-esiste')).status, 2, 'cartella che non esiste');
  assert.strictEqual(spawnSync('python3', [SEGRETI, VM, VM], { encoding: 'utf8' }).status, 2, 'due argomenti');
});

test('segreti.yml: su push e pull request, solo lettura, niente segreti né VM; test.yml compila lo script', () => {
  const wf = fs.readFileSync(path.join(VM, '.github', 'workflows', 'segreti.yml'), 'utf8');
  assert.match(wf, /^on:\n  push:\n  pull_request:/m);
  assert.match(wf, /permissions:\n  contents: read/);
  assert.match(wf, /persist-credentials: false/);
  assert.match(wf, /python3 scripts\/controlla_segreti\.py/);
  assert.doesNotMatch(wf, /secrets\.|ssh /);
  const t = fs.readFileSync(path.join(VM, '.github', 'workflows', 'test.yml'), 'utf8');
  assert.match(t, /python3 -m py_compile cancello\.py scripts\/controlla_segreti\.py/);
});

test('progetti: @DOMINIO@ diventa il dominio dato con DOMINIO e il dominio resta in dominio', () => {
  const dst = tmp();
  const r = progetti(path.join(VM, 'progetti'), dst, 'vm.esempio.it');
  assert.strictEqual(r.status, 0, r.stderr);
  assert.strictEqual(leggi(path.join(dst, 'dominio')), 'vm.esempio.it\n');
  assert.match(leggi(path.join(dst, 'boatradar.conf')), /^HOST=boatradar\.vm\.esempio\.it$/m);
  assert.match(leggi(path.join(dst, 'quanttradingsystem.conf')), /^HOST=quant\.vm\.esempio\.it$/m);
  for (const f of fs.readdirSync(dst)) assert.doesNotMatch(leggi(path.join(dst, f)), /@DOMINIO@/, f);
  assert.strictEqual(fs.statSync(path.join(dst, 'boatradar.conf')).mode & 0o777, 0o644);
  // aggiornamento dopo, senza DOMINIO: lo rilegge dal file
  fs.writeFileSync(path.join(dst, 'boatradar.conf'), 'vecchio');
  const r2 = progetti(path.join(VM, 'progetti'), dst);
  assert.strictEqual(r2.status, 0, r2.stderr);
  assert.match(leggi(path.join(dst, 'boatradar.conf')), /^HOST=boatradar\.vm\.esempio\.it$/m);
});

test('progetti: aggiornando una VM di prima prende il dominio dagli HOST già installati', () => {
  const dst = tmp();
  fs.writeFileSync(path.join(dst, 'boatradar.conf'), 'HOST=boatradar.vm-prima.sslip.io\nUPSTREAM=boatradar:8765\n');
  fs.writeFileSync(path.join(dst, 'freeway.conf'), 'HOST=freeway.vm-prima.sslip.io\n');
  fs.writeFileSync(path.join(dst, 'admin-keys'), 'ssh-ed25519 AAAA mio\n');
  const r = progetti(path.join(VM, 'progetti'), dst);
  assert.strictEqual(r.status, 0, r.stderr);
  assert.strictEqual(leggi(path.join(dst, 'dominio')), 'vm-prima.sslip.io\n');
  assert.match(leggi(path.join(dst, 'drivenow.conf')), /^HOST=drivenow\.vm-prima\.sslip\.io$/m);
  assert.strictEqual(leggi(path.join(dst, 'admin-keys')), 'ssh-ed25519 AAAA mio\n', 'admin-keys non toccato');
});

test('progetti: senza dominio, con un dominio non valido o con domini diversi già installati non installa niente', () => {
  const vuota = tmp();
  assert.notStrictEqual(progetti(path.join(VM, 'progetti'), vuota).status, 0, 'nessun dominio');
  assert.deepStrictEqual(fs.readdirSync(vuota), []);
  for (const d of ['a;rm -rf /', 'x', '-a.b', 'a..b', 'A.B', 'a.b/c', 'a.b\nHOST=x.y', `${'a'.repeat(64)}.it`,
    `${'a'.repeat(60)}.${'b'.repeat(60)}.${'c'.repeat(50)}.it`]) {
    const dst = tmp();
    assert.notStrictEqual(progetti(path.join(VM, 'progetti'), dst, d).status, 0, JSON.stringify(d));
    assert.deepStrictEqual(fs.readdirSync(dst), [], JSON.stringify(d));
  }
  const due = tmp();
  fs.writeFileSync(path.join(due, 'boatradar.conf'), 'HOST=boatradar.uno.sslip.io\n');
  fs.writeFileSync(path.join(due, 'freeway.conf'), 'HOST=freeway.due.sslip.io\n');
  assert.notStrictEqual(progetti(path.join(VM, 'progetti'), due).status, 0, 'domini diversi: meglio chiedere');
});

test('progetti: rifiuta file con HOST senza @DOMINIO@ o con nomi non validi', () => {
  for (const [nome, testo] of [['boatradar.conf', 'HOST=boatradar.vm.esempio.it\n'], ['boatradar.conf', 'UPSTREAM=x:1\n'],
    ['boatradar.conf', 'HOST=a.@DOMINIO@\nHOST=b.@DOMINIO@\n'], ['A.conf', 'HOST=a.@DOMINIO@\n'],
    ['x y.conf', 'HOST=x.@DOMINIO@\n']]) {
    const src = tmp();
    fs.writeFileSync(path.join(src, nome), testo);
    const dst = tmp();
    assert.notStrictEqual(progetti(src, dst, 'vm.esempio.it').status, 0, `${nome}: ${testo}`);
    assert.deepStrictEqual(fs.readdirSync(dst), []);
  }
});

test('progetti: un DOMINIO diverso da quello salvato serve CAMBIA_DOMINIO=1; --prova non scrive niente', () => {
  const dst = tmp();
  assert.strictEqual(progetti(path.join(VM, 'progetti'), dst, 'vm.esempio.it', { prova: true }).status, 0);
  assert.deepStrictEqual(fs.readdirSync(dst), [], '--prova non scrive');
  assert.strictEqual(progetti(path.join(VM, 'progetti'), dst, 'vm.esempio.it').status, 0);
  const prima = leggi(path.join(dst, 'boatradar.conf'));
  const r = progetti(path.join(VM, 'progetti'), dst, 'vm.esempo.it');
  assert.notStrictEqual(r.status, 0, 'errore di battitura');
  assert.match(r.stderr, /CAMBIA_DOMINIO/);
  assert.strictEqual(leggi(path.join(dst, 'boatradar.conf')), prima);
  assert.strictEqual(progetti(path.join(VM, 'progetti'), dst, 'vm.esempio.it').status, 0, 'lo stesso dominio va bene');
  assert.strictEqual(progetti(path.join(VM, 'progetti'), dst, 'vm2.esempio.it', { cambia: true }).status, 0);
  assert.match(leggi(path.join(dst, 'boatradar.conf')), /^HOST=boatradar\.vm2\.esempio\.it$/m);
});

test('progetti: un file dominio non valido non ripiega sugli HOST; HOST installati con CRLF vanno bene', () => {
  const dst = tmp();
  fs.writeFileSync(path.join(dst, 'dominio'), 'non valido!\n');
  fs.writeFileSync(path.join(dst, 'boatradar.conf'), 'HOST=boatradar.vm.esempio.it\n');
  assert.notStrictEqual(progetti(path.join(VM, 'progetti'), dst).status, 0);
  assert.strictEqual(leggi(path.join(dst, 'boatradar.conf')), 'HOST=boatradar.vm.esempio.it\n');
  const crlf = tmp();
  fs.writeFileSync(path.join(crlf, 'boatradar.conf'), 'HOST=boatradar.vm.esempio.it\r\nPREFIX=boatradar\r\n');
  const r = progetti(path.join(VM, 'progetti'), crlf);
  assert.strictEqual(r.status, 0, r.stderr);
  assert.strictEqual(leggi(path.join(crlf, 'dominio')), 'vm.esempio.it\n');
});

test('progetti: il messaggio con domini diversi già installati lo dice', () => {
  const dst = tmp();
  fs.writeFileSync(path.join(dst, 'boatradar.conf'), 'HOST=boatradar.uno.sslip.io\n');
  fs.writeFileSync(path.join(dst, 'freeway.conf'), 'HOST=freeway.due.sslip.io\n');
  assert.match(progetti(path.join(VM, 'progetti'), dst).stderr, /domini diversi/);
});

// Workflow comuni (.github/workflows/: deploy-progetto, sentinella, guardia-sentinella, chiavi-render, staffetta-render).
// Letti come testo, senza librerie; i passi con logica si eseguono con bash vero, con curl, gh e sleep finti nel PATH
// (niente rete, niente VM). I campioni di valori si costruiscono a pezzi.
const COMUNI = ['deploy-progetto.yml', 'sentinella.yml', 'guardia-sentinella.yml', 'chiavi-render.yml', 'staffetta-render.yml'];
const wfTesto = (nome) => leggi(path.join(VM, '.github', 'workflows', nome));
const senzaCommenti = (t) => t.split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');
const POSTI = ['VALORE_1', 'VALORE_2', 'VALORE_3', 'VALORE_4'];
const SECRET_ATTESI = {
  'deploy-progetto.yml': ['VM_HOST', 'VM_SSH_KEY', ...POSTI],
  'sentinella.yml': ['VM_HOST'],
  'guardia-sentinella.yml': [],
  'chiavi-render.yml': ['RENDER_API_KEY', ...POSTI],
  'staffetta-render.yml': ['RENDER_API_KEY', 'VM_HOST'],
};

// sezione «on:» (le righe fino alla prossima chiave di primo livello)
function sezioneOn(nome) {
  const m = wfTesto(nome).match(/^on:\n((?:[ \t].*\n|\n)*)/m);
  assert.ok(m, `${nome}: manca on:`);
  return m[1];
}

// i passi con un blocco run: {name, run} (run senza l'indentazione del blocco)
function passi(nome) {
  const righe = wfTesto(nome).split('\n');
  const out = [];
  let corrente = '';
  for (let i = 0; i < righe.length; i++) {
    let m = righe[i].match(/^\s*- name: (.*)$/);
    if (m) { corrente = m[1].replace(/^["']|["']$/g, ''); continue; }
    if (/^\s*- uses:/.test(righe[i])) corrente = '';
    m = righe[i].match(/^(\s*)run: ([|>][-+]?)\s*$/);
    if (m) {
      const corpo = [];
      let j = i + 1;
      while (j < righe.length && (righe[j].trim() === '' || righe[j].search(/\S/) > m[1].length)) corpo.push(righe[j++]);
      const base = Math.min(...corpo.filter((l) => l.trim()).map((l) => l.search(/\S/)));
      out.push({ name: corrente, run: corpo.map((l) => l.slice(base)).join('\n') });
      i = j - 1;
      continue;
    }
    m = righe[i].match(/^(\s*)run: (\S.*)$/);
    if (m) out.push({ name: corrente, run: m[2] });
  }
  return out;
}
const passo = (nome, titolo) => {
  const p = passi(nome).find((x) => x.name === titolo);
  assert.ok(p, `${nome}: manca il passo «${titolo}»`);
  return p.run;
};

// una variabile d'ambiente del job scritta come blocco «NOME: |»
function envBlocco(nome, variabile) {
  const righe = wfTesto(nome).split('\n');
  const i = righe.findIndex((l) => l.trim() === `${variabile}: |`);
  assert.ok(i >= 0, `${nome}: manca ${variabile}`);
  const ind = righe[i].search(/\S/);
  const corpo = [];
  for (let j = i + 1; j < righe.length && (righe[j].trim() === '' || righe[j].search(/\S/) > ind); j++) corpo.push(righe[j]);
  const base = Math.min(...corpo.filter((l) => l.trim()).map((l) => l.search(/\S/)));
  return corpo.map((l) => l.slice(base)).join('\n');
}

test('workflow comuni: ognuno risponde solo a workflow_call', () => {
  for (const f of COMUNI) {
    const chiavi = [...sezioneOn(f).matchAll(/^  ([A-Za-z_]+):/gm)].map((m) => m[1]);
    assert.deepStrictEqual(chiavi, ['workflow_call'], f);
  }
});

test('workflow comuni: secret dichiarati esattamente, mai «secrets: inherit», nessun secret fuori elenco', () => {
  for (const f of COMUNI) {
    const on = sezioneOn(f);
    const blocco = on.match(/^ {4}secrets:\n((?: {6,}.*\n|\n)*)/m);
    const dichiarati = blocco ? [...blocco[1].matchAll(/^ {6}([A-Z][A-Z0-9_]*):/gm)].map((m) => m[1]) : [];
    assert.deepStrictEqual(dichiarati.sort(), [...SECRET_ATTESI[f]].sort(), f);
    const t = senzaCommenti(wfTesto(f));
    assert.doesNotMatch(t, /secrets:\s*inherit/, `${f}: secrets: inherit`);
    for (const m of t.matchAll(/secrets\.([A-Za-z0-9_]+)/g)) {
      assert.ok(SECRET_ATTESI[f].includes(m[1]), `${f}: secrets.${m[1]} non è dichiarato`);
    }
    for (const s of dichiarati) assert.match(on, new RegExp(`${s}:\\n(?: {8}.*\\n)*? {8}required: false`), `${f}: ${s} required: false`);
  }
});

test('workflow comuni: nessun ${{ }} dentro i blocchi run: (ingressi e secret passano da env:)', () => {
  for (const f of COMUNI) {
    const p = passi(f);
    assert.ok(p.length > 0, f);
    for (const { name, run } of p) assert.doesNotMatch(run, /\$\{\{/, `${f}: «${name}»`);
  }
});

test('workflow comuni: permissions e timeout-minutes su ogni job; la sentinella sta nei 360 minuti di GitHub', () => {
  for (const f of COMUNI) {
    const jobs = wfTesto(f).split(/^jobs:\n/m)[1].split(/^ {2}(?=[A-Za-z_][\w-]*:\s*$)/m).filter(Boolean);
    assert.ok(jobs.length >= 1, f);
    for (const j of jobs) {
      assert.match(j, /^ {4}permissions:/m, `${f}: permissions`);
      assert.match(j, /^ {4}timeout-minutes: [0-9]+$/m, `${f}: timeout-minutes`);
    }
  }
  const s = wfTesto('sentinella.yml');
  const timeout = Number(s.match(/^ {4}timeout-minutes: ([0-9]+)$/m)[1]);
  const durata = Number(s.match(/DURATA: \$\{\{ inputs\.durata \|\| '([0-9]+)' \}\}/)[1]);
  assert.ok(durata / 60 + 10 < timeout && timeout <= 360, `${durata} s, timeout ${timeout}`);
  assert.match(passo('sentinella.yml', 'Controlla il secret VM_HOST'), /DURATA \/ 60 \+ 10 \)\) -lt 355/);
});

test('workflow comuni: maschera dell\'IP con i trattini; il riepilogo non scrive indirizzi', () => {
  for (const f of COMUNI) {
    const t = wfTesto(f);
    if (/secrets\.VM_HOST/.test(senzaCommenti(t))) {
      assert.ok(t.includes('::add-mask::${VM_HOST//./-}'), `${f}: manca add-mask`);
      assert.ok(t.includes('[ -z "$VM_HOST" ] || echo "::add-mask::${VM_HOST//./-}"'), `${f}: add-mask solo con VM_HOST`);
    }
    for (const riga of t.split('\n')) {
      if (riga.includes('GITHUB_STEP_SUMMARY')) assert.doesNotMatch(riga, /API_HOST|sslip|VM_HOST/, `${f}: ${riga.trim()}`);
    }
  }
});

test('workflow comuni: il deploy parla al cancello solo con check e deploy e non installa niente sulla VM', () => {
  const t = wfTesto('deploy-progetto.yml');
  const righe = senzaCommenti(t).split('\n').filter((l) => /\bssh\b/.test(l) && l.includes('"$VM_USER@$VM_HOST"'));
  assert.ok(righe.length >= 2, 'ssh al cancello');
  for (const r of righe) assert.match(r, /"\$VM_USER@\$VM_HOST" (check|deploy)\b/, r.trim());
  assert.doesNotMatch(t, /installa\.sh|bootstrap\.sh/);
  for (const r of senzaCommenti(t).split('\n')) {
    if (/\bsudo\b/.test(r)) assert.match(r.trim(), /^echo /, `sudo fuori da un messaggio: ${r.trim()}`);
  }
  assert.doesNotMatch(senzaCommenti(t), /\bscp\b|\brsync\b/);
});

test('workflow comuni: nessun nome di progetto, ID di servizio Render o indirizzo onrender.com', () => {
  for (const f of COMUNI) {
    const t = wfTesto(f);
    assert.doesNotMatch(t, /boatradar|freeway|drivenow|quant/i, f);
    assert.doesNotMatch(t, /srv-[a-z0-9]{10,}/, f);
    assert.doesNotMatch(t, /onrender\.com/, f);
  }
});

test('workflow comuni: la sentinella rimette in coda se stessa e lancia la guardia alla fine; la guardia toglie le bloccate', () => {
  const s = wfTesto('sentinella.yml');
  assert.ok(s.includes('gh workflow run "$FILE_SENTINELLA"'));
  const passiS = passi('sentinella.yml');
  const ultimo = passiS[passiS.length - 1];
  assert.strictEqual(ultimo.name, 'Controlla la coda alla fine');
  assert.match(ultimo.run, /gh workflow run "\$FILE_GUARDIA" --ref "\$GITHUB_REF_NAME" -f dopo="\$GITHUB_RUN_ID"/);
  assert.match(ultimo.run, /accoda[\s\S]*gh workflow run "\$FILE_GUARDIA"/);
  const g = wfTesto('guardia-sentinella.yml');
  assert.match(g, /togli_bloccate\(\)/);
  assert.match(g, /togli_bloccate "\$bloccate"/);
  assert.match(g, /force-cancel/);
  assert.ok(g.includes('gh workflow run "$FILE_SENTINELLA" --ref "$RAMO"'));
});

test('test.yml: actionlint con versione e impronta controllata (sha256sum -c)', () => {
  const t = wfTesto('test.yml');
  assert.match(t, /ACTIONLINT_VERSIONE: "?[0-9]+\.[0-9]+\.[0-9]+"?/);
  assert.match(t, /ACTIONLINT_SHA256: /);
  assert.match(t, /sha256sum -c/);
  assert.match(t, /actionlint_\$\{ACTIONLINT_VERSIONE\}_linux_amd64\.tar\.gz/);
  assert.match(t, /tar -xzf "\$RUNNER_TEMP\/actionlint\.tar\.gz" -C "\$RUNNER_TEMP"/);
  assert.match(t, /actionlint" \.github\/workflows\/\*\.yml/);
  assert.ok(t.indexOf('name: Test') < t.indexOf('name: actionlint'), 'actionlint dopo «Test»');
  assert.match(t, /python3 -m py_compile cancello\.py scripts\/controlla_segreti\.py/);
});

test('README: i workflow comuni sono descritti con SHA e tag', () => {
  const r = leggi(path.join(VM, 'README.md'));
  assert.match(r, /Workflow comuni/);
  for (const f of COMUNI) assert.ok(r.includes(f), `README: ${f}`);
  assert.match(r, /@<SHA/);
  assert.match(r, /v1/);
});

// Comportamento: i blocchi run: veri con bash, curl, gh e sleep finti.
const haBash = spawnSync('bash', ['--version']).status === 0 && spawnSync('jq', ['--version']).status === 0;
const FINTI_SH = {
  // curl: registra il metodo e l'indirizzo, risponde dalla tabella FAKE_RISPOSTE (righe «percorso<TAB>corpo»; senza corpo
  // = errore) e, per l'API di Render, come un servizio chiamato FAKE_NOME_SERVIZIO
  curl: `#!/usr/bin/env bash
out=""; metodo=GET; url=""; dati=""
while [ $# -gt 0 ]; do
  case "$1" in
    -o) out="$2"; shift ;;
    -X) metodo="$2"; shift ;;
    --data-binary) dati="$2"; shift ;;
    -w|-H|--max-time|--retry|--data|-K) shift ;;
    http*) url="$1" ;;
  esac
  shift
done
echo "$metodo $url" >> "$FAKE_LOG"
if [ "$dati" = "@-" ]; then cat >> "$FAKE_LOG_CORPI"; echo >> "$FAKE_LOG_CORPI"; fi
case "$url" in
  https://api.render.com/*)
    corpo='{}'; codice=200
    case "$metodo $url" in
      "GET "*/env-vars/*) if [ -n "\${FAKE_VALORE:-}" ]; then corpo="{\\"value\\": \\"$FAKE_VALORE\\"}"; else codice=404; fi ;;
      "GET "*) corpo="{\\"name\\": \\"$FAKE_NOME_SERVIZIO\\"}" ;;
      "POST "*) codice=201 ;;
    esac
    [ -z "$out" ] || printf '%s' "$corpo" > "$out"
    printf '%s' "$codice"
    exit 0 ;;
esac
if [ -z "$url" ]; then printf '200'; exit 0; fi
percorso="/\${url#https://*/}"
while IFS=$'\\t' read -r p b; do
  if [ "$p" = "$percorso" ] && [ -n "$b" ]; then
    if [ -n "$out" ]; then printf '%s' "$b" > "$out"; else printf '%s' "$b"; fi
    exit 0
  fi
done <<< "\${FAKE_RISPOSTE:-}"
exit 22
`,
  gh: `#!/usr/bin/env bash
echo "gh $*" >> "$FAKE_LOG"
case "$*" in
  "repo view"*) echo false ;;
  "run list"*) echo 1 ;;
esac
exit 0
`,
  sleep: '#!/usr/bin/env bash\nexit 0\n',
};

function prova(script, env = {}) {
  const d = tmp();
  const bin = path.join(d, 'bin');
  fs.mkdirSync(bin);
  for (const [n, c] of Object.entries(FINTI_SH)) fs.writeFileSync(path.join(bin, n), c, { mode: 0o755 });
  const lavoro = path.join(d, 'lavoro');
  fs.mkdirSync(path.join(lavoro, 'deploy'), { recursive: true });
  const f = path.join(d, 'passo.sh');
  fs.writeFileSync(f, script);
  const log = path.join(d, 'log.txt');
  const corpi = path.join(d, 'corpi.txt');
  const riepilogo = path.join(d, 'riepilogo.md');
  for (const x of [log, corpi, riepilogo]) fs.writeFileSync(x, '');
  const r = spawnSync('bash', ['-e', f], {
    cwd: lavoro, encoding: 'utf8',
    env: { PATH: `${bin}:${process.env.PATH}`, HOME: d, RUNNER_TEMP: d, GITHUB_STEP_SUMMARY: riepilogo, GITHUB_ENV: path.join(d, 'env'),
      FAKE_LOG: log, FAKE_LOG_CORPI: corpi, ...env },
  });
  return { r, tutto: `${r.stdout}${r.stderr}`, log: leggi(log), corpi: leggi(corpi), riepilogo: leggi(riepilogo),
    env: () => leggi(path.join(lavoro, 'deploy', '.env')) };
}
const pezzi = (...p) => p.join('');
const T1 = pezzi('Ab3', 'dE5', 'gH7', 'jK9', 'mN2', 'pQ4', 'sT6');   // 21 caratteri
const T2 = pezzi('Zy8', 'xW6', 'vU4');                                 // 9 caratteri

test('deploy-progetto: .env con valori fra apici, obbligatorie e lunghezza minima', { skip: !haBash }, () => {
  const run = passo('deploy-progetto.yml', "File .env dell'app");
  const base = { CHIAVI: 'CHIAVE_A CHIAVE_B', OBBLIGATORIE: 'CHIAVE_A', LUNGHEZZA_MINIMA: '16', VALORI: '', VALORE_1: T1, VALORE_2: '' };
  const ok = prova(run, base);
  assert.strictEqual(ok.r.status, 0, ok.tutto);
  assert.strictEqual(ok.env(), `CHIAVE_A='${T1}'\n`, 'la facoltativa vuota non scrive niente');
  assert.doesNotMatch(ok.tutto, new RegExp(T1));
  assert.strictEqual(prova(run, { ...base, VALORE_1: '' }).r.status, 1, 'obbligatoria mancante');
  const corta = prova(run, { ...base, VALORE_1: T2 });
  assert.strictEqual(corta.r.status, 1, 'obbligatoria troppo corta');
  assert.doesNotMatch(corta.tutto, new RegExp(T2));
  assert.strictEqual(prova(run, { ...base, LUNGHEZZA_MINIMA: '0', VALORE_1: 'x' }).r.status, 0, 'senza minimo basta un carattere');
  const due = prova(run, { ...base, VALORE_2: pezzi('Qq1', 'Ww2') });
  assert.strictEqual(due.env(), `CHIAVE_A='${T1}'\nCHIAVE_B='${pezzi('Qq1', 'Ww2')}'\n`);
});

test('deploy-progetto: un apice o un a capo nel valore ferma il workflow senza stamparlo', { skip: !haBash }, () => {
  const run = passo('deploy-progetto.yml', "File .env dell'app");
  for (const valore of [pezzi(T2, "'", T2), `${T2}\n${T2}`, `${T2}\r${T2}`]) {
    const r = prova(run, { CHIAVI: 'CHIAVE_A', OBBLIGATORIE: '', LUNGHEZZA_MINIMA: '0', VALORI: '', VALORE_1: valore });
    assert.strictEqual(r.r.status, 1, JSON.stringify(valore));
    assert.match(r.tutto, /apice o un a capo/);
    assert.doesNotMatch(r.tutto, new RegExp(T2), 'il valore non si stampa');
  }
  const v = prova(run, { CHIAVI: '', OBBLIGATORIE: '', LUNGHEZZA_MINIMA: '0', VALORI: `NON_SEGRETO=${T2}'${T2}` });
  assert.strictEqual(v.r.status, 1, 'anche «valori»');
});

test('deploy-progetto: nomi di chiavi non validi, riservati o più di 4 fermano il workflow', { skip: !haBash }, () => {
  const run = passo('deploy-progetto.yml', "File .env dell'app");
  const base = { OBBLIGATORIE: '', LUNGHEZZA_MINIMA: '0', VALORI: '', VALORE_1: T1, VALORE_2: T1, VALORE_3: T1, VALORE_4: T1 };
  for (const chiavi of ['minuscolo', '1INIZIA', 'CON-TRATTINO', 'A B C D E', 'PATH', 'VM_HOST', 'RENDER_API_KEY', 'CHIAVI', 'VALORE_1', 'A;ls']) {
    const r = prova(run, { ...base, CHIAVI: chiavi });
    assert.strictEqual(r.r.status, 1, chiavi);
  }
  assert.strictEqual(prova(run, { ...base, CHIAVI: 'A B C D' }).r.status, 0, 'quattro vanno bene');
  assert.strictEqual(prova(run, { ...base, CHIAVI: 'A', OBBLIGATORIE: 'ALTRA' }).r.status, 1, 'obbligatoria non in chiavi');
  assert.strictEqual(prova(run, { ...base, CHIAVI: 'A', OBBLIGATORIE: 'x y' }).r.status, 1, 'obbligatoria non valida');
  assert.strictEqual(prova(run, { ...base, CHIAVI: '', LUNGHEZZA_MINIMA: 'sedici' }).r.status, 1, 'lunghezza non numerica');
});

test('deploy-progetto: «valori» si scrivono, anche quelli con = dentro, e le righe storte fermano il workflow', { skip: !haBash }, () => {
  const run = passo('deploy-progetto.yml', "File .env dell'app");
  const base = { CHIAVI: '', OBBLIGATORIE: '', LUNGHEZZA_MINIMA: '0' };
  const r = prova(run, { ...base, VALORI: 'PRIMO=uno\n\nSECONDO=a=b c\nVUOTO=\n' });
  assert.strictEqual(r.r.status, 0, r.tutto);
  assert.strictEqual(r.env(), "PRIMO='uno'\nSECONDO='a=b c'\n");
  assert.strictEqual(prova(run, { ...base, VALORI: 'senza uguale' }).r.status, 1);
  assert.strictEqual(prova(run, { ...base, VALORI: 'minuscolo=1' }).r.status, 1);
});

test('deploy-progetto: gli ingressi strani si rifiutano', { skip: !haBash }, () => {
  const run = passo('deploy-progetto.yml', 'Controlla gli ingressi');
  const ok = { APP: 'esempio', HOST: '', API_HOST: '', VM_USER: 'ubuntu' };
  assert.strictEqual(prova(run, ok).r.status, 0);
  assert.strictEqual(prova(run, { ...ok, HOST: 'altro', API_HOST: 'api.esempio.test' }).r.status, 0);
  for (const guasto of [{ APP: 'Esempio' }, { APP: 'a b' }, { VM_USER: '-oProxyCommand=x' }, { HOST: 'A.B' }, { API_HOST: 'a b' }]) {
    assert.strictEqual(prova(run, { ...ok, ...guasto }).r.status, 1, JSON.stringify(guasto));
  }
});

test('deploy-progetto: i controlli confrontano esattamente «percorso=corpo» e il riepilogo non scrive l\'indirizzo', { skip: !haBash }, () => {
  const run = passo('deploy-progetto.yml', 'Controllo');
  const base = { APP: 'esempio', HOST: '', API_HOST: 'api.esempio.test', VM_HOST: '',
    CONTROLLI: '/stato\n/\n/admin={"locked": true}\n' };
  const giusto = '/stato\t{"n": 1}\n/\tpagina\n/admin\t{"locked": true}';
  const ok = prova(run, { ...base, FAKE_RISPOSTE: giusto });
  assert.strictEqual(ok.r.status, 0, ok.tutto);
  assert.match(ok.riepilogo, /\{"n": 1\}/, 'il corpo del primo controllo');
  assert.doesNotMatch(ok.riepilogo, /esempio\.test|sslip/);
  for (const sbagliato of ['/admin\t{"locked":true}', '/admin\t{"locked": true} ', '/admin\t{"locked": false}']) {
    const r = prova(run, { ...base, FAKE_RISPOSTE: `/stato\tx\n/\tx\n${sbagliato}` });
    assert.strictEqual(r.r.status, 1, sbagliato);
  }
  assert.strictEqual(prova(run, { ...base, FAKE_RISPOSTE: '/stato\tx\n/admin\t{"locked": true}' }).r.status, 1, 'manca «/»');
  const vm = prova(run, { ...base, API_HOST: '', HOST: 'altro', VM_HOST: '10.0.0.7', CONTROLLI: '/stato', FAKE_RISPOSTE: '/stato\tok' });
  assert.strictEqual(vm.r.status, 0, vm.tutto);
  assert.match(vm.log, /https:\/\/altro\.10-0-0-7\.sslip\.io\/stato/, 'host sslip.io dal secret');
  assert.doesNotMatch(vm.riepilogo, /10-0-0-7|10\.0\.0\.7/);
});

test('chiavi-render: ogni nome prende il suo posto VALORE_i e arriva al PUT col valore giusto', { skip: !haBash }, () => {
  const run = passo('chiavi-render.yml', 'Copia le chiavi su Render');
  const base = { RENDER_API: 'https://api.render.com/v1', RENDER_SERVICE_ID: 'srv-prova', RENDER_SERVICE_NAME: 'Servizio',
    FAKE_NOME_SERVIZIO: 'Servizio', EVENTO: 'workflow_dispatch', RENDER_API_KEY: pezzi('rk', '-', T1),
    CHIAVI: 'NOME_A NOME_B', OBBLIGATORIE: 'NOME_A', VALORE_1: T1, VALORE_2: T2 };
  const r = prova(run, base);
  assert.strictEqual(r.r.status, 0, r.tutto);
  assert.match(r.log, /PUT https:\/\/api\.render\.com\/v1\/services\/srv-prova\/env-vars\/NOME_A/);
  assert.match(r.log, /PUT https:\/\/api\.render\.com\/v1\/services\/srv-prova\/env-vars\/NOME_B/);
  const corpi = r.corpi.split(/\n(?=\{)/).map((c) => JSON.parse(c)).filter((c) => 'value' in c).map((c) => c.value);
  assert.deepStrictEqual(corpi, [T1, T2], 'NOME_A = VALORE_1, NOME_B = VALORE_2');
  assert.match(r.log, /POST .*\/deploys/);
  assert.doesNotMatch(r.tutto, new RegExp(`${T1}|${T2}|${base.RENDER_API_KEY}`), 'niente valori nei log');
  const uguale = prova(run, { ...base, FAKE_VALORE: T1, CHIAVI: 'NOME_A', VALORE_2: '' });
  assert.strictEqual(uguale.r.status, 0, uguale.tutto);
  assert.doesNotMatch(uguale.log, /PUT|POST/, 'già uguale: niente scrittura né deploy');
  const vuoto = prova(run, { ...base, VALORE_2: '' });
  assert.strictEqual(vuoto.r.status, 0, 'facoltativa vuota: avviso');
  assert.doesNotMatch(vuoto.log, /env-vars\/NOME_B/);
});

test('chiavi-render: servizio sbagliato, chiavi mancanti o nomi non validi non scrivono niente', { skip: !haBash }, () => {
  const run = passo('chiavi-render.yml', 'Copia le chiavi su Render');
  const base = { RENDER_API: 'https://api.render.com/v1', RENDER_SERVICE_ID: 'srv-prova', RENDER_SERVICE_NAME: 'Servizio',
    FAKE_NOME_SERVIZIO: 'Servizio', EVENTO: 'workflow_dispatch', RENDER_API_KEY: 'k', CHIAVI: 'NOME_A', OBBLIGATORIE: 'NOME_A', VALORE_1: T1 };
  const altro = prova(run, { ...base, FAKE_NOME_SERVIZIO: 'Altro' });
  assert.strictEqual(altro.r.status, 1, 'il servizio ha un altro nome');
  assert.doesNotMatch(altro.log, /PUT|POST/);
  assert.strictEqual(prova(run, { ...base, VALORE_1: '' }).r.status, 1, 'obbligatoria mancante');
  assert.strictEqual(prova(run, { ...base, RENDER_API_KEY: '' }).r.status, 1, 'a mano senza chiave API');
  assert.strictEqual(prova(run, { ...base, RENDER_API_KEY: '', EVENTO: 'push' }).r.status, 0, 'al push solo un avviso');
  assert.strictEqual(prova(run, { ...base, RENDER_SERVICE_ID: '' }).r.status, 0, 'servizio non ancora creato');
  assert.strictEqual(prova(run, { ...base, CHIAVI: '' }).r.status, 0, 'nessuna chiave');
  for (const chiavi of ['minuscolo', 'PATH', 'RENDER_API_KEY', 'A B C D E']) {
    assert.strictEqual(prova(run, { ...base, CHIAVI: chiavi, OBBLIGATORIE: '' }).r.status, 1, chiavi);
  }
});

test('staffetta-render: scrive la variabile con l\'indirizzo giusto, solo se è cambiata', { skip: !haBash }, () => {
  const run = passo('staffetta-render.yml', 'Scrivi la variabile su Render');
  const base = { RENDER_API: 'https://api.render.com/v1', RENDER_SERVICE_ID: 'srv-prova', RENDER_SERVICE_NAME: 'Servizio',
    FAKE_NOME_SERVIZIO: 'Servizio', VARIABILE: 'URL_VM', HOST: 'altro', PERCORSO: '/salute', API_HOST: '', EVENTO: 'workflow_dispatch',
    RENDER_API_KEY: 'k', VM_HOST: '10.0.0.7' };
  const r = prova(run, base);
  assert.strictEqual(r.r.status, 0, r.tutto);
  assert.match(r.log, /PUT .*\/env-vars\/URL_VM/);
  assert.match(r.corpi, /"value": "https:\/\/altro\.10-0-0-7\.sslip\.io\/salute"/);
  assert.match(r.log, /POST .*\/deploys/);
  assert.match(r.tutto, /::add-mask::10-0-0-7/);
  const uguale = prova(run, { ...base, FAKE_VALORE: 'https://altro.10-0-0-7.sslip.io/salute' });
  assert.strictEqual(uguale.r.status, 0, uguale.tutto);
  assert.doesNotMatch(uguale.log, /PUT|POST/, 'già uguale: nessun deploy');
  const dominio = prova(run, { ...base, API_HOST: 'api.esempio.test', VM_HOST: '' });
  assert.strictEqual(dominio.r.status, 0, dominio.tutto);
  assert.match(dominio.corpi, /"value": "https:\/\/api\.esempio\.test\/salute"/);
  assert.strictEqual(prova(run, { ...base, FAKE_NOME_SERVIZIO: 'Altro' }).r.status, 1, 'il servizio ha un altro nome');
  assert.strictEqual(prova(run, { ...base, VM_HOST: '' }).r.status, 1, 'a mano senza VM_HOST');
  assert.strictEqual(prova(run, { ...base, VM_HOST: '', EVENTO: 'push' }).r.status, 0, 'al push solo un avviso');
  assert.strictEqual(prova(run, { ...base, PERCORSO: '/a b' }).r.status, 1, 'percorso non valido');
});

test('sentinella: l\'indirizzo di Render è host senza https:// né «/» finale più il percorso; con la VM su non lo sveglia', { skip: !haBash }, () => {
  const run = passo('sentinella.yml', 'Controlli fino alla prossima esecuzione');
  const base = { ACCODA: envBlocco('sentinella.yml', 'ACCODA'), FILE_SENTINELLA: 'sentinella.yml', VM_APPS: 'app/stato\n',
    VM_HOST: '10.0.0.7', API_HOST: '', CONTROLLO_JQ: '', RENDER_PERCORSO: '/salute', RIEPILOGO_JQ: '{server: $u, stato: "risponde"}',
    TITLE: 'Titolo', TESTO_ISSUE: 'Testo', INTERVALLO: '1', DURATA: '0', GH_REPO: 'x/y', OWNER: 'x', GITHUB_REF_NAME: 'main' };
  for (const host of ['render.esempio.test', 'HTTPS://render.esempio.test///', 'https://render.esempio.test/']) {
    const giu = prova(run, { ...base, RENDER_HOST: host });
    assert.strictEqual(giu.r.status, 0, giu.tutto);
    assert.match(giu.log, /GET https:\/\/app\.10-0-0-7\.sslip\.io\/stato/);
    assert.match(giu.log, /GET https:\/\/render\.esempio\.test\/salute$/m, host);
    assert.match(giu.riepilogo, /"stato":"non risponde"/);
    assert.doesNotMatch(giu.riepilogo, /10-0-0-7|10\.0\.0\.7|sslip/, 'il riepilogo non scrive l\'indirizzo');
  }
  const su = prova(run, { ...base, RENDER_HOST: 'render.esempio.test', FAKE_RISPOSTE: '/stato\t{"cars": 3}' });
  assert.strictEqual(su.r.status, 0, su.tutto);
  assert.doesNotMatch(su.log, /render\.esempio\.test/, 'VM su: Render non si sveglia');
  assert.match(su.riepilogo, /"stato":"risponde"/);
  const jq = prova(run, { ...base, RENDER_HOST: '', RIEPILOGO_JQ: '{server: $u, auto: .cars}', FAKE_RISPOSTE: '/stato\t{"cars": 3}' });
  assert.match(jq.riepilogo, /"auto":3/, 'riepilogo_jq');
  const senza = prova(run, { ...base, RENDER_HOST: '' });
  assert.doesNotMatch(senza.log, /render/, 'senza render_host nessuna chiamata a Render');
});

test('sentinella: api_host sostituisce il nome sslip.io e controllo_jq decide quando la VM è su', { skip: !haBash }, () => {
  const run = passo('sentinella.yml', 'Controlli fino alla prossima esecuzione');
  const base = { ACCODA: envBlocco('sentinella.yml', 'ACCODA'), FILE_SENTINELLA: 'sentinella.yml', VM_APPS: 'app/stato\n',
    VM_HOST: '', API_HOST: 'api.esempio.test', CONTROLLO_JQ: '.ok == true', RENDER_HOST: 'render.esempio.test', RENDER_PERCORSO: '/',
    RIEPILOGO_JQ: '{server: $u, ok: .ok}', TITLE: 'Titolo', TESTO_ISSUE: 'Testo', INTERVALLO: '1', DURATA: '0', GH_REPO: 'x/y',
    OWNER: 'x', GITHUB_REF_NAME: 'main' };
  const su = prova(run, { ...base, FAKE_RISPOSTE: '/stato\t{"ok": true}' });
  assert.strictEqual(su.r.status, 0, su.tutto);
  assert.match(su.log, /GET https:\/\/api\.esempio\.test\/stato/);
  assert.doesNotMatch(su.log, /render\.esempio\.test/);
  const giu = prova(run, { ...base, FAKE_RISPOSTE: '/stato\t{"ok": false}' });
  assert.match(giu.log, /GET https:\/\/render\.esempio\.test\/$/m, 'risposta 200 senza ok: la VM conta come giù');
});

test('sentinella: senza VM_HOST né api_host si ferma; la durata deve stare nel timeout; l\'ultimo passo lancia la guardia', { skip: !haBash }, () => {
  const ctl = passo('sentinella.yml', 'Controlla il secret VM_HOST');
  const ok = { VM_HOST: '10.0.0.7', API_HOST: '', INTERVALLO: '180', DURATA: '20400' };
  assert.strictEqual(prova(ctl, ok).r.status, 0);
  assert.strictEqual(prova(ctl, { ...ok, VM_HOST: '', API_HOST: 'api.esempio.test' }).r.status, 0);
  assert.strictEqual(prova(ctl, { ...ok, VM_HOST: '' }).r.status, 1, 'senza né VM_HOST né api_host');
  assert.strictEqual(prova(ctl, { ...ok, DURATA: '21000' }).r.status, 1, 'troppo lunga per il timeout');
  assert.strictEqual(prova(ctl, { ...ok, DURATA: '1; ls' }).r.status, 1, 'non numerica');
  const fine = prova(passo('sentinella.yml', 'Controlla la coda alla fine'), { ACCODA: envBlocco('sentinella.yml', 'ACCODA'),
    FILE_SENTINELLA: 'sentinella.yml', FILE_GUARDIA: 'guardia.yml', GITHUB_REF_NAME: 'main', GITHUB_RUN_ID: '42' });
  assert.strictEqual(fine.r.status, 0, fine.tutto);
  assert.match(fine.log, /gh workflow run guardia\.yml --ref main -f dopo=42/);
});

test('guardia-sentinella: giri e pausa devono essere numeri', { skip: !haBash }, () => {
  const run = passo('guardia-sentinella.yml', 'Controlla che la sentinella sia ripartita');
  const r = prova(run, { GIRI: '1; ls', PAUSA: '300', FILE_SENTINELLA: 'sentinella.yml' });
  assert.strictEqual(r.r.status, 1);
  assert.match(r.tutto, /devono essere numeri/);
  assert.doesNotMatch(r.log, /gh /, 'non chiama GitHub');
});

// Voce 5, tranche BoatRadar: la copertura dei test che stavano in BoatRadar (guardia, sentinella, .env, chiavi Render).
// I campioni di valori si costruiscono a pezzi.
const blocchiPassi = (nome) => wfTesto(nome).split(/^(?=      - name: )/m).slice(1)
  .map((b) => ({ nome: b.match(/- name: (.*)/)[1].replace(/^["']|["']$/g, ''), testo: b }));

// G1: la guardia gira davvero con gh, date e sleep finti (stato delle esecuzioni in runs.json, un orologio in clock)
const GUARDIA_FINTI = {
  gh: String.raw`#!/usr/bin/env bash
# gh finto: stato delle esecuzioni in $STATE/runs.json, chiamate in $STATE/calls.log
echo "$*" >> "$STATE/calls.log"
R="$STATE/runs.json"
jqarg() { local a; while [ $# -gt 0 ]; do if [ "$1" = "--jq" ]; then echo "$2"; return; fi; shift; done; }
setst() { jq --argjson id "$1" --arg s "$2" 'map(if .databaseId == $id then .status = $s else . end)' "$R" > "$R.t" && mv "$R.t" "$R"; }
case "$1 $2" in
  "run list") jq -r "$(jqarg "$@")" "$R" ;;
  "run view") jq -r --argjson id "$3" '.[] | select(.databaseId == $id)' "$R" | jq -r "$(jqarg "$@")" ;;
  "run cancel") [ -n "$CANCEL_STUCK" ] || setst "$3" completed ;;
  "api -X") id="$(sed -E 's#.*/runs/([0-9]+)/force-cancel#\1#' <<< "$4")"; setst "$id" completed ;;
  "workflow run")
    n=$(( $(jq 'map(.databaseId) | max // 0' "$R") + 1 ))
    if [ "$(jq '[.[] | select(.status == "pending" or .status == "queued")] | length' "$R")" -gt 0 ]; then s=pending; else s=in_progress; fi
    jq --argjson id "$n" --arg s "$s" '[{databaseId: $id, status: $s}] + .' "$R" > "$R.t" && mv "$R.t" "$R" ;;
  "repo view") echo true ;;
  "issue list") echo "" ;;
  "issue create") : ;;
  *) echo "gh finto: comando non previsto: $*" >&2; exit 2 ;;
esac
`,
  date: String.raw`#!/usr/bin/env bash
if [ "$1" = "+%s" ]; then cat "$STATE/clock"; else exec /bin/date "$@"; fi
`,
  sleep: String.raw`#!/usr/bin/env bash
echo $(( $(cat "$STATE/clock") + $1 )) > "$STATE/clock"
`,
};

function guardia(runs, { dopo = '', cancelStuck = false, giri = 12 } = {}) {
  const d = tmp();
  const bin = path.join(d, 'bin');
  fs.mkdirSync(bin);
  for (const [n, c] of Object.entries(GUARDIA_FINTI)) fs.writeFileSync(path.join(bin, n), c, { mode: 0o755 });
  fs.writeFileSync(path.join(d, 'runs.json'), JSON.stringify(runs));
  fs.writeFileSync(path.join(d, 'clock'), '1000000');
  fs.writeFileSync(path.join(d, 'calls.log'), '');
  fs.writeFileSync(path.join(d, 'guardia.sh'), passo('guardia-sentinella.yml', 'Controlla che la sentinella sia ripartita') + '\n');
  const env = { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}`, STATE: d,
    GH_REPO: 'proprietario/progetto', OWNER: 'proprietario', RAMO: 'main', DOPO: dopo, FILE_SENTINELLA: 'sentinella.yml',
    NOME_SENTINELLA: 'Sentinella prova', TITOLO: 'Sentinella ferma', GIRI: String(giri), PAUSA: '300' };
  delete env.CANCEL_STUCK;
  if (cancelStuck) env.CANCEL_STUCK = '1';
  const p = spawnSync('bash', ['--noprofile', '--norc', '-eo', 'pipefail', path.join(d, 'guardia.sh')], { env, encoding: 'utf8', timeout: 60000 });
  const calls = fs.readFileSync(path.join(d, 'calls.log'), 'utf8').split('\n').filter(Boolean);
  return { code: p.status, out: p.stdout + p.stderr, calls };
}
const RILANCIO = 'workflow run sentinella.yml --ref main';

test('guardia (G1): annulla l\'esecuzione in attesa bloccata e poi ne avvia una nuova', { skip: !haBash }, () => {
  const r = guardia([{ databaseId: 32, status: 'pending' }, { databaseId: 31, status: 'completed' }], { dopo: '31' });
  assert.strictEqual(r.code, 0, r.out);
  assert.ok(r.calls.includes('run cancel 32'), r.calls.join('\n'));
  assert.ok(r.calls.indexOf('run cancel 32') < r.calls.indexOf(RILANCIO));
  assert.ok(!r.calls.some((c) => c.includes('force-cancel')));
  assert.ok(!r.calls.some((c) => c.startsWith('issue create')));
});

test('guardia (G1): se l\'annullamento normale non basta usa quello forzato, prima del rilancio', { skip: !haBash }, () => {
  const r = guardia([{ databaseId: 32, status: 'pending' }], { dopo: '31', cancelStuck: true });
  assert.strictEqual(r.code, 0, r.out);
  const forzato = 'api -X POST repos/proprietario/progetto/actions/runs/32/force-cancel';
  assert.ok(r.calls.includes(forzato), r.calls.join('\n'));
  assert.ok(r.calls.indexOf(forzato) < r.calls.indexOf(RILANCIO));
});

test('guardia (G1): in attesa da meno di 15 minuti non tocca niente e alla fine apre la issue', { skip: !haBash }, () => {
  const r = guardia([{ databaseId: 40, status: 'pending' }], { giri: 2 });
  assert.strictEqual(r.code, 1);
  assert.ok(!r.calls.some((c) => c.startsWith('run cancel') || c.includes('force-cancel') || c.startsWith('workflow run')));
  assert.ok(r.calls.some((c) => c.startsWith('issue create')));
});

test('guardia (G1): senza esecuzioni ne avvia una, con una in corso esce subito', { skip: !haBash }, () => {
  let r = guardia([{ databaseId: 31, status: 'completed' }]);
  assert.strictEqual(r.code, 0, r.out);
  assert.strictEqual(r.calls.filter((c) => c === RILANCIO).length, 1);
  assert.ok(!r.calls.some((c) => c.startsWith('run cancel')));
  r = guardia([{ databaseId: 36, status: 'in_progress' }, { databaseId: 37, status: 'pending' }]);
  assert.strictEqual(r.code, 0);
  assert.ok(!r.calls.some((c) => c.startsWith('run cancel') || c.startsWith('workflow run')));
});

test('guardia (G1): l\'esecuzione che l\'ha avviata (DOPO) non conta e non si annulla', { skip: !haBash }, () => {
  const r = guardia([{ databaseId: 37, status: 'pending' }, { databaseId: 36, status: 'in_progress' }], { dopo: '36' });
  assert.ok(!r.calls.some((c) => c === 'run cancel 36' || c.includes('/runs/36/')));
});

// G2: l'ordine dei passi della sentinella
test('sentinella (G2): ordine segreto, coda, controlli, pausa, fine; la coda non dipende da errori', () => {
  const b = blocchiPassi('sentinella.yml');
  assert.deepStrictEqual(b.map((x) => x.nome), ['Controlla il secret VM_HOST', 'Metti in coda la prossima esecuzione',
    'Controlli fino alla prossima esecuzione', 'Pausa dopo un errore', 'Controlla la coda alla fine']);
  assert.match(b[0].testo, /^\s+id: segreto$/m);
  assert.doesNotMatch(b[1].testo, /always\(\)|failure\(\)|continue-on-error/, 'la coda parte sempre, senza condizioni');
  assert.doesNotMatch(b[2].testo, /continue-on-error/);
  assert.match(b[3].testo, /^\s+if: failure\(\) && steps\.segreto\.outcome == 'success'$/m);
  assert.match(b[4].testo, /^\s+if: always\(\) && steps\.segreto\.outcome == 'success'$/m);
});

// G3: il .env del deploy
test('deploy-progetto (G3): .env con permessi 0600 e valori con caratteri speciali scritti alla lettera', { skip: !haBash }, () => {
  const run = passo('deploy-progetto.yml', "File .env dell'app");
  const speciale = pezzi('a$', 'HOME', 'b\\n', 'c"d', '`id`', 'e$', '(x)', 'f#g h');
  const r = prova(`${run}\nstat -c "modo %a" deploy/.env >> "$FAKE_LOG"\n`,
    { CHIAVI: 'NOME_A', OBBLIGATORIE: 'NOME_A', LUNGHEZZA_MINIMA: '0', VALORI: `NOME_B=${speciale}`, VALORE_1: speciale });
  assert.strictEqual(r.r.status, 0, r.tutto);
  assert.match(r.log, /modo 600/);
  assert.strictEqual(r.env(), `NOME_A='${speciale}'\nNOME_B='${speciale}'\n`);
  assert.doesNotMatch(r.tutto, /uid=/, 'il backtick non è stato eseguito');
});

// G4: la chiave API di Render non passa dalla riga di comando
test('chiavi-render e staffetta-render (G4): chiave API solo da file di intestazioni, ripulito all\'uscita', () => {
  for (const f of ['chiavi-render.yml', 'staffetta-render.yml']) {
    const t = senzaCommenti(wfTesto(f));
    assert.match(t, /-H @"\$hdr"/, f);
    assert.doesNotMatch(t, /-H "Authorization/, f);
    assert.doesNotMatch(t, /-H 'Authorization/, f);
    assert.ok(t.includes(`trap 'rm -f "$cur" "$hdr"' EXIT`), f);
  }
});

// G5: la guardia
test('guardia-sentinella (G5): timeout fra 65 e 90, ramo predefinito, DOPO escluso, errore API = riprova, poi issue ed exit 1', () => {
  const t = wfTesto('guardia-sentinella.yml');
  const m = t.match(/timeout-minutes: (\d+)/);
  assert.ok(m && +m[1] >= 65 && +m[1] <= 90, 'timeout');
  assert.ok(t.includes('RAMO: ${{ github.event.repository.default_branch }}'));
  assert.ok(t.includes('select((.databaseId | tostring) != env.DOPO)'));
  assert.match(t, /s="\$\(stato\)" \|\| \{[^}]*sleep "\$PAUSA"; continue; \}/, 'errore API: si riprova al giro dopo');
  const i = t.indexOf('gh issue create');
  assert.ok(i > 0 && t.indexOf('exit 1', i) > i, 'issue ed exit 1 alla fine');
  assert.ok(t.indexOf('continue; }') < i);
});
