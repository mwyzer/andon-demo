// Evaluasi klasifikasi 4M & deteksi bahaya. Tambahkan contoh nyata dari lantai produksi di sini.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const src = fs.readFileSync(path.join(__dirname, '..', 'mock-andon-api.js'), 'utf8').replace(/\r/g, '');
const rules = src.slice(src.indexOf('const RULES'), src.indexOf('// ---------- Penyimpanan'));
const { classify, isDanger } = new Function(`${rules}; return { classify, isDanger };`)();

const CASES = {
  Machine: ['Robot alarm - electrode tip aus', 'Nutrunner torque NG', 'Die macet / misfeed', 'Tekanan udara drop', 'Sensor safety trip', 'Suhu oven tidak stabil', 'Jig longgar', 'Conveyor berhenti', 'Motor panas', 'Robot berhenti, operator sudah reset'],
  Material: ['Material habis di line', 'Part telat dari supplier', 'Komponen cacat dari supplier', 'Stok baut kosong', 'Part belum datang', 'Baut habis'],
  Method: ['Cacat cat / bintik debu', 'Hasil las tidak standar', 'Burry pada part', 'Setting parameter salah', 'SOP belum diperbarui', 'Area kerja kotor'],
  Man: ['Operator tidak hadir', 'Salah pasang part', 'Operator baru belum training', 'Operator sakit', 'Kurang orang di line'],
};
test('klasifikasi 4M', () => {
  const miss = Object.entries(CASES).flatMap(([c, l]) => l.filter((p) => classify(p) !== c).map((p) => `${p}: ${classify(p)}, seharusnya ${c}`));
  assert.deepEqual(miss, []);
});
test('deteksi bahaya', () => {
  const yes = ['Ada api di panel', 'asap dari motor', 'Tangan operator terjepit', 'Operator pingsan', 'Bau gas di oven', 'Oli tumpah di lantai', 'Operator kena setrum', 'Tangan berdarah', 'Panel meledak', 'Operator terpeleset'];
  const no = ['Part tidak rapi', 'Material habis di line', 'Suhu oven tidak stabil', 'Nutrunner torque NG', 'Tekanan udara drop'];
  assert.deepEqual([yes.filter((p) => !isDanger(p)), no.filter(isDanger)], [[], []]);
});
