# Demo n8n — Andon Call & Eskalasi Berjenjang

Operator menarik Andon → n8n menerima via webhook (dengan token) → simpan ke mock API (kategori 4M & PIC otomatis) → notifikasi Telegram ke **Team Leader + PIC (L1)**.
Kalau setelah 1 menit belum ada yang merespon → eskalasi ke **Supervisor (L2)**; 1 menit lagi → **Manager (L3)**.
Begitu Leader klik **👀 Saya ke lokasi** atau **✅ Tangani**, eskalasi berhenti. (Durasi dibuat pendek untuk demo.)

```
Webhook → Token Valid? ─tidak→ 401
              └ya→ Balas OK → Config → Simpan Andon → Telegram L1 (ke PIC) → Wait → Cek Status → open? ─ya→ Telegram L2 → Wait → Cek → open? ─ya→ Telegram L3
                                                                                               └tidak→ Telegram Update ←───────────────┘tidak
```

Status Andon: `open` (belum direspon) → `ack` (Leader menuju lokasi, eskalasi berhenti) → `closed` (selesai, ada catatan tindakan).

## Stack

| Komponen | Teknologi | Keterangan |
| --- | --- | --- |
| Orkestrasi | Docker Compose | 2 service: `n8n` & `mock-api`, timezone `Asia/Jakarta`, konfigurasi dari `.env` |
| Workflow automation | n8n `3.4.2` (`docker.n8n.io/n8nio/n8n:3.4.2`) | Port 5678, data tersimpan di volume `n8n_data` |
| Mock Andon API | Node.js 20 (`node:20-alpine`), modul bawaan | Port 3000, tanpa dependency (`mock-andon-api.js`); data disimpan di volume `andon_data` |
| Notifikasi | Telegram Bot API | Eskalasi L1/L2/L3, tombol interaktif, catatan tindakan, laporan shift & mingguan |
| AI | Google Gemini (`models/gemini-3.1-flash-lite`) via n8n | Klasifikasi 4M & analisis laporan shift |
| Grafik | QuickChart (`quickchart.io`) | Grafik Pareto untuk laporan mingguan |
| Web UI | HTML + JavaScript murni (`public/`) | Dashboard Andon live & panel operator, disajikan oleh mock API |
| Tes | `node:test` (bawaan Node.js) | `tests/mock-api.test.js` |
| Tools demo | PowerShell (`seed-demo.ps1`, `deploy-workflows.ps1`), REST Client VS Code (`test-requests.http`) | Isi data demo, deploy workflow, uji endpoint |

## Menjalankan

```powershell
cd andon-demo
Copy-Item .env.example .env   # lalu isi (lihat "Konfigurasi .env")
docker compose up -d
docker compose ps
```

- n8n: http://localhost:5678 (buat akun owner saat pertama kali)
- **Dashboard Andon**: http://localhost:3000
- **Panel operator**: http://localhost:3000/operator (tombol besar *TARIK ANDON* → webhook n8n)
- Mock API: http://localhost:3000/health (menunjukkan apakah tombol Telegram & token webhook aktif)

## Konfigurasi `.env`

| Variabel | Fungsi |
| --- | --- |
| `TELEGRAM_BOT_TOKEN` | Token bot (@BotFather). Dipakai mock API untuk tombol 👀/✅ dan catatan tindakan. Kosong = tombol tidak aktif. |
| `TELEGRAM_CHAT_ID` | Chat utama (Leader, Supervisor, Manager, laporan). Cara mendapatkan: kirim pesan ke bot, buka `https://api.telegram.org/bot<TOKEN>/getUpdates`, ambil `chat.id`. |
| `TELEGRAM_CHAT_ID_MACHINE` / `_MATERIAL` / `_METHOD` / `_MAN` | Opsional: notifikasi L1 dikirim ke chat PIC sesuai kategori 4M. Kosong = ke `TELEGRAM_CHAT_ID`. |
| `ANDON_WEBHOOK_TOKEN` | Token rahasia webhook Andon (header `X-Andon-Token`). Kosong = webhook terbuka. |

