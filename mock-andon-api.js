// Mock Andon API — tanpa dependency (hanya modul bawaan Node.js 20).
// Endpoint:
//   GET  /health
//   GET  /andon              -> daftar semua Andon
//   POST /andon              -> buat Andon baru {line, station, problem, operator, danger}; kategori 4M & PIC diisi otomatis
//   GET  /andon/:id          -> status satu Andon
//   POST /andon/:id/ack      -> Andon diakui / sedang ditangani {by}  (status: ack, eskalasi berhenti)
//   POST /andon/:id/close    -> tutup Andon {handledBy, note}
//   POST /andon/:id/note     -> isi/ubah catatan tindakan {note}
//   POST /andon/:id/voice    -> kirim pesan suara (Gemini TTS) ke Telegram {level: 1|2|3, chatId}; balas 202, proses di latar
//   GET  /andon/:id/voice?level=1|2|3 -> pengumuman suara (WAV) untuk dashboard; di-cache per andon & level
//   POST /andon/:id/notified -> catat notifikasi level yang terkirim {level: 1|2|3|4, ok: true, to, need}; 4 = pengingat belum selesai.
//                               to = penerima pesan ini, need = semua penerima level itu; level selesai jika semuanya sudah dapat
//   POST /escalations/claim  -> ambil eskalasi yang terlewat (dipakai workflow pemulihan); ?reminders=1: termasuk pengingat andon ack yang belum ditutup
//   POST /andon/reset        -> hapus semua data andon & produksi (untuk demo)
//   GET  /production         -> daftar hasil produksi
//   POST /production         -> catat hasil produksi {line, start, end, total, reject, breakMin, cycleSec}
//   DELETE /production/:id   -> hapus catatan produksi (salah input)
//   GET  /oee?days=1|7|30&line= -> OEE, Availability, Performance, Quality (total, per line, tren)
//   POST /trigger            -> tarik Andon lewat n8n (dipakai halaman operator)
//   POST /login              -> login perangkat dengan {pin}, membalas cookie
// Akses (jika ANDON_API_TOKEN / ANDON_PIN diisi):
//   tanpa login        : semua GET dan POST /trigger (menarik andon tidak boleh terhalang PIN)
//   PIN atau API token : ack, close, note, produksi
//   API token saja     : POST /andon, POST /andon/:id/voice, /notified, /escalations/claim, POST /andon/reset  (header X-Api-Token)
// Halaman:
//   GET  /                   -> dashboard Andon live (public/dashboard.html)
//   GET  /operator           -> panel operator "Tarik Andon" (public/operator.html)
// Data disimpan ke DATA_FILE supaya tidak hilang saat container restart.
// Jika TELEGRAM_BOT_TOKEN diisi, API juga mem-polling Telegram untuk tombol "Saya ke lokasi" / "Tangani"
// dan menyimpan balasan catatan tindakan.
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = process.env.PORT || 3000;
const DATA_FILE = process.env.DATA_FILE || path.join(__dirname, 'data', 'andons.json');
const PUBLIC_DIR = path.join(__dirname, 'public');
const N8N_WEBHOOK = process.env.N8N_WEBHOOK_URL || 'http://n8n:5678/webhook/andon';
const WEBHOOK_TOKEN = (process.env.ANDON_WEBHOOK_TOKEN || '').trim();
const API_TOKEN = (process.env.ANDON_API_TOKEN || '').trim();
const PIN = (process.env.ANDON_PIN || '').trim();
const TG_TOKEN = (process.env.TELEGRAM_BOT_TOKEN || '').trim();
const GEMINI_KEY = (process.env.GEMINI_API_KEY || '').trim();
const TTS_MODEL = (process.env.GEMINI_TTS_MODEL || 'gemini-2.5-flash-preview-tts').trim();
const TTS_VOICE = (process.env.GEMINI_TTS_VOICE || 'Kore').trim();

// ---------- Kategori 4M (aturan kata kunci: cepat & konsisten untuk notifikasi real-time) ----------
const RULES = [
  ['Material', /material|supplier|habis|stok|telat|kurang part|part (belum|kurang|kosong)|komponen/i],
  ['Man', /operator (tidak|tdk|sakit|izin|baru|belum|kurang|telat|terlambat|salah)|(kurang|tidak ada) (orang|operator)|absen|tidak hadir|salah (pasang|ambil|input)|human|training/i],
  ['Method', /setting|parameter|sop|prosedur|debu|kotor|kebersihan|burry|tidak standar|kualitas|cacat cat/i],
  ['Machine', /robot|alarm|mesin|die|sensor|torque|nutrunner|electrode|tip|kompresor|udara|listrik|oven|suhu|jig|tool|macet|misfeed|trip|error|bocor|rusak/i],
];
// Andon berbahaya (keselamatan): dashboard memutar sirene + pengumuman 3x berturut-turut
const DANGER = /kondisi bahaya|\bapi\b|kebakaran|terbakar|asap|ledak|cedera|luka|kecelakaan|terjepit|tertimpa|jatuh dari|pingsan|tersengat|kesetrum|setrum|berdarah|terpeleset|terbentur|terpotong|korsleting|percikan|bocor gas|gas bocor|bau gas|kimia|tumpahan|\bb3\b|oli tumpah/i;
const isDanger = (problem) => DANGER.test(problem || '');
const PIC = { Machine: 'Maintenance', Material: 'PPIC / Gudang', Method: 'Engineering / QC', Man: 'Team Leader' };

