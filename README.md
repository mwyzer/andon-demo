# Demo n8n — Andon Call & Eskalasi Berjenjang

Operator menarik Andon → n8n menerima via webhook (dengan token) → simpan ke mock API (kategori 4M & PIC otomatis) → notifikasi Telegram ke **Team Leader + PIC (L1)**.
Kalau setelah 1 menit belum ada yang merespon → eskalasi ke **Supervisor (L2)**; 1 menit lagi → **Manager (L3)**.
Begitu Leader klik **👀 Saya ke lokasi** atau **✅ Tangani**, eskalasi berhenti. (Durasi dibuat pendek untuk demo; atur dengan `ESC_L2_MIN` dan `ESC_L3_MIN` di `.env`.)

```
Webhook → Token Valid? ─tidak→ 401
              └ya→ Config → Simpan Andon (gagal → 503 + Telegram darurat) → Balas OK → Telegram L1 (Leader + PIC) → Wait → Cek Status → open? ─ya→ Telegram L2 → Wait → Cek → open? ─ya→ Telegram L3
                                                                                               └tidak→ Telegram Update ←───────────────┘tidak
```

Status Andon: `open` (belum direspon) → `ack` (Leader menuju lokasi, eskalasi berhenti) → `closed` (selesai, ada catatan tindakan).

## Perilaku saat ada gangguan