`.env` tidak ikut di-commit. Setelah mengubahnya, jalankan `docker compose up -d` lagi.

## Setup n8n

1. **Telegram**: buat credential *Telegram API* di n8n dengan token bot.
2. **Gemini** (untuk laporan shift): buat API key di <https://aistudio.google.com/apikey> → credential *Google Gemini(PaLM) Api*.
3. **Import workflow**:
   - Pertama kali: menu ⋯ → *Import from File* → ketiga file `n8n-*.json`, pilih credential di node Telegram/Gemini, lalu publish/aktifkan.
   - Update berikutnya: `.\deploy-workflows.ps1`. Script ini meng-import semua `n8n-*.json`, **mempertahankan credential** yang sudah dipilih, mengaktifkan workflow, lalu me-restart n8n.

## Skenario demo

Buka **dashboard** di layar besar dan **panel operator** di HP/tablet, atau pakai PowerShell:

```powershell
$token = (Select-String .env -Pattern '^ANDON_WEBHOOK_TOKEN=(.*)').Matches.Groups[1].Value
$body = @{ line="Assembly Line 2"; station="Torque Station 5"; problem="Nutrunner torque NG"; operator="Budi" } | ConvertTo-Json
Invoke-RestMethod -Method Post -Uri http://localhost:5678/webhook/andon -Headers @{ 'X-Andon-Token' = $token } -ContentType application/json -Body $body
```

- **Skenario A (eskalasi penuh)**: diamkan → L1, L2, L3 terkirim dalam ~2 menit; tile line di dashboard berubah kuning → oranye → merah berkedip (dengan sirene jika suara aktif).
- **Skenario B (direspon)**: dalam 1 menit klik **👀 Saya ke lokasi** di Telegram atau **Ke lokasi** di dashboard → eskalasi berhenti, status `DITANGANI`.
- **Skenario C (ditutup + catatan)**: klik **✅ Tangani** di Telegram → bot bertanya *"Apa tindakan yang dilakukan?"* → balas (reply) pesan itu → catatan tersimpan dan muncul di dashboard & laporan.
- Lewat API:
  ```powershell
  Invoke-RestMethod -Method Post http://localhost:3000/andon/ANDON-0001/ack   -ContentType application/json -Body '{"by":"Leader Andi"}'
  Invoke-RestMethod -Method Post http://localhost:3000/andon/ANDON-0001/close -ContentType application/json -Body '{"handledBy":"Leader Andi","note":"Ganti socket"}'
  ```

## Dashboard

- **Live**: status per line, andon aktif dengan timer & level eskalasi, KPI hari ini (andon, downtime, respon rata-rata, MTTR), andon yang baru selesai.
- **🔊 Suara**: bunyi *beep* saat ada andon baru dan sirene saat andon mencapai L3. Klik tombolnya sekali untuk mengaktifkan (aturan browser).
- **⛶ Mode TV**: layar penuh dengan tampilan lebih besar untuk TV di lantai produksi.
- **Analisis**: grafik live per periode (24 jam / 7 hari / 30 hari) dan line: Pareto downtime per masalah dengan persentase kumulatif & batas *vital few* 80%, downtime per kategori 4M (dengan PIC), per line, dan tren per jam/hari. Arahkan kursor ke batang untuk detail.
- **Riwayat**: filter per tanggal, line, kategori 4M, status, dan teks; ringkasan downtime/respon/MTTR; **⬇ Ekspor CSV** (bisa dibuka di Excel).

## Kategori 4M & PIC

Mock API mengklasifikasikan masalah dengan aturan kata kunci saat Andon dibuat, supaya notifikasi L1 langsung tahu tujuannya tanpa menunggu AI:

| Kategori | PIC | Contoh kata kunci |
| --- | --- | --- |
| Machine | Maintenance | robot, alarm, die, sensor, torque, kompresor, oven |
| Material | PPIC / Gudang | material, habis, supplier, stok |
| Method | Engineering / QC | setting, SOP, debu, burry, tidak standar |
| Man | Team Leader | operator, absen, tidak hadir |

Laporan shift tetap memakai Gemini untuk klasifikasi 4M (lebih fleksibel untuk teks bebas).