function classify(problem) {
  const hit = RULES.find(([, re]) => re.test(problem || ''));
  return hit ? hit[0] : 'Machine';
}

// ---------- Penyimpanan ----------
// File rusak disisihkan, supaya penyimpanan berikutnya tidak menimpanya
function keepCorrupt(file, e) {
  if (e.code === 'ENOENT') return;
  console.error(`Gagal membaca ${file}:`, e.message);
  try { fs.renameSync(file, `${file}.rusak-${Date.now()}`); } catch (err) { console.error('Gagal menyisihkan file:', err.message); }
}
const andons = new Map();
// Nomor terakhir disimpan terpisah dan tidak pernah mundur (juga setelah reset/restore),
// supaya tombol Telegram & suara andon lama tidak mengenai andon baru.
const SEQ_FILE = path.join(path.dirname(DATA_FILE), 'seq.json');
let seq = 0;

function load() {
  try {
    const n = JSON.parse(fs.readFileSync(SEQ_FILE, 'utf8'));
    if (!Number.isSafeInteger(n) || n < 0) throw new Error('nomor urut tidak valid');
    seq = n;
  } catch (e) {
    keepCorrupt(SEQ_FILE, e);
  }
  try {
    const list = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
    for (const a of list) {
      andons.set(a.id, a);
      const n = parseInt(String(a.id).replace(/\D/g, ''), 10);
      if (n > seq) seq = n;
    }
    console.log(`Memuat ${andons.size} andon dari ${DATA_FILE}`);
  } catch (e) {
    keepCorrupt(DATA_FILE, e);
  }
}

function save() {
  try {
    fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true });
    fs.writeFileSync(SEQ_FILE + '.tmp', JSON.stringify(seq));
    fs.renameSync(SEQ_FILE + '.tmp', SEQ_FILE);
    const tmp = DATA_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify([...andons.values()], null, 2));
    fs.renameSync(tmp, DATA_FILE);
    return true;
  } catch (e) {
    console.error('Gagal menyimpan data:', e.message);
    return false;
  }
}

// ---------- Produksi & OEE ----------
const PROD_FILE = path.join(path.dirname(DATA_FILE), 'production.json');
// Cycle time ideal (detik/unit) bawaan per line. Angka contoh: sesuaikan dengan standar pabrik.
const CYCLE_SEC = { 'Assembly Line 2': 60, 'Welding Line 1': 45, 'Press Line 3': 12, 'Paint Line 1': 90 };
let production = [];

function loadProduction() {
  try {
    production = JSON.parse(fs.readFileSync(PROD_FILE, 'utf8'));
  } catch (e) {
    keepCorrupt(PROD_FILE, e);
  }
}

function saveProduction() {
  try {
    fs.mkdirSync(path.dirname(PROD_FILE), { recursive: true });
    fs.writeFileSync(PROD_FILE + '.tmp', JSON.stringify(production, null, 2));
    fs.renameSync(PROD_FILE + '.tmp', PROD_FILE);
    return true;
  } catch (e) {
    console.error('Gagal menyimpan data produksi:', e.message);
    return false;
  }
}

function addProduction(b) {
  const fail = (code, error) => ({ code, body: { error } });
  const line = String(b.line || '').trim();
  const start = Date.parse(b.start), end = Date.parse(b.end);
  const total = Number(b.total ?? NaN), reject = Number(b.reject ?? 0), breakMin = Number(b.breakMin ?? 0);
  const cycleSec = Number(b.cycleSec || (Object.hasOwn(CYCLE_SEC, line) ? CYCLE_SEC[line] : NaN));
  if (!line) return fail(400, 'line wajib diisi');
  if (!(end > start) || end - start > 86400000) return fail(400, 'Waktu selesai harus setelah waktu mulai, maksimal 24 jam');
  if (end > Date.now() + 5 * 60000) return fail(400, 'Waktu selesai tidak boleh di masa depan');
  if (!Number.isInteger(total) || total < 0) return fail(400, 'total harus bilangan bulat >= 0');
  if (!Number.isInteger(reject) || reject < 0 || reject > total) return fail(400, 'reject harus bilangan bulat antara 0 dan total');
  if (!(breakMin >= 0 && breakMin < (end - start) / 60000)) return fail(400, 'Istirahat harus lebih pendek dari durasi produksi');
  if (!(cycleSec > 0 && cycleSec < Infinity)) return fail(400, 'cycleSec wajib diisi (> 0) untuk line ini');
  const clash = production.find((p) => p.line === line && Date.parse(p.start) < end && Date.parse(p.end) > start);
  if (clash) return fail(409, `Periode bertabrakan dengan catatan produksi lain di ${line}`);
  const rec = { id: crypto.randomUUID(), line, start: new Date(start).toISOString(), end: new Date(end).toISOString(), total, reject, breakMin, cycleSec };
  production.push(rec);
  saveProduction();
  return { code: 201, body: rec };
}

// Menit andon di satu line dalam [start, end]; andon yang bersamaan dihitung sekali.
function downtimeMin(line, start, end) {
  const spans = [...andons.values()].filter((a) => a.line === line)
    .map((a) => [Math.max(start, Date.parse(a.createdAt)), Math.min(end, a.closedAt ? Date.parse(a.closedAt) : Date.now())])
    .filter(([s, e]) => e > s).sort((x, y) => x[0] - y[0]);
  let sum = 0, last = start;
  for (const [s, e] of spans) {
    if (e > last) { sum += e - Math.max(s, last); last = e; }
  }
  return sum / 60000;
}

