# Demo n8n — Andon Call & Eskalasi Berjenjang

Operator menarik Andon → n8n menerima via webhook → simpan ke mock API → notifikasi Telegram ke **Team Leader (L1)**.
Kalau setelah 1 menit status masih `open` → eskalasi ke **Supervisor (L2)**; 1 menit lagi → **Manager (L3)**.
Kalau sudah `closed` → kirim notifikasi selesai. (Durasi dibuat pendek untuk demo.)

```
Webhook → Config → Simpan Andon → Telegram L1 → Wait → Cek Status → open? ─ya→ Telegram L2 → Wait → Cek → open? ─ya→ Telegram L3
                                                                          └tidak→ Telegram Selesai ←────────────┘tidak
```

## Stack

| Komponen | Teknologi | Keterangan |
| --- | --- | --- |
| Orkestrasi | Docker Compose | 2 service: `n8n` & `mock-api`, timezone `Asia/Jakarta` |
| Workflow automation | n8n (`docker.n8n.io/n8nio/n8n`) | Port 5678, data tersimpan di volume `n8n_data` |
| Mock Andon API | Node.js 20 (`node:20-alpine`), modul `http` bawaan | Port 3000, tanpa dependency (`mock-andon-api.js`); data disimpan di volume `andon_data` |
| Notifikasi | Telegram Bot API | Eskalasi L1/L2/L3 & laporan downtime |
| AI | Google Gemini (`models/gemini-3.1-flash-lite`) via n8n | Klasifikasi 4M & analisis laporan |
| Web UI | HTML + JavaScript murni (`public/`) | Dashboard Andon live & panel operator, disajikan oleh mock API |
| Tools demo | PowerShell (`seed-demo.ps1`), REST Client VS Code (`test-requests.http`) | Isi data demo & uji endpoint |

## Menjalankan
```powershell
cd andon-demo
docker compose up -d
docker compose ps
```
- n8n: http://localhost:5678 (buat akun owner saat pertama kali)
- **Dashboard Andon**: http://localhost:3000 (status per line, timer, level eskalasi, tombol *Tangani*)
- **Panel operator**: http://localhost:3000/operator (tombol besar *TARIK ANDON* → webhook n8n)
- Mock API: http://localhost:3000/health

## Setup n8n
1. **Import workflow**: menu ⋯ → *Import from File* → `n8n-andon-escalation.json`.
2. **Telegram**: buat bot via @BotFather, salin token → buat credential *Telegram API* di n8n, pilih di keempat node Telegram.
3. **Chat ID**: kirim pesan ke bot, buka `https://api.telegram.org/bot<TOKEN>/getUpdates`, ambil `chat.id` → isi di node **Config** (`telegramChatId`).
4. Klik **Execute workflow** (mode test) atau aktifkan toggle **Active** (mode produksi).
5. **Tombol "✅ Tangani" di Telegram** (opsional): salin `.env.example` menjadi `.env`, isi `TELEGRAM_BOT_TOKEN` dengan token bot yang sama, lalu `docker compose up -d`. Mock API mem-polling Telegram (tidak perlu URL publik), jadi Leader cukup klik tombol di pesan L1/L2/L3 untuk menutup Andon. Cek `http://localhost:3000/health` → `"telegramButtons": true`. Tombol tidak aktif jika bot memakai webhook (mis. node *Telegram Trigger*).

## Skenario demo
Gunakan `test-requests.http` (ekstensi VS Code *REST Client*) atau PowerShell:
```powershell
$body = @{ line="Assembly Line 2"; station="Torque Station 5"; problem="Torque NG"; operator="Budi" } | ConvertTo-Json
Invoke-RestMethod -Method Post -Uri http://localhost:5678/webhook/andon -ContentType application/json -Body $body
```
- **Skenario A (eskalasi penuh)**: diamkan → L1, L2, L3 terkirim dalam ~2 menit.
- Atau buka **panel operator** http://localhost:3000/operator, pilih line/station/masalah, klik **TARIK ANDON**, lalu pantau di **dashboard**.
- **Skenario B (ditangani)**: dalam 1 menit klik **✅ Tangani** di Telegram atau **Tangani** di dashboard, atau lewat API:
  ```powershell
  Invoke-RestMethod -Method Post -Uri http://localhost:3000/andon/ANDON-0001/close -ContentType application/json -Body '{"handledBy":"Leader Andi","note":"Ganti socket"}'
  ```

## Workflow 2 — Laporan Downtime Andon
Rekap andon per shift dikirim ke Telegram: total andon, total downtime, MTTR, downtime per line, top 3 masalah, dan andon yang masih open.

```
Akhir Shift (07/15/23 WIB) ─┐
                            ├→ Config Laporan → Ambil Data Andon → Hitung Downtime → Telegram Laporan
Webhook Laporan (manual) ───┘
```

**Setup**: import `n8n-andon-downtime-report.json`, pilih credential Telegram di node **Telegram Laporan**, isi `telegramChatId` di node **Config Laporan**, lalu publish/aktifkan.

**Menjalankan**
- Otomatis tiap 07:00, 15:00, 23:00 WIB (rekap 8 jam terakhir = 1 shift).
- Manual (untuk demo): buka `http://localhost:5678/webhook/downtime-report` — tambah `?hours=24` untuk rekap 24 jam.

**Kategori 4M**: node *Klasifikasi 4M (Gemini)* hanya mengelompokkan tiap masalah ke Machine/Material/Method/Man; node *Hitung 4M* (Code) yang menjumlahkan menit & persentase, sehingga angkanya selalu tepat.

**Analisis AI (Gemini)**: node *Analisis AI (Gemini)* + *Gemini Chat Model* (`models/gemini-3.1-flash-lite`) menambahkan ≤5 poin analisis (penyumbang downtime terbesar, kategori 4M, risiko andon open, rekomendasi). Buat API key di <https://aistudio.google.com/apikey> → credential *Google Gemini(PaLM) Api* di n8n. Jika Gemini gagal, laporan angka tetap terkirim tanpa bagian AI.

**Data demo realistis**: isi mock API dengan 10 andon selama 1 shift (8 closed, 2 open) tanpa memicu notifikasi eskalasi:

```powershell
Invoke-RestMethod -Method Post http://localhost:3000/andon/reset   # hapus semua data (opsional, seed sudah otomatis reset)
.\seed-demo.ps1 -Report           # isi data + kirim laporan ke Telegram
```

**Perhitungan**: durasi andon closed = `closedAt − createdAt`; andon yang masih open dihitung sampai saat laporan dibuat. MTTR = rata-rata durasi andon yang sudah closed.

## Catatan
- Di dalam Docker, n8n memanggil API lewat `http://mock-api:3000` (bukan localhost).
- Data mock API disimpan di volume `andon_data` (tetap ada saat restart). Hapus dengan `POST /andon/reset` atau `docker compose down -v`.
- Stop: `docker compose down` (tambah `-v` untuk hapus data n8n).