## Workflow 2 — Laporan Downtime per Shift

Rekap andon per shift dikirim ke Telegram: total andon, total downtime, MTTR, downtime per line, top 3 masalah, kategori 4M, andon yang masih open, dan analisis AI.

```
Akhir Shift (07/15/23 WIB) ─┐
                            ├→ Config Laporan → Ambil Data → Hitung Downtime → Klasifikasi 4M (Gemini) → Hitung 4M → Analisis AI (Gemini) → Telegram
Webhook Laporan (manual) ───┘
```

- Otomatis tiap 07:00, 15:00, 23:00 WIB (rekap 8 jam terakhir = 1 shift).
- Manual: buka `http://localhost:5678/webhook/downtime-report` — tambah `?hours=24` untuk rekap 24 jam.
- Node *Klasifikasi 4M (Gemini)* hanya mengelompokkan masalah; node *Hitung 4M* (Code) yang menjumlahkan menit & persentase, sehingga angkanya selalu tepat. Jika Gemini gagal, laporan angka tetap terkirim.

## Workflow 3 — Laporan Mingguan (Pareto)

Grafik Pareto downtime per masalah (batang = menit, garis = kumulatif %) dikirim sebagai gambar ke Telegram, dengan ringkasan: total andon & downtime, MTTR, respon rata-rata, *vital few* (masalah penyumbang ≈80% downtime), dan proporsi 4M.

```
Senin 07:00 WIB ───────────┐
                           ├→ Config Mingguan → Ambil Data → Hitung Pareto → Buat Grafik (QuickChart) → Telegram (foto)
Webhook Mingguan (manual) ─┘
```

- Manual: buka `http://localhost:5678/webhook/weekly-report` — tambah `?days=30` untuk 30 hari.
- Grafik dibuat oleh layanan publik QuickChart: nama masalah & angka downtime dikirim ke `quickchart.io`.

## Data demo

```powershell
.\seed-demo.ps1                 # 10 andon dalam 1 shift (8 closed, 1 ditangani, 1 open)
.\seed-demo.ps1 -Report         # + kirim laporan shift ke Telegram
.\seed-demo.ps1 -Week -Report   # + data 6 hari sebelumnya, kirim laporan shift & Pareto mingguan
```

Seed menghapus data lama (tambah `-Keep` untuk mempertahankannya) dan tidak memicu notifikasi eskalasi.

**Perhitungan**: durasi = `closedAt − createdAt` (andon yang belum closed dihitung sampai sekarang); waktu respon = `ackAt − createdAt`; MTTR = rata-rata durasi andon closed.

## Tes otomatis

```powershell
node --test
```

Menjalankan mock API di port & file data sementara (tidak mengganggu container), lalu menguji pembuatan andon, kategori 4M, ack, close, catatan, persistensi data setelah restart, dan reset.

## Keamanan

- Webhook Andon menolak request tanpa header `X-Andon-Token` yang benar (HTTP 401) jika `ANDON_WEBHOOK_TOKEN` diisi. Panel operator mengirim token dari server, jadi token tidak terlihat di browser.
- Chat ID & token dibaca dari `.env` (`$env.*` di n8n, diaktifkan lewat `N8N_BLOCK_ENV_ACCESS_IN_NODE=false`), tidak disimpan di file workflow.
- Versi image n8n dikunci; naikkan versi secara sadar dengan mengubah tag di `docker-compose.yml`.
- Webhook laporan (`downtime-report`, `weekly-report`) dan mock API masih terbuka tanpa autentikasi — cukup untuk demo lokal, jangan dibuka ke internet.

## Catatan

- Di dalam Docker, n8n memanggil API lewat `http://mock-api:3000` (bukan localhost).
- Data mock API disimpan di volume `andon_data` (tetap ada saat restart). Hapus dengan `POST /andon/reset` atau `docker compose down -v`.
- Tombol Telegram memakai *long polling*; tidak aktif jika bot memakai webhook (mis. node *Telegram Trigger*).
- Stop: `docker compose down` (tambah `-v` untuk hapus data n8n & andon).