// Gabungan beberapa catatan dihitung dari jumlah menit (bukan rata-rata persen), supaya bobotnya benar.
function oeeOf(records) {
  const t = { planned: 0, down: 0, ideal: 0, idealGood: 0, total: 0, reject: 0 };
  for (const p of records) {
    const start = Date.parse(p.start), end = Date.parse(p.end);
    const planned = (end - start) / 60000 - p.breakMin;
    t.planned += planned;
    t.down += Math.min(planned, downtimeMin(p.line, start, end));
    t.ideal += (p.total * p.cycleSec) / 60;
    t.idealGood += ((p.total - p.reject) * p.cycleSec) / 60;
    t.total += p.total;
    t.reject += p.reject;
  }
  const run = t.planned - t.down;
  const div = (a, b) => (b > 0 ? a / b : null);
  return {
    oee: div(t.idealGood, t.planned), availability: div(run, t.planned), performance: div(t.ideal, run), quality: div(t.idealGood, t.ideal),
    plannedMin: t.planned, total: t.total, reject: t.reject,
    loss: { availability: t.down, performance: run - t.ideal, quality: t.ideal - t.idealGood }, // menit
  };
}

function oeeReport(days, line) {
  const from = new Date();
  if (days === 1) from.setTime(from.getTime() - 86400000);
  else { from.setHours(0, 0, 0, 0); from.setDate(from.getDate() - days + 1); }
  const rows = production.filter((p) => Date.parse(p.start) >= from.getTime() && (!line || p.line === line));
  let trend;
  if (days === 1) { // 24 jam: per waktu mulai produksi (shift)
    trend = [...new Set(rows.map((p) => p.start))].sort().map((t) => ({ t, ...oeeOf(rows.filter((p) => p.start === t)) }));
  } else {
    trend = Array.from({ length: days }, (_, i) => {
      const d = new Date(from); d.setDate(d.getDate() + i);
      const next = new Date(d); next.setDate(next.getDate() + 1);
      return { t: d.toISOString(), ...oeeOf(rows.filter((p) => Date.parse(p.start) >= d.getTime() && Date.parse(p.start) < next.getTime())) };
    });
  }
  return {
    summary: oeeOf(rows),
    lines: [...new Set(rows.map((p) => p.line))].sort().map((l) => ({ line: l, ...oeeOf(rows.filter((p) => p.line === l)) })),
    trend,
    records: [...rows].sort((a, b) => Date.parse(b.start) - Date.parse(a.start)),
    allLines: [...new Set([...Object.keys(CYCLE_SEC), ...production.map((p) => p.line)])].sort(),
    cycleSec: CYCLE_SEC,
  };
}

function ackAndon(andon, { by, ackAt } = {}) {
  if (andon.status === 'open') {
    andon.status = 'ack';
    andon.ackAt = ackAt || new Date().toISOString();
    andon.ackBy = by || '-';
    save();
  }
  return andon;
}

function closeAndon(andon, { handledBy, note, closedAt, ackAt } = {}) {
  if (andon.status === 'closed') return andon; // penutupan pertama yang berlaku; catatan diubah lewat /note
  if (!andon.ackAt) {
    // ditutup langsung tanpa "Saya ke lokasi": waktu respon = waktu tutup
    andon.ackAt = ackAt || closedAt || new Date().toISOString();
    andon.ackBy = handledBy || '-';
  }
  andon.status = 'closed';
  andon.closedAt = closedAt || new Date().toISOString(); // closedAt opsional: untuk seed data demo
  andon.handledBy = handledBy || '-';
  andon.note = note || null;
  save();
  return andon;
}

// ---------- Backup ----------
// Satu file per jam (hanya jika data berubah) di BACKUP_DIR. Disimpan: 48 file terbaru + file terakhir
// tiap hari untuk 90 hari yang punya data + 20 salinan sebelum reset/restore. Kosong = backup mati.
const BACKUP_DIR = (process.env.BACKUP_DIR || '').trim();
const backupState = { enabled: !!BACKUP_DIR, ok: null, checkedAt: null };

function writeBackup(prefix) {
  if (!BACKUP_DIR || (!andons.size && !production.length)) return true; // data kosong tidak menimpa backup
  try {
    fs.mkdirSync(BACKUP_DIR, { recursive: true });
    const d = new Date(), p = (n) => String(n).padStart(2, '0');
    const day = `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}`;
    const list = (re) => fs.readdirSync(BACKUP_DIR).filter((f) => re.test(f)).sort().reverse();
    const hourly = /^andon-\d{8}-\d{2}\.json$/, before = /^sebelum-\d{8}-\d{6}-\d{3}\.json$/;
    const data = JSON.stringify({ andons: [...andons.values()], production }, null, 2);
    const last = list(hourly)[0];
    if (prefix || !last || fs.readFileSync(path.join(BACKUP_DIR, last), 'utf8') !== data) {
      const name = prefix
        ? `${prefix}-${day}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}-${String(d.getMilliseconds()).padStart(3, '0')}.json`
        : `andon-${day}-${p(d.getHours())}.json`;
      const file = path.join(BACKUP_DIR, name);
      fs.writeFileSync(file + '.tmp', data);
      fs.renameSync(file + '.tmp', file);
      console.log('Backup tersimpan:', name);
    }
    const files = list(hourly);
    const daily = files.filter((f, i) => i === 0 || f.slice(6, 14) !== files[i - 1].slice(6, 14)).slice(0, 90);
    const keep = new Set([...files.slice(0, 48), ...daily]);
    for (const f of [...files.filter((x) => !keep.has(x)), ...list(before).slice(20)]) fs.unlinkSync(path.join(BACKUP_DIR, f));
    backupState.ok = true;
  } catch (e) {
    console.error('BACKUP GAGAL:', e.message);
    backupState.ok = false;
  }
  backupState.checkedAt = new Date().toISOString();
  return backupState.ok;
}

