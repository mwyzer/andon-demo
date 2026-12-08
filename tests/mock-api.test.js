// Tes otomatis Mock Andon API.  Jalankan dari folder project: node --test
// Server dijalankan sebagai proses terpisah dengan port & file data sementara,
// jadi tidak mengganggu container yang sedang berjalan.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const SERVER = path.join(__dirname, '..', 'mock-andon-api.js');
const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'andon-test-'));
const DATA_FILE = path.join(DATA_DIR, 'andons.json');
const PORT = 30000 + Math.floor(Math.random() * 20000);
const BASE = `http://127.0.0.1:${PORT}`;
let proc;

function start() {
  return new Promise((resolve, reject) => {
    proc = spawn(process.execPath, [SERVER], {
      env: { ...process.env, PORT: String(PORT), DATA_FILE, TELEGRAM_BOT_TOKEN: '', ANDON_WEBHOOK_TOKEN: '', ANDON_API_TOKEN: '', ANDON_PIN: '' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    proc.stdout.on('data', (d) => { if (String(d).includes('listening')) resolve(); });
    proc.on('error', reject);
    setTimeout(() => reject(new Error('server tidak start')), 5000);
  });
}
function stop() {
  return new Promise((resolve) => { proc.once('exit', resolve); proc.kill(); });
}
async function api(method, p, body) {
  const r = await fetch(BASE + p, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: r.status, body: await r.json() };
}

before(start);
after(async () => { await stop(); fs.rmSync(DATA_DIR, { recursive: true, force: true }); });

test('health OK', async () => {
  const r = await api('GET', '/health');
  assert.equal(r.status, 200);
  assert.equal(r.body.ok, true);
});

test('buat andon: id berurutan, status open, kategori 4M & PIC otomatis', async () => {
  const a = await api('POST', '/andon', { line: 'Welding Line 1', station: 'Robot 3', problem: 'Robot alarm - electrode tip aus', operator: 'Siti' });
  assert.equal(a.status, 201);
  assert.equal(a.body.id, 'ANDON-0001');
  assert.equal(a.body.status, 'open');
  assert.equal(a.body.category, 'Machine');
  assert.equal(a.body.pic, 'Maintenance');

  const b = await api('POST', '/andon', { line: 'Assembly Line 2', station: 'Part Supply', problem: 'Material habis di line' });
  assert.equal(b.body.id, 'ANDON-0002');
  assert.equal(b.body.category, 'Material');
  assert.equal(b.body.pic, 'PPIC / Gudang');
});

test('klasifikasi Method & Man', async () => {
  const m = await api('POST', '/andon', { problem: 'Cacat cat / bintik debu' });
  assert.equal(m.body.category, 'Method');
  const o = await api('POST', '/andon', { problem: 'Operator tidak hadir' });
  assert.equal(o.body.category, 'Man');
});

test('ack: status ack, ackBy tercatat, ack kedua tidak menimpa', async () => {
  const r = await api('POST', '/andon/ANDON-0001/ack', { by: 'Leader Andi' });
  assert.equal(r.body.status, 'ack');
  assert.equal(r.body.ackBy, 'Leader Andi');
  assert.ok(r.body.ackAt);
  const r2 = await api('POST', '/andon/ANDON-0001/ack', { by: 'Orang Lain' });
  assert.equal(r2.body.ackBy, 'Leader Andi');
});

test('close: status closed, ack tetap, note tersimpan; note bisa diubah', async () => {
  const r = await api('POST', '/andon/ANDON-0001/close', { handledBy: 'Leader Andi', note: 'Ganti tip' });
  assert.equal(r.body.status, 'closed');
  assert.equal(r.body.handledBy, 'Leader Andi');
  assert.equal(r.body.note, 'Ganti tip');
  assert.equal(r.body.ackBy, 'Leader Andi');
  const n = await api('POST', '/andon/ANDON-0001/note', { note: 'Ganti tip + dressing' });
  assert.equal(n.body.note, 'Ganti tip + dressing');
});

test('close kedua tidak menimpa penutupan pertama', async () => {
  const first = (await api('GET', '/andon/ANDON-0001')).body;
  const r = await api('POST', '/andon/ANDON-0001/close', { handledBy: 'Orang Lain', note: 'lain', closedAt: '2030-01-01T00:00:00.000Z' });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, first);
});

test('close tanpa ack: ackAt diisi dengan waktu tutup', async () => {
  const r = await api('POST', '/andon/ANDON-0002/close', { handledBy: 'Leader Rudi', closedAt: '2026-01-01T01:00:00.000Z' });
  assert.equal(r.body.ackAt, '2026-01-01T01:00:00.000Z');
});

test('ack pada andon closed tidak mengubah status', async () => {
  const r = await api('POST', '/andon/ANDON-0002/ack', { by: 'X' });
  assert.equal(r.body.status, 'closed');
});

test('andon tidak ada -> 404', async () => {
  const r = await api('GET', '/andon/ANDON-9999');
  assert.equal(r.status, 404);
});

test('trigger tanpa field wajib -> 400', async () => {
  const r = await api('POST', '/trigger', { line: 'X' });
  assert.equal(r.status, 400);
});

test('data tetap ada setelah server restart, nomor urut berlanjut', async () => {
  await stop();
  await start();
  const list = await api('GET', '/andon');
  assert.equal(list.body.length, 4);
  assert.equal(list.body.find((a) => a.id === 'ANDON-0001').note, 'Ganti tip + dressing');
  const next = await api('POST', '/andon', { problem: 'Sensor safety trip' });
  assert.equal(next.body.id, 'ANDON-0005');
});

test('OEE: A x P x Q, andon tumpang tindih dihitung sekali, validasi, hapus, persisten', async () => {
  const end = Date.now() - 60000, at = (m) => new Date(end - m * 60000).toISOString();
  // dua andon bertumpuk: menit 100-60 dan 80-50 sebelum selesai = 50 menit
  for (const [a, b] of [[100, 60], [80, 50]]) {
    const r = await api('POST', '/andon', { line: 'OEE Line', problem: 'x', createdAt: at(a) });
    await api('POST', `/andon/${r.body.id}/close`, { closedAt: at(b) });
  }
  const rec = { line: 'OEE Line', start: at(280), end: at(0), breakMin: 30, cycleSec: 60, total: 160, reject: 16 };
  const p = await api('POST', '/production', rec);
  assert.equal(p.status, 201);
  assert.equal((await api('POST', '/production', rec)).status, 409);
  assert.equal((await api('POST', '/production', { ...rec, line: 'L', reject: 161 })).status, 400);
  assert.equal((await api('POST', '/production', { ...rec, line: 'L', cycleSec: undefined })).status, 400);
  await stop();
  await start();
  const { summary: s, trend } = (await api('GET', '/oee?days=7&line=OEE%20Line')).body;
  const near = (x, y) => assert.ok(Math.abs(x - y) < 1e-6, `${x} != ${y}`);
  near(s.availability, 200 / 250); near(s.performance, 160 / 200); near(s.quality, 0.9); near(s.oee, 144 / 250);
  assert.equal(trend.length, 7);
  assert.equal((await api('DELETE', `/production/${p.body.id}`)).status, 200);
  assert.equal((await api('GET', '/oee?days=7')).body.summary.oee, null);
});

test('requestId yang sama tidak membuat andon ganda', async () => {
  const a = await api('POST', '/andon', { problem: 'x', requestId: 'r-1' });
  const b = await api('POST', '/andon', { problem: 'x', requestId: 'r-1' });
  assert.equal(a.status, 201);
  assert.equal(b.status, 200);
  assert.equal(b.body.id, a.body.id);
});

test('bahaya: dari tombol atau kata kunci; danger false tidak mematikan kata kunci', async () => {
  const d = async (b) => (await api('POST', '/andon', b)).body.danger;
  assert.equal(await d({ problem: 'apa saja', danger: true }), true);
  assert.equal(await d({ problem: 'asap di panel', danger: false }), true);
  assert.equal(await d({ problem: 'Jig longgar', danger: false }), false);
});

test('reset menghapus semua data, tetapi ID lama tidak dipakai ulang (juga setelah restart)', async () => {
  const num = (r) => Number(r.body.id.slice(6));
  const last = num(await api('POST', '/andon', { problem: 'x' }));
  await api('POST', '/andon/reset');
  assert.equal((await api('GET', '/andon')).body.length, 0);
  await stop();
  await start();
  assert.equal(num(await api('POST', '/andon', { problem: 'x' })), last + 1);
  assert.equal((await api('POST', `/andon/ANDON-${String(last).padStart(4, '0')}/close`)).status, 404);
});
