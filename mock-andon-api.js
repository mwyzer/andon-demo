// Mock Andon API — tanpa dependency (hanya modul bawaan Node.js 20).
// Endpoint:
//   GET  /health
//   GET  /andon              -> daftar semua Andon
//   POST /andon              -> buat Andon baru {line, station, problem, operator}
//   GET  /andon/:id          -> status satu Andon
//   POST /andon/:id/close    -> tutup Andon {handledBy, note}
//   POST /andon/reset        -> hapus semua data (untuk demo)
//   POST /trigger            -> tarik Andon lewat n8n (dipakai halaman operator)
// Halaman:
//   GET  /                   -> dashboard Andon live (public/dashboard.html)
//   GET  /operator           -> panel operator "Tarik Andon" (public/operator.html)
// Data disimpan ke DATA_FILE supaya tidak hilang saat container restart.
// Jika TELEGRAM_BOT_TOKEN diisi, API juga mem-polling Telegram untuk tombol "Tangani".
const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = process.env.PORT || 3000;
const DATA_FILE = process.env.DATA_FILE || path.join(__dirname, 'data', 'andons.json');
const PUBLIC_DIR = path.join(__dirname, 'public');
const N8N_WEBHOOK = process.env.N8N_WEBHOOK_URL || 'http://n8n:5678/webhook/andon';
const TG_TOKEN = (process.env.TELEGRAM_BOT_TOKEN || '').trim();

// ---------- Penyimpanan ----------
const andons = new Map();
let seq = 0;

function load() {
  try {
    const list = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
    for (const a of list) {
      andons.set(a.id, a);
      const n = parseInt(String(a.id).replace(/\D/g, ''), 10);
      if (n > seq) seq = n;
    }
    console.log(`Memuat ${andons.size} andon dari ${DATA_FILE}`);
  } catch (e) {
    if (e.code !== 'ENOENT') console.error('Gagal membaca data:', e.message);
  }
}

function save() {
  try {
    fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true });
    const tmp = DATA_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify([...andons.values()], null, 2));
    fs.renameSync(tmp, DATA_FILE);
  } catch (e) {
    console.error('Gagal menyimpan data:', e.message);
  }
}

function closeAndon(andon, { handledBy, note, closedAt } = {}) {
  andon.status = 'closed';
  andon.closedAt = closedAt || new Date().toISOString(); // closedAt opsional: untuk seed data demo
  andon.handledBy = handledBy || '-';
  andon.note = note || null;
  save();
  return andon;
}

// ---------- HTTP helper ----------
function send(res, code, body) {
  res.writeHead(code, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
  res.end(JSON.stringify(body));
}

function readBody(req) {
  return new Promise((resolve) => {
    let data = '';
    req.on('data', (c) => (data += c));
    req.on('end', () => {
      try { resolve(data ? JSON.parse(data) : {}); } catch { resolve({}); }
    });
  });
}

function sendFile(res, file) {
  fs.readFile(path.join(PUBLIC_DIR, file), (err, buf) => {
    if (err) return send(res, 404, { error: 'Halaman tidak ditemukan' });
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(buf);
  });
}

// ---------- Server ----------
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const parts = url.pathname.split('/').filter(Boolean);
  if (!(req.method === 'GET' && url.pathname === '/andon')) console.log(new Date().toISOString(), req.method, url.pathname);

  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
    });
    return res.end();
  }

  if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/dashboard')) return sendFile(res, 'dashboard.html');
  if (req.method === 'GET' && url.pathname === '/operator') return sendFile(res, 'operator.html');
  if (req.method === 'GET' && url.pathname === '/health') return send(res, 200, { ok: true, telegramButtons: !!TG_TOKEN });

  // Halaman operator -> n8n (lewat server, supaya browser tidak kena CORS)
  if (req.method === 'POST' && url.pathname === '/trigger') {
    const b = await readBody(req);
    if (!b.line || !b.station || !b.problem) return send(res, 400, { error: 'line, station, dan problem wajib diisi' });
    try {
      const r = await fetch(N8N_WEBHOOK, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ line: b.line, station: b.station, problem: b.problem, operator: b.operator || '-' }),
      });
      const text = await r.text();
      if (!r.ok) return send(res, 502, { error: `n8n membalas ${r.status}`, detail: text.slice(0, 300) });
      return send(res, 200, { ok: true, message: 'Andon terkirim ke n8n' });
    } catch (e) {
      return send(res, 502, { error: 'Tidak bisa menghubungi n8n', detail: e.message });
    }
  }

  if (parts[0] !== 'andon') return send(res, 404, { error: 'Not found' });

  if (parts.length === 2 && parts[1] === 'reset' && req.method === 'POST') {
    andons.clear();
    seq = 0;
    save();
    return send(res, 200, { ok: true });
  }

  if (parts.length === 1) {
    if (req.method === 'GET') return send(res, 200, [...andons.values()]);
    if (req.method === 'POST') {
      const b = await readBody(req);
      const id = b.id || `ANDON-${String(++seq).padStart(4, '0')}`;
      const andon = {
        id,
        line: b.line || 'UNKNOWN',
        station: b.station || 'UNKNOWN',
        problem: b.problem || '-',
        operator: b.operator || '-',
        status: 'open',
        createdAt: b.createdAt || new Date().toISOString(), // createdAt opsional: untuk seed data demo
        closedAt: null,
        handledBy: null,
        note: null,
      };
      andons.set(id, andon);
      save();
      return send(res, 201, andon);
    }
  }

  const andon = andons.get(parts[1]);
  if (!andon) return send(res, 404, { error: `Andon ${parts[1]} tidak ditemukan` });

  if (parts.length === 2 && req.method === 'GET') return send(res, 200, andon);

  if (parts.length === 3 && parts[2] === 'close' && req.method === 'POST') {
    const b = await readBody(req);
    return send(res, 200, closeAndon(andon, b));
  }

  send(res, 405, { error: 'Method not allowed' });
});