// node mock-andon-api.js --restore <file>  (dipanggil restore-backup.ps1 saat server berhenti)
function restoreBackup(name) {
  const b = JSON.parse(fs.readFileSync(path.join(BACKUP_DIR, path.basename(name)), 'utf8'));
  if (!Array.isArray(b.andons) || !Array.isArray(b.production)) throw new Error('isi file backup tidak valid');
  if (!writeBackup('sebelum')) throw new Error('data sekarang gagal dibackup, restore dibatalkan');
  andons.clear();
  for (const a of b.andons) {
    if (a.status !== 'closed') {
      delete a.notified; // andon lama tidak boleh memicu notifikasi "belum direspon"
      console.warn(`PERHATIAN: ${a.id} (${a.problem}) masih ${a.status} di backup. Cek dan tutup di dashboard.`);
    }
    andons.set(a.id, a);
  }
  production = b.production;
  if (!save() || !saveProduction()) throw new Error('data gagal disimpan');
  console.log(`Dipulihkan: ${andons.size} andon, ${production.length} catatan produksi`);
}

// ---------- Pemulihan eskalasi ----------
// Alur utama ada di n8n, tetapi jedanya bisa hilang jika n8n restart. andon.notified mencatat level yang
// sudah terkirim; level yang lewat jadwal + GRACE diambil workflow pemulihan lewat /escalations/claim.
// Andon tanpa notified (seed, data lama) tidak ikut, supaya tidak memicu notifikasi.
const GRACE_MS = 30000; // beri waktu alur utama selesai mengirim, supaya tidak dobel
const LEASE_MS = 90000; // sudah diambil tetapi tidak dikonfirmasi terkirim: boleh diambil lagi
const leases = new Map(); // "id:level" -> waktu diambil

// Level 4 = pengingat (sekali) untuk andon yang sudah direspon tetapi belum ditutup setelah sekian menit.
// Hanya diberikan jika diminta, supaya workflow versi lama yang belum mengenal level 4 tidak error.
const minutes = (v, fallback) => (Number(v) > 0 ? Number(v) : fallback);
const ACK_REMIND_MIN = minutes(process.env.ACK_REMIND_MIN, 15);
const ACK_REMIND_DANGER_MIN = minutes(process.env.ACK_REMIND_DANGER_MIN, 3);

// Jeda eskalasi (menit sejak andon ditarik). Disalin ke setiap andon (escMin) saat dibuat; n8n, dashboard,
// dan teks suara membacanya dari sana, jadi mengubah .env tidak mengganggu andon yang sedang berjalan.
const l2Min = minutes(process.env.ESC_L2_MIN, 1);
const l3Min = minutes(process.env.ESC_L3_MIN, l2Min * 2);
if (l3Min <= l2Min) console.warn(`PERINGATAN: ESC_L3_MIN harus lebih besar dari ESC_L2_MIN; dipakai ${l2Min * 2} menit`);
const ESC_MIN = { l2: l2Min, l3: l3Min > l2Min ? l3Min : l2Min * 2 };
const escMin = (a) => a.escMin || { l2: 1, l3: 2 }; // andon lama dibuat dengan jeda 1 & 2 menit

function claimEscalations(reminders, now = Date.now()) {
  for (const [k, t] of leases) if (now - t >= LEASE_MS) leases.delete(k);
  const due = [];
  for (const a of andons.values()) {
    if (a.status === 'closed' || !a.notified || (a.status === 'ack' && !reminders)) continue;
    const remindMin = a.danger ? ACK_REMIND_DANGER_MIN : ACK_REMIND_MIN;
    for (const level of a.status === 'ack' ? [4] : [1, 2, 3]) {
      const dueAt = level === 4
        ? Date.parse(a.ackAt) + remindMin * 60000
        : Date.parse(a.createdAt) + (a.danger || level === 1 ? 0 : escMin(a)[`l${level}`] * 60000) + GRACE_MS;
      const key = `${a.id}:${level}`;
      if (a.notified[level] || now < dueAt || leases.has(key)) continue;
      leases.set(key, now);
      due.push({ ...a, level });
    }
  }
  // bahaya dulu, lalu yang paling lama menunggu
  return due.sort((x, y) => y.danger - x.danger || Date.parse(x.createdAt) - Date.parse(y.createdAt) || x.level - y.level);
}

