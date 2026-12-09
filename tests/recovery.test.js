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

test('pengingat: andon ack yang belum ditutup, 15 menit (bahaya 3 menit), sekali saja', async () => {
  const remind = async () => (await post('/escalations/claim?reminders=1')).due.map((d) => `${d.id}:${d.level}`);
  const ack = async (min, extra) => {
    const id = await pull(min * 60 + 10, extra);
    await post(`/andon/${id}/ack`, { ackAt: new Date(Date.now() - min * 60000).toISOString() });
    return id;
  };
  await ack(14);
  await ack(2, { danger: true });
  const biasa = await ack(16), bahaya = await ack(4, { danger: true });
  await post(`/andon/${await ack(60)}/close`);
  assert.deepEqual(await claim(), [], 'workflow lama tidak menerima level 4');
  assert.deepEqual(await remind(), [`${bahaya}:4`, `${biasa}:4`]);
  await post(`/andon/${bahaya}/notified`, { level: 4, ok: true });
  await post(`/andon/${biasa}/notified`, { level: 4, ok: false });
  await stop();
  await start();
  assert.deepEqual(await remind(), [`${biasa}:4`], 'terkirim tidak diulang, gagal diulang, juga setelah restart');
});

test('per penerima: level selesai setelah semua dapat; hanya yang gagal diulang, juga setelah restart', async () => {
  const id = await pull(45), need = ['leader', 'pic'];
  assert.deepEqual(await claim(), [`${id}:1`]);
  await post(`/andon/${id}/notified`, { level: 1, ok: false, to: 'pic', need });
  await post(`/andon/${id}/notified`, { level: 1, ok: true, to: 'leader', need });
  await stop();
  await start();
  const { due } = await post('/escalations/claim');
  assert.deepEqual(due.map((d) => [d.level, d.sentTo]), [[1, { 1: ['leader'] }]]);
  const a = await post(`/andon/${id}/notified`, { level: 1, ok: true, to: 'pic', need });
  assert.ok(a.notified[1]);
});

test('workflow eskalasi: Catat L1 menyebut penerima yang benar', () => {
  const wf = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'n8n-andon-escalation.json'), 'utf8'));
  const expr = wf.nodes.find((x) => x.name === 'Catat L1').parameters.jsonBody.slice(3, -2);
  const body = (i, n) => JSON.parse(new Function('$', '$json', '$itemIndex', 'return ' + expr)(() => ({ all: () => Array(n) }), { ok: true }, i));
  assert.deepEqual(body(0, 1), { level: 1, ok: true, to: 'leader', need: ['leader'] });
  assert.deepEqual(body(1, 2), { level: 1, ok: true, to: 'pic', need: ['leader', 'pic'] });
});

test('pesan pengingat: Leader, PIC & Supervisor; Manager hanya jika bahaya', () => {
  const wf = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'n8n-andon-recovery.json'), 'utf8'));
  const code = wf.nodes.find((x) => x.name === 'Siapkan Pesan').parameters.jsCode;
  const DateTime = { fromISO: (t) => ({ setZone: () => ({ toFormat: () => t }) }) };
  const env = { TELEGRAM_CHAT_ID: 'L', TELEGRAM_CHAT_ID_MACHINE: 'M', TELEGRAM_CHAT_ID_SUPERVISOR: 'S', TELEGRAM_CHAT_ID_MANAGER: 'G' };
  const run = (a, e = env) => new Function('$input', '$env', 'DateTime', code)({ first: () => ({ json: { due: [{ id: 'ANDON-0001', category: 'Machine', ackBy: 'Andi', ...a }] } }) }, e, DateTime).map((i) => i.json);
  const biasa = run({ level: 4 });
  assert.deepEqual(biasa.map((i) => i.chat), ['L', 'M', 'S']);
  assert.match(biasa[0].text, /BELUM SELESAI[\s\S]*Direspon Andi/);
  assert.equal(biasa[0].ackData, 'noop');
  assert.deepEqual(run({ level: 4, danger: true }).map((i) => i.chat), ['L', 'M', 'S', 'G']);
  assert.equal(run({ level: 4, danger: true }, { TELEGRAM_CHAT_ID: 'L' }).length, 1, 'chat yang sama hanya sekali');
  assert.deepEqual(run({ level: 4, sentTo: { 4: ['leader', 'pic'] } }).map((i) => [i.chat, i.to, i.need]), [['S', 'supervisor', ['leader', 'pic', 'supervisor']]]);
  assert.deepEqual([1, 2, 3].map((level) => run({ level }).map((i) => i.to)), [['leader', 'pic'], ['supervisor'], ['manager']]);
  const [l2] = run({ level: 2 });
  assert.equal(l2.ackData, 'ack:ANDON-0001');
  assert.match(l2.text, /BELUM direspon/);
});

test('jeda L2/L3 dari env; andon yang sudah ada memakai jeda lamanya', async () => {
  const lama = await pull(130);
  Object.assign(process.env, { ESC_L2_MIN: '5', ESC_L3_MIN: '8' });
  try {
    await stop();
    await start();
    const a = await pull(290), b = await pull(340), c = await pull(520);
    assert.deepEqual((await claim()).sort(), [`${lama}:1`, `${lama}:2`, `${a}:1`, `${b}:1`, `${b}:2`, `${c}:1`, `${c}:2`, `${c}:3`]);
    process.env.ESC_L3_MIN = '4'; // tidak valid: lebih cepat dari L2
    await stop();
    await start();
    assert.deepEqual((await post('/andon', { problem: 'x' })).escMin, { l2: 5, l3: 10 });
  } finally {
    delete process.env.ESC_L2_MIN;
    delete process.env.ESC_L3_MIN;
    await stop();
    await start();
  }
});

test('workflow eskalasi: waktu tunggu mengikuti escMin, bahaya 1 detik', () => {
  const wf = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'n8n-andon-escalation.json'), 'utf8'));
  const wait = (name, json) => new Function('$', 'return ' + wf.nodes.find((x) => x.name === name).parameters.amount.slice(3, -2))(() => ({ first: () => ({ json }) }));
  const escMin = { l2: 5, l3: 8 };
  assert.deepEqual(['Tunggu sebelum L2', 'Tunggu sebelum L3'].map((x) => wait(x, { escMin })), [300, 180]);
  assert.deepEqual(['Tunggu sebelum L2', 'Tunggu sebelum L3'].map((x) => wait(x, { escMin, danger: true })), [1, 1]);
  assert.equal(wait('Tunggu sebelum L3', {}), 60, 'API versi lama');
});

test('ack, closed, dan data seed tidak dieskalasi', async () => {
  await post(`/andon/${await pull(500)}/ack`);
  await post(`/andon/${await pull(500)}/close`);
  await pull(500, { requestId: undefined });
  assert.deepEqual(await claim(), []);
});
