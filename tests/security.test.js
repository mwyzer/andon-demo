// Tes akses API: token antar-sistem, PIN perangkat, permintaan lintas situs, dan request rusak.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'andon-sec-'));
const PORT = 20000 + Math.floor(Math.random() * 9000);
const svc = { 'X-Api-Token': 'rahasia' };
let proc, received;
const n8n = http.createServer((req, res) => { // n8n tiruan
  let d = '';
  req.on('data', (c) => (d += c));
  req.on('end', () => { received = { token: req.headers['x-andon-token'], body: JSON.parse(d) }; res.end('{}'); });
});

before(async () => {
  await new Promise((r) => n8n.listen(0, '127.0.0.1', r));
  await startApi();
});
const startApi = () => new Promise((resolve, reject) => {
  fs.writeFileSync(path.join(DIR, 'andons.json'), '[rusak');
  proc = spawn(process.execPath, [path.join(__dirname, '..', 'mock-andon-api.js')], {
    env: { ...process.env, PORT: String(PORT), DATA_FILE: path.join(DIR, 'andons.json'), TELEGRAM_BOT_TOKEN: '', GEMINI_API_KEY: '',
      ANDON_API_TOKEN: 'rahasia', ANDON_PIN: '123456', ANDON_WEBHOOK_TOKEN: 'wh', N8N_WEBHOOK_URL: `http://127.0.0.1:${n8n.address().port}/` },
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  proc.stdout.on('data', (d) => { if (String(d).includes('listening')) resolve(); });
  setTimeout(() => reject(new Error('server tidak start')), 5000).unref();
});
after(async () => {
  n8n.close();
  n8n.closeAllConnections();
  await new Promise((r) => { proc.once('exit', r); proc.kill(); });
  fs.rmSync(DIR, { recursive: true, force: true });
});
const call = (method, p, headers = {}, body = '{}') => fetch(`http://127.0.0.1:${PORT}${p}`, { method, headers, body: method === 'GET' ? undefined : body });
const status = async (...a) => (await call(...a)).status;

test('file data rusak disisihkan, tidak ditimpa', () => {
  assert.ok(fs.readdirSync(DIR).some((f) => f.startsWith('andons.json.rusak-')));
});

test('buat andon & reset hanya dengan API token; membaca tetap terbuka', async () => {
  assert.equal(await status('POST', '/andon'), 401);
  assert.equal(await status('POST', '/andon', svc, '{"problem":"x"}'), 201);
  assert.equal(await status('POST', '/andon/reset'), 401);
  assert.equal(await status('POST', '/andon/ANDON-0001/voice'), 401);
  assert.equal(await status('POST', '/andon/ANDON-0001/notified'), 401);
  assert.equal(await status('POST', '/escalations/claim'), 401);
  assert.equal(await status('GET', '/andon'), 200);
});

test('PIN membuka ack/produksi, tetapi tidak membuka reset', async () => {
  assert.equal(await status('POST', '/andon/ANDON-0001/ack'), 401);
  assert.equal(await status('DELETE', '/production/x'), 401);
  const r = await call('POST', '/login', {}, '{"pin":"123456"}');
  assert.equal(r.status, 200);
  const cookie = { Cookie: r.headers.get('set-cookie').split(';')[0] };
  assert.equal(await status('POST', '/andon/ANDON-0001/ack', cookie), 200);
  assert.equal(await status('DELETE', '/production/x', cookie), 404);
  assert.equal(await status('POST', '/andon/reset', cookie), 401);
  assert.equal(await status('POST', '/andon/ANDON-0001/close', { Cookie: 'andon=palsu' }), 401);
});

test('trigger tanpa PIN, tetapi ditolak dari situs lain', async () => {
  const b = '{"line":"L","station":"S","problem":"x"}';
  assert.equal(await status('POST', '/trigger', {}, b), 200);
  assert.deepEqual(received, { token: 'wh', body: { line: 'L', station: 'S', problem: 'x', operator: '-', danger: false } });
  assert.equal(await status('POST', '/trigger', { Origin: `http://127.0.0.1:${PORT}` }, b), 200);
  assert.equal(await status('POST', '/trigger', { Origin: 'http://jahat.example' }, b), 403);
});

test('body rusak / null tidak mematikan server', async () => {
  for (const b of ['null', '{', '5']) assert.equal(await status('POST', '/trigger', {}, b), 400);
  assert.equal(await status('GET', '//'), 400);
  assert.equal(await status('GET', '/health'), 200);
});

test('PIN salah berulang dikunci sementara', async () => {
  for (let i = 0; i < 10; i++) assert.equal(await status('POST', '/login', {}, '{"pin":"0"}'), 401);
  assert.equal(await status('POST', '/login', {}, '{"pin":"123456"}'), 429);
});