- **API Andon mati saat andon ditarik**: pemanggil webhook mendapat 503 (bukan "diterima") dan pesan darurat dikirim ke semua chat eskalasi.
- **Telegram gagal**: dicoba 3x, lalu eskalasi tetap lanjut ke level berikutnya.
- **Status tidak bisa dicek**: dianggap belum direspon, jadi eskalasi tetap jalan.
- **Andon bahaya** (dari tombol BAHAYA atau kata kunci api, asap, cedera, dll.): L1, L2, dan L3 dikirim berturut-turut tanpa menunggu jeda.
- **Sudah direspon tetapi belum ditutup**: setelah 15 menit (bahaya: 3 menit), satu pengingat ⏰ dikirim ke Leader, PIC, dan Supervisor, ditambah Manager untuk andon bahaya. Dikirim oleh workflow *Andon Pemulihan Eskalasi*, jadi tetap jalan setelah restart.
- **n8n / PC restart di tengah eskalasi**: workflow *Andon Pemulihan Eskalasi* mengecek setiap 30 detik dan mengirim level yang belum terkirim (bertanda 🔁) selama andon masih `open`. Pesan yang gagal juga dikirim ulang, hanya ke penerima yang belum dapat. Jika chat ID salah, kegagalannya terlihat di `docker logs mock-api`. Dalam kasus langka pesan bisa dobel; itu lebih aman daripada hilang.
- **Batasan**: selama PC, Docker, atau n8n mati, tidak ada notifikasi yang terkirim dan andon baru tidak bisa ditarik (panel menampilkan gagal). [Pemantauan dari luar](#pemantauan-dari-luar) memberi tahu admin, tetapi tidak menggantikan andon. Siapkan prosedur manual.

## Stack

| Komponen | Teknologi | Keterangan |
| --- | --- | --- |
| Orkestrasi | Docker Compose | 2 service: `n8n` & `mock-api`, timezone `Asia/Jakarta`, konfigurasi dari `.env` |
| Workflow automation | n8n `3.4.2` (`docker.n8n.io/n8nio/n8n:3.4.2`) | Port 5678, data tersimpan di volume `n8n_data` |
| Mock Andon API | Node.js 20 (`node:20-alpine`), modul bawaan | Port 3000, tanpa dependency (`mock-andon-api.js`); data disimpan di volume `andon_data` |
| Notifikasi | Telegram Bot API | Eskalasi L1/L2/L3, tombol interaktif, catatan tindakan, laporan shift & mingguan |
| AI | Google Gemini (`models/gemini-3.1-flash-lite`) via n8n | Analisis laporan shift & pesan suara |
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
- **Panel operator**: http://localhost:3000/operator (tombol besar *TARIK ANDON* → webhook n8n; tombol **⚠ BAHAYA** → pilih jenis bahaya, langsung ke semua level)
- Mock API: http://localhost:3000/health (menunjukkan apakah tombol Telegram & token webhook aktif)

## Konfigurasi `.env`

| Variabel | Fungsi |
| --- | --- |
| `TELEGRAM_BOT_TOKEN` | Token bot (@BotFather). Dipakai mock API untuk tombol 👀/✅ dan catatan tindakan. Kosong = tombol tidak aktif. |
| `TELEGRAM_CHAT_ID` | Chat utama (Leader, Supervisor, Manager, laporan). Cara mendapatkan: kirim pesan ke bot, buka `https://api.telegram.org/bot<TOKEN>/getUpdates`, ambil `chat.id`. |
| `TELEGRAM_CHAT_ID_MACHINE` / `_MATERIAL` / `_METHOD` / `_MAN` | Opsional: notifikasi L1 juga dikirim ke chat PIC sesuai kategori 4M, selain ke `TELEGRAM_CHAT_ID`. |
| `TELEGRAM_CHAT_ID_SUPERVISOR` / `_MANAGER` | Opsional: chat untuk L2 / L3. Kosong = ke `TELEGRAM_CHAT_ID`. |
| `ANDON_WEBHOOK_TOKEN` | Token rahasia webhook Andon (header `X-Andon-Token`). Kosong = webhook terbuka. |
| `ANDON_API_TOKEN` | **Wajib.** Token n8n & skrip ke API Andon (header `X-Api-Token`). |
| `ANDON_PIN` | **Wajib.** PIN untuk merespon/menutup andon & input produksi di dashboard, cukup sekali per perangkat. |
| `HEALTHCHECK_URL` | Opsional: Ping URL Healthchecks.io. Kosong = tanpa pemantauan dari luar. |
| `ESC_L2_MIN` / `ESC_L3_MIN` | Opsional: menit sejak andon ditarik sampai eskalasi ke L2 / L3. Default 1 dan 2× L2. Berlaku untuk andon baru; tidak berlaku untuk andon bahaya. |
| `ACK_REMIND_MIN` / `ACK_REMIND_DANGER_MIN` | Opsional: menit sampai pengingat andon yang belum ditutup. Default 15 dan 3. |
| `N8N_BIND` / `ANDON_BIND` | Opsional: alamat port. Default `127.0.0.1` (n8n) dan `0.0.0.0` (dashboard & panel operator). |

`.env` tidak ikut di-commit. Setelah mengubahnya, jalankan `docker compose up -d` lagi.

## Setup n8n

1. **Telegram**: buat credential *Telegram API* di n8n dengan token bot.
2. **Gemini** (untuk laporan shift): buat API key di <https://aistudio.google.com/apikey> → credential *Google Gemini(PaLM) Api*.
3. **Import workflow**:
   - Pertama kali: menu ⋯ → *Import from File* → semua file `n8n-*.json`, pilih credential di node Telegram/Gemini, lalu publish/aktifkan.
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
- Lewat API (ganti `ANDON-0001` dengan ID di dashboard):
  ```powershell
  $api = @{ 'X-Api-Token' = (Select-String .env -Pattern '^ANDON_API_TOKEN=(.*)').Matches.Groups[1].Value }
  Invoke-RestMethod -Method Post http://localhost:3000/andon/ANDON-0001/ack -Headers $api   -ContentType application/json -Body '{"by":"Leader Andi"}'
  Invoke-RestMethod -Method Post http://localhost:3000/andon/ANDON-0001/close -Headers $api -ContentType application/json -Body '{"handledBy":"Leader Andi","note":"Ganti socket"}'
  ```

## Dashboard

- **Live**: status per line, andon aktif dengan timer & level eskalasi, KPI hari ini (andon, downtime, respon rata-rata, MTTR), andon yang baru selesai.
- **🔊 Suara**: bunyi *beep* saat ada andon baru dan sirene saat andon mencapai L3. Klik tombolnya sekali untuk mengaktifkan (aturan browser).
- **⛶ Mode TV**: layar penuh dengan tampilan lebih besar untuk TV di lantai produksi.
- **Analisis**: grafik live per periode (24 jam / 7 hari / 30 hari) dan line: Pareto downtime per masalah dengan persentase kumulatif & batas *vital few* 80%, downtime per kategori 4M (dengan PIC), per line, dan tren per jam/hari. Arahkan kursor ke batang untuk detail.
- **OEE**: OEE, Availability, Performance, Quality per periode & line, waktu yang hilang, tren, dan formulir hasil produksi (lihat [OEE](#oee)).
- **Riwayat**: filter per tanggal, line, kategori 4M, status, dan teks; ringkasan downtime/respon/MTTR; **⬇ Ekspor CSV** (bisa dibuka di Excel).

## OEE

OEE = Availability × Performance × Quality, dengan target 85%.

| Faktor | Rumus | Sumber data |
| --- | --- | --- |
| Availability | (waktu terencana − downtime) ÷ waktu terencana | Andon pada line & periode yang sama; andon bersamaan dihitung sekali |
| Performance | (total × cycle time ideal) ÷ waktu jalan | Input hasil produksi |
| Quality | (total − reject) ÷ total | Input hasil produksi |

- Waktu terencana = selesai − mulai − istirahat. Gabungan beberapa line/shift dibobot menurut waktu, bukan rata-rata persen.
- Semua andon dianggap menghentikan line selama andon belum ditutup.
- Input lewat tab OEE atau `POST /production` (`line`, `start`, `end`, `total`, `reject`, `breakMin`, `cycleSec`).
- Cycle time bawaan di `CYCLE_SEC` (`mock-andon-api.js`) hanya contoh; sesuaikan dengan standar pabrik.

## Kategori 4M & PIC

Mock API mengklasifikasikan masalah dengan aturan kata kunci saat Andon dibuat, supaya notifikasi L1 langsung tahu tujuannya tanpa menunggu AI:

| Kategori | PIC | Contoh kata kunci |
| --- | --- | --- |
| Machine | Maintenance | robot, alarm, die, sensor, torque, kompresor, oven |
| Material | PPIC / Gudang | material, habis, supplier, stok |
| Method | Engineering / QC | setting, SOP, debu, burry, tidak standar |
| Man | Team Leader | operator, absen, tidak hadir |

Dashboard, laporan shift, dan laporan mingguan memakai kategori yang sama ini. Masalah yang tidak cocok aturan mana pun masuk **Machine**. Aturannya (termasuk deteksi bahaya) diuji di `tests/classify.test.js`; tambahkan contoh nyata dari lantai produksi di sana.

## Workflow 2 — Laporan Downtime per Shift

Rekap andon per shift dikirim ke Telegram: total andon, total downtime, MTTR, downtime per line, top 3 masalah, kategori 4M, andon yang masih open, dan analisis AI.

```
Akhir Shift (07/15/23 WIB) ─┐
                            ├→ Config Laporan → Ambil Data → Ambil OEE → Hitung Downtime → Perlu Analisis? → Analisis AI (Gemini) → Telegram
Webhook Laporan (manual) ───┘
```

- Otomatis tiap 07:00, 15:00, 23:00 WIB (rekap 8 jam terakhir = 1 shift).
- Manual: buka `http://localhost:5678/webhook/downtime-report` — tambah `?hours=24` untuk rekap 24 jam.
- Node *Hitung Downtime* menghitung semua angka; Gemini hanya menafsirkannya. Konteks AI berisi persentase, pembanding periode sebelumnya, andon open, masalah berulang 7 hari, catatan tindakan, dan OEE terakhir.
- Jika Gemini gagal, laporan angka tetap terkirim. Jika tidak ada andon, Gemini tidak dipanggil.
- Andon open dari shift sebelumnya tetap ditampilkan.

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

Seed juga mengisi hasil produksi contoh untuk tab OEE. Seed menghapus data lama, termasuk hasil produksi (tambah `-Keep` untuk mempertahankannya) dan tidak memicu notifikasi eskalasi.

**Perhitungan**: durasi = `closedAt − createdAt` (andon yang belum closed dihitung sampai sekarang); waktu respon = `ackAt − createdAt`; MTTR = rata-rata durasi andon closed.

## Backup & restore

Data andon dan produksi otomatis disalin ke folder `backups\` di PC ini (di luar Docker, jadi aman dari `docker compose down -v`). Perubahan dicek setiap 10 menit, dengan satu file per jam. Sebelum reset atau restore, data lama juga disalin ke `sebelum-*.json`.

```powershell
.\restore-backup.ps1                          # lihat daftar backup
.\restore-backup.ps1 andon-20261208-10.json   # pulihkan (dashboard mati beberapa detik)
```

- Yang disimpan: 48 file terbaru, file terakhir tiap hari untuk 90 hari, dan 20 salinan sebelum reset/restore.
- Folder default masih satu disk dengan PC. Isi `BACKUP_DIR` di `.env` dengan folder di disk lain atau yang tersinkron, lalu `docker compose up -d`.
- Status backup: `backup.ok` di `http://localhost:3000/health`.
- Tidak termasuk: `.env` dan credential n8n. Simpan terpisah di tempat aman.

## Pemantauan dari PC ini

`.\cek-sistem.ps1 -Install` mengecek API, n8n, dan backup tiap 1 menit lewat Task Scheduler. Setelah 3 kali gagal berturut-turut, pesan dikirim ke `TELEGRAM_CHAT_ID`, lalu sekali lagi saat pulih. Hentikan dengan `.\cek-sistem.ps1 -Uninstall`.

Hanya berjalan selama user login. **PC mati atau internet putus tidak terdeteksi**; untuk itu pakai pemantauan dari luar di bawah.

## Pemantauan dari luar

Workflow *Andon Pemantauan Sistem* mengecek API tiap 1 menit, lalu mengirim ping ke [Healthchecks.io](https://healthchecks.io). Admin diberi tahu dalam ±4 menit jika ping berhenti (PC, Docker, n8n, atau internet mati), dan dalam ±2 menit jika API mati atau backup gagal. Yang dikirim hanya status sistem, tanpa data andon.

1. Buat akun dan *check* baru: **Period 1 minute**, **Grace 3 minutes**.
2. Di *Integrations*, hubungkan Telegram atau email admin, lalu kirim notifikasi tes.
3. Salin *Ping URL* (`https://hc-ping.com/...`) ke `HEALTHCHECK_URL` di `.env`.
4. Jalankan `docker compose up -d`, lalu `.\deploy-workflows.ps1`. Status check harus menjadi hijau (*up*).

Saat PC sengaja dimatikan, *pause* check-nya; ping berikutnya mengaktifkannya lagi. Pemantauan ini tidak mendeteksi workflow eskalasi yang dinonaktifkan atau token bot Telegram yang salah.

## Tes otomatis

```powershell
node --test
```

Menjalankan mock API di port & file data sementara (tidak mengganggu container), lalu menguji pembuatan andon, kategori 4M, ack, close, catatan, persistensi data setelah restart, dan reset.

## Keamanan

- Webhook Andon menolak request tanpa header `X-Andon-Token` yang benar (HTTP 401) jika `ANDON_WEBHOOK_TOKEN` diisi. Panel operator mengirim token dari server, jadi token tidak terlihat di browser.
- Chat ID & token dibaca dari `.env` (`$env.*` di n8n, diaktifkan lewat `N8N_BLOCK_ENV_ACCESS_IN_NODE=false`), tidak disimpan di file workflow.
- Versi image n8n dikunci; naikkan versi secara sadar dengan mengubah tag di `docker-compose.yml`.
- API Andon: reset & pembuatan andon langsung perlu `X-Api-Token`; respon, tutup, dan input produksi perlu PIN atau token. Permintaan tulis dari situs lain ditolak.
- **Sengaja tanpa PIN**: menarik andon dari panel operator (`/trigger`), supaya tidak terhalang saat darurat, dan membaca dashboard.
- n8n (termasuk webhook laporan yang tanpa autentikasi) hanya bisa dibuka dari PC ini, kecuali `N8N_BIND` diubah.
- Dashboard memakai HTTP biasa: pakai di jaringan internal tepercaya, jangan dibuka ke internet.

## Catatan

- Di dalam Docker, n8n memanggil API lewat `http://mock-api:3000` (bukan localhost).
- Data mock API disimpan di volume `andon_data` (tetap ada saat restart). Hapus dengan `POST /andon/reset` (perlu `X-Api-Token`) atau `docker compose down -v`. Setelah reset, nomor andon tetap berlanjut; hanya `down -v` yang mengulang nomor dari awal, jadi jangan klik tombol Telegram lama setelahnya.
- Tombol Telegram memakai *long polling*; tidak aktif jika bot memakai webhook (mis. node *Telegram Trigger*).
- Stop: `docker compose down` (tambah `-v` untuk hapus data n8n & andon).
