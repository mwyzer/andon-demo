// Tes pemulihan eskalasi: level yang terlewat diambil tepat sekali sampai dikonfirmasi.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'andon-rec-'));
const PORT = 30000 + Math.floor(Math.random() * 20000);
let proc;
const start = () => new Promise((resolve, reject) => {
  proc = spawn(process.execPath, [path.join(__dirname, '..', 'mock-andon-api.js')], {
    env: { ...process.env, PORT: String(PORT), DATA_FILE: path.join(DIR, 'andons.json'), TELEGRAM_BOT_TOKEN: '', GEMINI_API_KEY: '', ANDON_API_TOKEN: '', ANDON_PIN: '' },
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  proc.stdout.on('data', (d) => { if (String(d).includes('listening')) resolve(); });
  setTimeout(() => reject(new Error('server tidak start')), 5000).unref();
});
const stop = () => new Promise((r) => { proc.once('exit', r); proc.kill(); });
const post = async (p, body = {}) => (await fetch(`http://127.0.0.1:${PORT}${p}`, { method: 'POST', body: JSON.stringify(body) })).json();
const claim = async () => (await post('/escalations/claim')).due.map((d) => `${d.id}:${d.level}`);
let n = 0;
const pull = async (sec, extra) => (await post('/andon', { problem: 'macet', requestId: `r${++n}`, createdAt: new Date(Date.now() - sec * 1000).toISOString(), ...extra })).id;

before(start);
after(async () => { await stop(); fs.rmSync(DIR, { recursive: true, force: true }); });
test.beforeEach(() => post('/andon/reset'));

test('hanya level yang lewat jadwal + 30 detik', async () => {
  await pull(10);
  assert.deepEqual(await claim(), []);
  const id = await pull(100);
  assert.deepEqual(await claim(), [`${id}:1`, `${id}:2`]);
});

test('level terkirim tidak diulang, juga setelah API restart; yang gagal diulang', async () => {
  const id = await pull(200);
  await post(`/andon/${id}/notified`, { level: 1, ok: true });
  await post(`/andon/${id}/notified`, { level: 2, ok: false });
  assert.deepEqual(await claim(), [`${id}:2`, `${id}:3`]);
  assert.deepEqual(await claim(), [], 'sedang diproses: tidak diambil dua kali');
  await post(`/andon/${id}/notified`, { level: 2, ok: false });
  assert.deepEqual(await claim(), [`${id}:2`], 'gagal: langsung boleh diulang');
  await post(`/andon/${id}/notified`, { level: 3, ok: true });
  await stop();
  await start();
  assert.deepEqual(await claim(), [`${id}:2`]);
});

test('bahaya: semua level langsung dan didahulukan', async () => {
  const biasa = await pull(45);
  const bahaya = await pull(40, { danger: true });
  assert.deepEqual(await claim(), [`${bahaya}:1`, `${bahaya}:2`, `${bahaya}:3`, `${biasa}:1`]);
});

test('ack, closed, dan data seed tidak dieskalasi', async () => {
  await post(`/andon/${await pull(500)}/ack`);
  await post(`/andon/${await pull(500)}/close`);
  await pull(500, { requestId: undefined });
  assert.deepEqual(await claim(), []);
});