// ---------- HTTP helper ----------
function send(res, code, body) {
  res.writeHead(code, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

function readBody(req) {
  return new Promise((resolve) => {
    let data = '';
    req.setEncoding('utf8');
    req.on('data', (c) => { if (data.length < 100000) data += c; }); // batas ±100 KB
    req.on('error', () => resolve({}));
    req.on('end', () => {
      let b;
      try { b = JSON.parse(data); } catch { /* bukan JSON */ }
      resolve(b && typeof b === 'object' ? b : {});
    });
  });
}

// ---------- Akses ----------
const same = (a, b) => {
  const h = (s) => crypto.createHash('sha256').update(String(s)).digest();
  return crypto.timingSafeEqual(h(a), h(b));
};
const OPEN = !API_TOKEN && !PIN; // keduanya kosong: tanpa proteksi (hanya untuk coba-coba lokal)
const SESSION = crypto.createHmac('sha256', `${API_TOKEN}:${PIN}`).update('andon-session').digest('hex');
const isService = (req) => OPEN || (!!API_TOKEN && same(req.headers['x-api-token'] || '', API_TOKEN));
const isUser = (req) => {
  const c = /(?:^|;\s*)andon=([^;]+)/.exec(req.headers.cookie || '');
  return isService(req) || (!!PIN && !!c && same(c[1], SESSION));
};
// Browser selalu mengirim Origin pada POST/DELETE lintas situs; n8n & skrip tidak mengirimnya
function crossSite(req) {
  if (!req.headers.origin) return false;
  try { return new URL(req.headers.origin).host !== req.headers.host; } catch { return true; }
}
let pinFails = []; // waktu PIN salah; maks 10 per 5 menit (semua perangkat, karena IP asli tidak terlihat di balik Docker)
function login(res, pin) {
  if (!PIN) return send(res, 400, { error: 'ANDON_PIN belum diisi' });
  pinFails = pinFails.filter((t) => Date.now() - t < 5 * 60000);
  if (pinFails.length >= 10) return send(res, 429, { error: 'Terlalu banyak PIN salah. Coba lagi 5 menit lagi.' });
  if (!same(pin ?? '', PIN)) { pinFails.push(Date.now()); return send(res, 401, { error: 'PIN salah' }); }
  res.setHeader('Set-Cookie', `andon=${SESSION}; Path=/; Max-Age=31536000; HttpOnly; SameSite=Strict`);
  return send(res, 200, { ok: true });
}
const clip = (v, fallback) => String(v || fallback).slice(0, 300); // teks terlalu panjang bisa ditolak Telegram

function sendFile(res, file) {
  fs.readFile(path.join(PUBLIC_DIR, file), (err, buf) => {
    if (err) return send(res, 404, { error: 'Halaman tidak ditemukan' });
    // no-cache: layar dashboard selalu memuat versi terbaru setelah diperbarui
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
    res.end(buf);
  });
}

// ---------- Server ----------
const server = http.createServer((req, res) => {
  // satu request yang rusak tidak boleh mematikan server
  handle(req, res).catch((e) => {
    console.error('Request gagal:', e.message);
    if (!res.headersSent) send(res, 400, { error: 'Request tidak valid' });
    else res.end();
  });
});

async function handle(req, res) {
  const url = new URL(req.url, 'http://localhost');
  const parts = url.pathname.split('/').filter(Boolean);
  if (!(req.method === 'GET' && ['/andon', '/oee'].includes(url.pathname))) console.log(new Date().toISOString(), req.method, url.pathname);

  if (req.method !== 'GET') {
    if (crossSite(req)) return send(res, 403, { error: 'Permintaan dari situs lain ditolak' });
    if (req.method === 'POST' && url.pathname === '/login') return login(res, (await readBody(req)).pin);
    const open = req.method === 'POST' && url.pathname === '/trigger';
    const userOk = parts[0] === 'production' || (parts.length === 3 && ['ack', 'close', 'note'].includes(parts[2]));
    if (!open && !(userOk ? isUser(req) : isService(req))) {
      return send(res, 401, { error: userOk ? 'Perlu PIN' : 'Perlu header X-Api-Token', pin: userOk && !!PIN });
    }
  }

  if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/dashboard')) return sendFile(res, 'dashboard.html');
  if (req.method === 'GET' && url.pathname === '/operator') return sendFile(res, 'operator.html');
  if (req.method === 'GET' && url.pathname === '/health') return send(res, 200, { ok: true, telegramButtons: !!TG_TOKEN, voice: !!(TG_TOKEN && GEMINI_KEY), webhookToken: !!WEBHOOK_TOKEN, backup: backupState });

  // Halaman operator -> n8n (lewat server, supaya browser tidak kena CORS & token tidak terlihat di browser)
  if (req.method === 'POST' && url.pathname === '/trigger') {
    const b = await readBody(req);
    if (!b.line || !b.station || !b.problem) return send(res, 400, { error: 'line, station, dan problem wajib diisi' });
    try {
      const headers = { 'Content-Type': 'application/json' };
      if (WEBHOOK_TOKEN) headers['X-Andon-Token'] = WEBHOOK_TOKEN;
      const r = await fetch(N8N_WEBHOOK, {
        method: 'POST',
        headers,
        body: JSON.stringify({ line: clip(b.line), station: clip(b.station), problem: clip(b.problem), operator: clip(b.operator, '-'), danger: b.danger === true }),
      });
      const text = await r.text();
      if (!r.ok) return send(res, 502, { error: `n8n membalas ${r.status}`, detail: text.slice(0, 300) });
      return send(res, 200, { ok: true, message: 'Andon terkirim ke n8n' });
    } catch (e) {
      return send(res, 502, { error: 'Tidak bisa menghubungi n8n', detail: e.message });
    }
  }

  if (req.method === 'GET' && url.pathname === '/oee') {
    const days = [1, 7, 30].includes(Number(url.searchParams.get('days'))) ? Number(url.searchParams.get('days')) : 7;
    return send(res, 200, oeeReport(days, url.searchParams.get('line')));
  }
  if (parts[0] === 'production') {
    if (parts.length === 1 && req.method === 'GET') return send(res, 200, production);
    if (parts.length === 1 && req.method === 'POST') {
      const r = addProduction(await readBody(req));
      return send(res, r.code, r.body);
    }
    if (parts.length === 2 && req.method === 'DELETE') {
      const i = production.findIndex((p) => p.id === parts[1]);
      if (i < 0) return send(res, 404, { error: 'Catatan produksi tidak ditemukan' });
      production.splice(i, 1);
      saveProduction();
      return send(res, 200, { ok: true });
    }
    return send(res, 405, { error: 'Method not allowed' });
  }

  if (req.method === 'POST' && url.pathname === '/escalations/claim') return send(res, 200, { due: claimEscalations(url.searchParams.get('reminders') === '1') });

  if (parts[0] !== 'andon') return send(res, 404, { error: 'Not found' });

  if (parts.length === 2 && parts[1] === 'reset' && req.method === 'POST') {
    if (!writeBackup('sebelum')) return send(res, 500, { error: 'Backup gagal, reset dibatalkan. Cek folder backup.' });
    andons.clear();
    leases.clear();
    save(); // seq sengaja tidak direset
    production = [];
    saveProduction();
    return send(res, 200, { ok: true });
  }

  if (parts.length === 1) {
    if (req.method === 'GET') return send(res, 200, [...andons.values()]);
    if (req.method === 'POST') {
      const b = await readBody(req);
      // n8n mengulang request jika timeout: requestId yang sama tidak membuat andon ganda
      const dup = b.requestId && [...andons.values()].find((a) => a.requestId === b.requestId);
      if (dup) return send(res, 200, dup);
      const id = b.id || `ANDON-${String(++seq).padStart(4, '0')}`;
      const problem = clip(b.problem, '-');
      const category = b.category || classify(problem);
      const andon = {
        id,
        line: clip(b.line, 'UNKNOWN'),
        station: clip(b.station, 'UNKNOWN'),
        problem,
        operator: clip(b.operator, '-'),
        category,
        pic: PIC[category] || 'Team Leader',
        danger: b.danger === true || isDanger(problem), // tombol BAHAYA atau kata kunci
        escMin: ESC_MIN,
        status: 'open',
        createdAt: b.createdAt || new Date().toISOString(), // createdAt opsional: untuk seed data demo
        ackAt: null,
        ackBy: null,
        closedAt: null,
        handledBy: null,
        note: null,
        ...(b.requestId && { requestId: b.requestId, notified: {} }), // dari workflow eskalasi
      };
      andons.set(id, andon);
      save();
      return send(res, 201, andon);
    }
  }

  const andon = andons.get(parts[1]);
  if (!andon) return send(res, 404, { error: `Andon ${parts[1]} tidak ditemukan` });

  if (parts.length === 2 && req.method === 'GET') return send(res, 200, andon);

  if (parts.length === 3 && parts[2] === 'voice' && req.method === 'GET') {
    if (!GEMINI_KEY) return send(res, 503, { error: 'GEMINI_API_KEY kosong' });
    const level = [1, 2, 3].includes(Number(url.searchParams.get('level'))) ? Number(url.searchParams.get('level')) : 1;
    try {
      const wav = await voiceWav(andon, level);
      res.writeHead(200, { 'Content-Type': 'audio/wav', 'Content-Length': wav.length, 'Cache-Control': 'private, max-age=600' });
      return res.end(wav);
    } catch (e) {
      console.error(`Suara dashboard ${andon.id} gagal:`, e.message);
      return send(res, 502, { error: e.message });
    }
  }

  if (parts.length === 3 && req.method === 'POST') {
    const b = await readBody(req);
    if (parts[2] === 'ack') return send(res, 200, ackAndon(andon, b));
    if (parts[2] === 'close') return send(res, 200, closeAndon(andon, b));
    if (parts[2] === 'notified') {
      const level = Number(b.level);
      if (![1, 2, 3, 4].includes(level)) return send(res, 400, { error: 'level harus 1, 2, 3, atau 4' });
      if (b.ok !== true) leases.delete(`${andon.id}:${level}`); // gagal: coba lagi di pengecekan berikutnya
      if (b.ok !== true) console.error(`Notifikasi ${andon.id} L${level} gagal ke ${clip(b.to, 'penerima')}. Cek chat ID di .env.`);
      if (b.ok === true && andon.notified && !andon.notified[level]) {
        let done = true;
        if (b.to && Array.isArray(b.need)) {
          const sent = ((andon.sentTo ||= {})[level] ||= []); // nama peran, bukan chat ID: GET /andon terbuka
          if (!sent.includes(b.to)) sent.push(clip(b.to));
          done = b.need.every((x) => sent.includes(x));
        }
        if (done) andon.notified[level] = new Date().toISOString();
        save();
      }
      return send(res, 200, andon);
    }
    if (parts[2] === 'voice') {
      if (!TG_TOKEN || !GEMINI_KEY) return send(res, 200, { skipped: 'TELEGRAM_BOT_TOKEN / GEMINI_API_KEY kosong' });
      const chatId = b.chatId || process.env.TELEGRAM_CHAT_ID;
      if (!chatId) return send(res, 400, { error: 'chatId wajib' });
      sendVoice(andon, Number(b.level) || 1, chatId).catch((e) => console.error(`Pesan suara ${andon.id} gagal:`, e.message));
      return send(res, 202, { queued: true, id: andon.id, level: Number(b.level) || 1 });
    }
    if (parts[2] === 'note') {
      andon.note = b.note || null;
      save();
      return send(res, 200, andon);
    }
  }

  send(res, 405, { error: 'Method not allowed' });
}

// ---------- Telegram: tombol & catatan tindakan (long polling, tanpa URL publik) ----------
const pendingNotes = new Map(); // message_id pertanyaan catatan -> id andon

async function tg(method, body) {
  const r = await fetch(`https://api.telegram.org/bot${TG_TOKEN}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body || {}),
  });
  return r.json();
}

function keyboard(andon) {
  if (andon.status === 'closed') return [[{ text: `✅ Ditutup oleh ${andon.handledBy}`, callback_data: 'noop' }]];
  const row = [];
  if (andon.status === 'open') row.push({ text: '👀 Saya ke lokasi', callback_data: `ack:${andon.id}` });
  else row.push({ text: `👀 ${andon.ackBy} menuju lokasi`, callback_data: 'noop' });
  row.push({ text: '✅ Tangani', callback_data: `close:${andon.id}` });
  return [row];
}

async function handleCallback(cb) {
  const [action, id] = String(cb.data || '').split(':');
  if (action !== 'close' && action !== 'ack') return tg('answerCallbackQuery', { callback_query_id: cb.id });

  const who = [cb.from.first_name, cb.from.last_name].filter(Boolean).join(' ') || cb.from.username || 'Telegram';
  const andon = andons.get(id);
  let reply;
  if (!andon) reply = `Andon ${id} tidak ditemukan`;
  else if (andon.status === 'closed') reply = `${id} sudah ditutup oleh ${andon.handledBy}`;
  else if (action === 'ack') {
    if (andon.status === 'ack') reply = `${id} sudah ditangani ${andon.ackBy}`;
    else { ackAndon(andon, { by: who }); reply = `${who} menuju lokasi ${id}. Eskalasi dihentikan.`; }
  } else {
    closeAndon(andon, { handledBy: who, note: 'Ditangani via Telegram' });
    reply = `${id} ditutup oleh ${who}`;
  }
  console.log('Telegram:', reply);
  await tg('answerCallbackQuery', { callback_query_id: cb.id, text: reply });
  if (!cb.message || !andon) return;

  await tg('editMessageReplyMarkup', {
    chat_id: cb.message.chat.id,
    message_id: cb.message.message_id,
    reply_markup: { inline_keyboard: keyboard(andon) },
  });

  if (action === 'close' && andon.handledBy === who && andon.note === 'Ditangani via Telegram') {
    const q = await tg('sendMessage', {
      chat_id: cb.message.chat.id,
      text: `📝 ${andon.id} ditutup oleh ${who}.\nApa tindakan yang dilakukan? Balas (reply) pesan ini.`,
      reply_markup: { force_reply: true, input_field_placeholder: 'Contoh: ganti socket nutrunner' },
    });
    if (q.ok) pendingNotes.set(q.result.message_id, andon.id);
  }
}

async function handleMessage(msg) {
  const replyTo = msg.reply_to_message && msg.reply_to_message.message_id;
  if (!replyTo || !pendingNotes.has(replyTo) || !msg.text) return;
  const andon = andons.get(pendingNotes.get(replyTo));
  pendingNotes.delete(replyTo);
  if (!andon) return;
  andon.note = msg.text.trim();
  save();
  console.log(`Telegram: catatan ${andon.id} = ${andon.note}`);
  await tg('sendMessage', { chat_id: msg.chat.id, reply_to_message_id: msg.message_id, text: `✔ Catatan ${andon.id} tersimpan.` });
}

// ---------- Pesan suara: Gemini TTS -> PCM 24 kHz -> ffmpeg -> OGG/Opus -> sendVoice ----------
function voiceText(a, level) {
  return (a.danger ? 'Bahaya! Bahaya! Kondisi tidak aman. ' : '') + voiceBody(a, level);
}
function voiceBody(a, level) {
  const where = `${a.line}, ${a.station}. Masalah: ${a.problem}.`;
  if (level === 4) return `Pengingat. Andon di ${where} Sudah direspon, tetapi belum selesai. Supervisor, mohon cek ke lokasi.`;
  if (a.danger) return `Andon di ${where} Team Leader, Supervisor, dan Manager, segera ke lokasi.`;
  if (level === 3) return `Perhatian Manager Produksi! Eskalasi level tiga. Andon di ${where} Belum direspon lebih dari ${escMin(a).l3} menit. Line berisiko berhenti.`;
  if (level === 2) return `Perhatian Supervisor! Eskalasi level dua. Andon di ${where} Belum direspon lebih dari ${escMin(a).l2} menit.`;
  return `Perhatian! Andon di ${where} Kategori ${a.category}. ${a.pic} dan Team Leader, segera ke lokasi.`;
}

async function tts(text) {
  const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${TTS_MODEL}:generateContent`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': GEMINI_KEY },
    body: JSON.stringify({
      contents: [{ parts: [{ text: `Ucapkan dalam Bahasa Indonesia dengan nada tegas dan mendesak: ${text}` }] }],
      generationConfig: { responseModalities: ['AUDIO'], speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: TTS_VOICE } } } },
    }),
  });
  const j = await r.json();
  const data = j?.candidates?.[0]?.content?.parts?.find((p) => p.inlineData)?.inlineData?.data;
  if (!data) throw new Error(`Gemini TTS: ${j?.error?.message || 'tidak ada audio'}`);
  return Buffer.from(data, 'base64');
}

