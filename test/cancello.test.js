'use strict';
// Cancello delle chiavi di deploy della VM (questa repo): ogni chiave pubblica un solo progetto e il compose.yml di un progetto
// non può prendersi la VM o gli altri progetti. Python e bash veri, niente rete; docker compose solo se c'è.
const test = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const VM = path.join(__dirname, '..');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'cancello-'));
const py = (args, input) => spawnSync('python3', [path.join(VM, 'cancello.py'), ...args], { input, encoding: input === undefined || typeof input === 'string' ? 'utf8' : undefined });

const ALTRI = 'boatradar,freeway,dressit,quanttradingsystem,drivenow';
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
  assert.ok(!controlla(base({ networks: { web: { aliases: ['dressit-api'] } } })).ok, 'alias sulla rete web');
  assert.ok(!controlla(base({ networks: { web: { ipv4_address: '172.18.0.2' } } })).ok, 'indirizzo fisso');
  assert.ok(!controlla({ networks: WEB, services: { 'dressit-api': { image: 'alpine', networks: { web: null } } } }).ok, 'nome di servizio di un altro progetto');
  assert.ok(!controlla({ networks: WEB, services: { caddy: { image: 'alpine', networks: { web: null } } } }).ok, 'nome caddy');
  assert.ok(controlla({ networks: WEB, services: { api: { image: 'alpine', networks: { web: null } } } }).ok, 'nome generico');
  const ctx = { context: '/opt/apps/boatradar' };
  assert.ok(!controlla(base({ build: ctx, image: 'postgres:16-alpine' })).ok, 'build che sovrascrive un\'immagine');
  assert.ok(!controlla(base({ build: ctx, image: 'caddy:2' })).ok);
  assert.ok(controlla(base({ build: ctx, image: 'boatradar-server' })).ok);
  assert.ok(!controlla(base({ build: { ...ctx, tags: ['dressit-api'] } })).ok, 'build.tags');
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
  const dr = key('dressit_deploy');
  fs.appendFileSync(ak, `${dr}\n`);
  fs.writeFileSync(path.join(d, 'conf', 'dressit.conf'), 'HOST=x\n');
  assert.strictEqual(add('dressit', dr).status, 0, 'un\'altra chiave di progetto si lega');
  assert.notStrictEqual(add('dressit', mio).status, 0, 'neanche con altre chiavi senza limiti in giro');
  assert.notStrictEqual(add('boatradar', fw).status, 0, 'progetto senza configurazione');
  assert.notStrictEqual(add('freeway', 'ssh-ed25519 AAAA x').status, 0);
  assert.notStrictEqual(add('freeway', `${fw}\n${mio}`).status, 0, 'una sola chiave per volta');
});

test('cancello: un file per progetto con indirizzo, container e prefisso validi', () => {
  const dir = path.join(VM, 'progetti');
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.conf'));
  for (const p of ['boatradar', 'freeway', 'dressit', 'quanttradingsystem', 'drivenow']) assert.ok(files.includes(`${p}.conf`), p);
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