// ---------- Tombol "Tangani" di Telegram (long polling, tanpa URL publik) ----------
async function tg(method, body) {
  const r = await fetch(`https://api.telegram.org/bot${TG_TOKEN}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body || {}),
  });
  return r.json();
}

async function handleCallback(cb) {
  const [action, id] = String(cb.data || '').split(':');
  if (action !== 'close') return tg('answerCallbackQuery', { callback_query_id: cb.id });

  const who = [cb.from.first_name, cb.from.last_name].filter(Boolean).join(' ') || cb.from.username || 'Telegram';
  const andon = andons.get(id);
  let reply;
  if (!andon) reply = `Andon ${id} tidak ditemukan`;
  else if (andon.status === 'closed') reply = `${id} sudah ditutup oleh ${andon.handledBy}`;
  else {
    closeAndon(andon, { handledBy: who, note: 'Ditangani via Telegram' });
    reply = `${id} ditutup oleh ${who}`;
  }
  console.log('Telegram:', reply);
  await tg('answerCallbackQuery', { callback_query_id: cb.id, text: reply });
  if (cb.message) {
    // hapus tombol & tandai pesan sudah ditangani
    await tg('editMessageReplyMarkup', {
      chat_id: cb.message.chat.id,
      message_id: cb.message.message_id,
      reply_markup: { inline_keyboard: [[{ text: `✅ ${reply}`, callback_data: 'noop' }]] },
    });
  }
}

async function pollTelegram() {
  let offset = 0;
  const me = await tg('getMe').catch((e) => ({ ok: false, description: e.message }));
  if (!me.ok) {
    console.error('Telegram token tidak valid / tidak bisa dihubungi:', me.description);
    return;
  }
  const hook = await tg('getWebhookInfo');
  if (hook.ok && hook.result.url) {
    console.warn(`Bot @${me.result.username} punya webhook (${hook.result.url}); polling tombol dinonaktifkan.`);
    return;
  }
  console.log(`Polling tombol Telegram untuk bot @${me.result.username}`);
  for (;;) {
    try {
      const r = await tg('getUpdates', { offset, timeout: 30, allowed_updates: ['callback_query'] });
      if (!r.ok) throw new Error(r.description);
      for (const u of r.result) {
        offset = u.update_id + 1;
        if (u.callback_query) await handleCallback(u.callback_query).catch((e) => console.error('Callback gagal:', e.message));
      }
    } catch (e) {
      console.error('Polling Telegram error:', e.message);
      await new Promise((r) => setTimeout(r, 5000));
    }
  }
}

load();
server.listen(PORT, () => {
  console.log(`Mock Andon API listening on :${PORT}  (dashboard: /  operator: /operator)`);
  if (TG_TOKEN) pollTelegram();
  else console.log('TELEGRAM_BOT_TOKEN kosong: tombol "Tangani" di Telegram tidak aktif');
});