function pcmToOgg(pcm) {
  return new Promise((resolve, reject) => {
    const { spawn } = require('child_process');
    const ff = spawn('ffmpeg', ['-loglevel', 'error', '-f', 's16le', '-ar', '24000', '-ac', '1', '-i', 'pipe:0', '-c:a', 'libopus', '-b:a', '32k', '-f', 'ogg', 'pipe:1']);
    const out = [];
    let err = '';
    ff.stdout.on('data', (c) => out.push(c));
    ff.stderr.on('data', (c) => (err += c));
    ff.on('error', reject);
    ff.on('close', (code) => (code === 0 ? resolve(Buffer.concat(out)) : reject(new Error(`ffmpeg: ${err.trim()}`))));
    ff.stdin.end(pcm);
  });
}

// cache PCM per andon & level: Telegram dan dashboard memakai suara yang sama, Gemini cukup dipanggil sekali
const pcmCache = new Map();
function voicePcm(andon, level) {
  const key = `${andon.id}:${andon.danger && level !== 4 ? 'bahaya' : level}`; // andon bahaya: satu pengumuman untuk L1-L3
  if (!pcmCache.has(key)) {
    const job = tts(voiceText(andon, level));
    job.catch(() => pcmCache.delete(key));
    pcmCache.set(key, job);
    if (pcmCache.size > 60) pcmCache.delete(pcmCache.keys().next().value);
  }
  return pcmCache.get(key);
}

