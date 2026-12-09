// Tes pemantauan luar: kapan ping sukses, kapan /fail.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const wf = require('../n8n-andon-heartbeat.json');

const code = wf.nodes.find((n) => n.name === 'Nilai Status').parameters.jsCode;
const run = (json, url = 'https://hc/x/') => new Function('$input', '$env', code)({ first: () => ({ json }) }, { HEALTHCHECK_URL: url }).map((i) => i.json.url);

test('ping sukses hanya jika API hidup dan backup tidak gagal', () => {
  assert.deepEqual(run({ ok: true, backup: { ok: true } }), ['https://hc/x']);
  assert.deepEqual(run({ ok: true, backup: { enabled: false, ok: null } }), ['https://hc/x']);
  assert.deepEqual(run({ ok: true, backup: { ok: false } }), ['https://hc/x/fail']);
  assert.deepEqual(run({ error: 'ECONNREFUSED' }), ['https://hc/x/fail']);
  assert.deepEqual(run({ ok: true }, ''), [], 'URL kosong: tidak mengirim apa pun');
});
