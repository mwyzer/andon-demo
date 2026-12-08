// Tes backup & restore data andon.
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'andon-bak-'));
const BACKUP_DIR = path.join(DIR, 'backups');
const SERVER = path.join(__dirname, '..', 'mock-andon-api.js');
const PORT = 30000 + Math.floor(Math.random() * 20000);
const env = { ...process.env, PORT: String(PORT), DATA_FILE: path.join(DIR, 'andons.json'), BACKUP_DIR, TELEGRAM_BOT_TOKEN: '', GEMINI_API_KEY: '', ANDON_API_TOKEN: '', ANDON_PIN: '' };
let proc;
const start = () => new Promise((resolve, reject) => {
  proc = spawn(process.execPath, [SERVER], { env, stdio: ['ignore', 'pipe', 'ignore'] });
  proc.stdout.on('data', (d) => { if (String(d).includes('listening')) resolve(); });
  setTimeout(() => reject(new Error('server tidak start')), 5000).unref();
});
const stop = () => new Promise((r) => { proc.once('exit', r); proc.kill(); });
const call = async (method, p, body) => (await fetch(`http://127.0.0.1:${PORT}${p}`, { method, body: body && JSON.stringify(body) })).json();
const restore = (f) => spawnSync(process.execPath, [SERVER, '--restore', f], { env, encoding: 'utf8' });
const files = (prefix) => fs.readdirSync(BACKUP_DIR).filter((f) => f.startsWith(prefix)).sort();
after(async () => { if (proc.exitCode === null && !proc.killed) await stop(); fs.rmSync(DIR, { recursive: true, force: true }); });

test('reset dibackup, restore mengembalikan data tanpa memicu eskalasi', async () => {
  await start();
  await call('POST', '/andon', { problem: 'macet', requestId: 'r1', createdAt: '2026-01-01T00:00:00Z' });
  await call('POST', '/andon/reset');
  assert.equal((await call('GET', '/andon')).length, 0);
  const [bak] = files('sebelum-');
  await call('POST', '/andon', { problem: 'data baru' });
  await stop();

  const r = restore(bak);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /ANDON-0001/);
  assert.equal(files('sebelum-').length, 2, 'data sebelum restore ikut disalin');
  await start();
  assert.deepEqual((await call('GET', '/andon')).map((a) => a.problem), ['macet']);
  assert.deepEqual((await call('POST', '/escalations/claim')).due, []);
  assert.equal((await call('GET', '/health')).backup.ok, true);
  assert.equal(files('andon-').length, 1);
  await stop();
});

test('file backup rusak: data sekarang tidak berubah', () => {
  const before = fs.readFileSync(env.DATA_FILE, 'utf8');
  fs.writeFileSync(path.join(BACKUP_DIR, 'rusak.json'), '{"andons":1}');
  for (const f of ['rusak.json', 'tidak-ada.json', '']) assert.equal(restore(f).status, 1);
  assert.equal(fs.readFileSync(env.DATA_FILE, 'utf8'), before);
});

test('backup lama dirapikan: 48 terbaru + terakhir tiap hari (90 hari)', async () => {
  for (const f of files('andon-')) fs.unlinkSync(path.join(BACKUP_DIR, f));
  for (let d = 0; d < 100; d++) {
    const day = new Date(Date.UTC(2025, 0, 1 + d)).toISOString().slice(0, 10).replace(/-/g, '');
    for (const h of ['01', '09', '17']) fs.writeFileSync(path.join(BACKUP_DIR, `andon-${day}-${h}.json`), '{}');
  }
  await start();
  await call('GET', '/health');
  await stop();
  const left = files('andon-');
  // 48 terbaru = 1 hari ini + 47 file lama (16 hari); sisanya satu per hari sampai total 90 hari
  assert.equal(new Set(left.map((f) => f.slice(6, 14))).size, 90);
  assert.equal(left.length, 48 + (90 - 17));
  assert.ok(left[0].endsWith('-17.json'));
});

test('folder backup tidak bisa ditulis: reset dibatalkan, andon tetap jalan', async () => {
  fs.rmSync(BACKUP_DIR, { recursive: true });
  fs.writeFileSync(BACKUP_DIR, 'bukan folder');
  await start();
  assert.equal((await call('GET', '/health')).backup.ok, false);
  assert.match((await call('POST', '/andon/reset')).error, /Backup gagal/);
  // 0001 dipulihkan, 0002 dibuat sebelum restore: nomor tidak mundur
  assert.equal((await call('POST', '/andon', { problem: 'x' })).id, 'ANDON-0003');
  assert.equal((await call('GET', '/andon')).length, 2);
});