async function voiceWav(andon, level) {
  const pcm = await voicePcm(andon, level);
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + pcm.length, 4); h.write('WAVE', 8);
  h.write('fmt ', 12); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(24000, 24); h.writeUInt32LE(48000, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34);
  h.write('data', 36); h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}

async function sendVoice(andon, level, chatId) {
  const ogg = await pcmToOgg(await voicePcm(andon, level));
  const form = new FormData();
  form.append('chat_id', String(chatId));
  form.append('caption', `${andon.danger ? '⚠️ BAHAYA — ' : '🔊 '}${andon.id} — ${level === 4 ? 'Pengingat' : `L${level}`}`);
  form.append('voice', new Blob([ogg], { type: 'audio/ogg' }), `${andon.id}-L${level}.ogg`);
  const r = await (await fetch(`https://api.telegram.org/bot${TG_TOKEN}/sendVoice`, { method: 'POST', body: form })).json();
  if (!r.ok) throw new Error(`Telegram: ${r.description}`);
  console.log(`Pesan suara ${andon.id} L${level} terkirim`);
}

async function pollTelegram() {
  let offset = 0;
  // setelah PC menyala, internet sering belum siap: coba terus supaya tombol Telegram tetap aktif
  let me, hook;
  for (;;) {
    try {
      me = await tg('getMe');
      if (!me.ok) throw new Error(me.description);
      hook = await tg('getWebhookInfo');
      break;
    } catch (e) {
      console.error('Telegram token tidak valid / tidak bisa dihubungi, dicoba lagi 10 detik lagi:', e.message);
      await new Promise((r) => setTimeout(r, 10000));
    }
  }
  if (hook.ok && hook.result.url) {
    console.warn(`Bot @${me.result.username} punya webhook (${hook.result.url}); polling tombol dinonaktifkan.`);
    return;
  }
  console.log(`Polling tombol Telegram untuk bot @${me.result.username}`);
  for (;;) {
    try {
      const r = await tg('getUpdates', { offset, timeout: 30, allowed_updates: ['callback_query', 'message'] });
      if (!r.ok) throw new Error(r.description);
      for (const u of r.result) {
        offset = u.update_id + 1;
        const job = u.callback_query ? handleCallback(u.callback_query) : u.message ? handleMessage(u.message) : null;
        if (job) await job.catch((e) => console.error('Update Telegram gagal:', e.message));
      }
    } catch (e) {
      console.error('Polling Telegram error:', e.message);
      await new Promise((r) => setTimeout(r, 5000));
    }
  }
}

load();
loadProduction();
if (process.argv[2] === '--restore') {
  try { restoreBackup(process.argv[3] || ''); } catch (e) { console.error('RESTORE GAGAL:', e.message); process.exitCode = 1; }
} else server.listen(PORT, () => {
  writeBackup();
  setInterval(writeBackup, 10 * 60000, ''); // cek tiap 10 menit; file jam yang sama diperbarui
  console.log(`Mock Andon API listening on :${PORT}  (dashboard: /  operator: /operator)`);
  if (OPEN) console.warn('PERINGATAN: ANDON_API_TOKEN & ANDON_PIN kosong, API tanpa proteksi');
  if (TG_TOKEN) pollTelegram();
  else console.log('TELEGRAM_BOT_TOKEN kosong: tombol Telegram tidak aktif');
});
