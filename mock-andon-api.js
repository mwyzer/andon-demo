// Mock Andon API — penyimpanan in-memory, tanpa dependency.
// Endpoint:
//   GET  /health
//   GET  /andon              -> daftar semua Andon
//   POST /andon              -> buat Andon baru {line, station, problem, operator}
//   GET  /andon/:id          -> status satu Andon
//   POST /andon/:id/close    -> tutup Andon {handledBy, note}
const http = require('http');

const PORT = process.env.PORT || 3000;
const andons = new Map();
let seq = 0;

function send(res, code, body) {
  res.writeHead(code, { 'Content-Type': 'application/json' });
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

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const parts = url.pathname.split('/').filter(Boolean);
  console.log(new Date().toISOString(), req.method, url.pathname);

  if (req.method === 'GET' && url.pathname === '/health') return send(res, 200, { ok: true });

  if (parts[0] !== 'andon') return send(res, 404, { error: 'Not found' });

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
      return send(res, 201, andon);
    }
  }

  const andon = andons.get(parts[1]);
  if (!andon) return send(res, 404, { error: `Andon ${parts[1]} tidak ditemukan` });

  if (parts.length === 2 && req.method === 'GET') return send(res, 200, andon);

  if (parts.length === 3 && parts[2] === 'close' && req.method === 'POST') {
    const b = await readBody(req);
    andon.status = 'closed';
    andon.closedAt = b.closedAt || new Date().toISOString(); // closedAt opsional: untuk seed data demo
    andon.handledBy = b.handledBy || '-';
    andon.note = b.note || null;
    return send(res, 200, andon);
  }

  send(res, 405, { error: 'Method not allowed' });
});

server.listen(PORT, () => console.log(`Mock Andon API listening on :${PORT}`));
