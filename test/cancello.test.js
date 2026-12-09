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
const segreti = (dir, script = SEGRETI) => spawnSync('python3', [script, dir], { encoding: 'utf8' });
// copia del filtro dei valori finti dello script: un campione che ci cade non proverebbe niente
const FINTI = /(.)\1{7}|abcdefgh|bcdefghi|12345678|23456789|esempio|example|placeholder|dummy|finta|prova|chiave-di/i;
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

test('segreti: la repo di oggi passa', () => {
  const r = segreti(VM);
  assert.strictEqual(r.status, 0, r.stderr);
  assert.match(r.stdout, /nessun segreto/);
});

test('segreti: una chiave finta di ogni tipo fa fallire il controllo, senza stamparla', () => {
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
    ['chiave in un indirizzo', 'https://router.hereapi.com/v8/routes?api' + 'Key=' + finta('url', 43)],
  ];
  const utf16 = tokenGitHub('utf16');
  const d = repoProva({
    'prova.txt': campioni.map(([, riga]) => riga).join('\n') + '\n',
    'utf16.txt': Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(`${utf16}\n`, 'utf16le')]),
  });
  const r = segreti(d);
  assert.strictEqual(r.status, 1, r.stderr);
  campioni.forEach(([tipo, riga], i) => assert.ok(r.stderr.includes(`prova.txt:${i + 1}: ${tipo} (impronta `), `${tipo}: ${riga}`));
  assert.match(r.stderr, /^utf16\.txt:1: token GitHub \(impronta [0-9a-f]{12}\)$/m);
  for (const v of [utf16, ...campioni.flatMap(([, riga]) => riga.match(/[A-Za-z0-9+\/=_-]{20,}/g) || [])]) {
    assert.ok(!r.stderr.includes(v), `stampato: ${v.slice(0, 8)}…`);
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
    'Le chiavi ' + 'sk-ant-… vanno nel secret, i token ' + 'gh' + 'p_… mai nel codice',
    'cert-authority sk' + '-ssh-ed25519@openssh.com',
    `${TRATTINI}BEGIN PUBLIC KEY${TRATTINI}`,
    `ssh-ed25519 ${pubblica.toString('base64')} boatradar-deploy`,
    'task' + '-' + finta('task', 40),
    'sk' + '-proj' + '1234567890' + 'abcdefghij',
    'gh' + 'p_' + 'ABCDEFGHIJKLMNOPQRSTUVWXYZ' + '0123',
  ];
  const binario = crypto.randomBytes(4096);
  binario[0] = 0;
  const d = repoProva({ 'note.md': righe.join('\n') + '\n', 'dati.bin': binario });
  const r = segreti(d);
  assert.strictEqual(r.status, 0, r.stderr);
  assert.match(r.stdout, /2 file controllati, nessun segreto/);
});

test('segreti: un\'eccezione dichiarata passa, solo per quel valore', () => {
  const primo = tokenGitHub('eccezione1');
  const d = repoProva({ 'prova.txt': `${primo}\n` });
  const r = segreti(d);
  assert.strictEqual(r.status, 1, r.stderr);
  const imp = r.stderr.match(/impronta ([0-9a-f]{12})/)[1];
  const src = fs.readFileSync(SEGRETI, 'utf8');
  assert.strictEqual(src.split('ECCEZIONI = [').length, 2, 'una sola lista ECCEZIONI');
  const copia = (voce) => {
    const f = path.join(tmp(), 'controlla_segreti.py');
    fs.writeFileSync(f, src.replace('ECCEZIONI = [', `ECCEZIONI = [${voce},`));
    return f;
  };
  const conEccezione = copia(`('prova.txt', '${imp}', 'campione finto del test')`);
  const ok = segreti(d, conEccezione);
  assert.strictEqual(ok.status, 0, ok.stderr);
  fs.writeFileSync(path.join(d, 'prova.txt'), `${primo}\n${tokenGitHub('eccezione2')}\n`);
  const due = segreti(d, conEccezione);
  assert.strictEqual(due.status, 1, 'un altro token nello stesso file');
  assert.match(due.stderr, /^prova\.txt:2: token GitHub/m);
  assert.doesNotMatch(due.stderr, /^prova\.txt:1:/m);
  const k = repoProva({ 'chiave.txt': `${privata('OPENSSH ')}\n` });
  const rk = segreti(k);
  assert.strictEqual(rk.status, 1, rk.stderr);
  const impK = rk.stderr.match(/impronta ([0-9a-f]{12})/)[1];
  assert.strictEqual(segreti(k, copia(`('chiave.txt', '${impK}', 'non vale')`)).status, 1, 'le chiavi private non hanno eccezioni');
  assert.strictEqual(segreti(d, copia(`('prova.txt', '${imp}', '')`)).status, 2, 'eccezione senza motivo');
  assert.strictEqual(segreti(d, copia(`('prova.txt', '${imp.slice(1)}', 'corta')`)).status, 2, 'impronta corta');
});

test('segreti: lo script non scatta su se stesso e salta solo se stesso', () => {
  const d = repoProva({ 'scripts/controlla_segreti.py': fs.readFileSync(SEGRETI), 'altro.txt': `${tokenGitHub('altro')}\n` });
  const vero = segreti(d);
  assert.strictEqual(vero.status, 1, vero.stderr);
  const righe = vero.stderr.split('\n').filter((l) => /^\S+:[0-9]+: /.test(l));
  assert.strictEqual(righe.length, 1, vero.stderr);
  assert.match(righe[0], /^altro\.txt:1: token GitHub \(impronta [0-9a-f]{12}\)$/);
  const copia = segreti(d, path.join(d, 'scripts', 'controlla_segreti.py'));
  assert.strictEqual(copia.status, 1, copia.stderr);
  assert.strictEqual(copia.stderr, vero.stderr);
  // senza segreti: la copia salta solo se stessa, lo script vero controlla anche la copia
  fs.writeFileSync(path.join(d, 'altro.txt'), 'niente\n');
  assert.match(segreti(d).stdout, /2 file controllati, nessun segreto/);
  assert.match(segreti(d, path.join(d, 'scripts', 'controlla_segreti.py')).stdout, /1 file controllati, nessun segreto/);
});

test('segreti: uso sbagliato', () => {
  assert.strictEqual(segreti(tmp()).status, 2, 'cartella fuori da git');
  assert.strictEqual(spawnSync('python3', [SEGRETI, VM, VM], { encoding: 'utf8' }).status, 2, 'due argomenti');
});

test('segreti.yml: su push e pull request, solo lettura, niente segreti né VM', () => {
  const wf = fs.readFileSync(path.join(VM, '.github', 'workflows', 'segreti.yml'), 'utf8');
  assert.match(wf, /^on:\n  push:\n  pull_request:/m);
  assert.match(wf, /permissions:\n  contents: read/);
  assert.match(wf, /python3 scripts\/controlla_segreti\.py/);
  assert.doesNotMatch(wf, /secrets\.|ssh /);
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
