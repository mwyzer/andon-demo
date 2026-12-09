# Uji Lapangan Sistem Andon

Checklist sebelum pilot, untuk kebutuhan P0-7 di [PRD.md](PRD.md). Jalankan di PC, tablet, TV, dan HP yang akan dipakai saat pilot.

| Tanggal | Line | Penguji | Versi (`git rev-parse --short HEAD`) |
| --- | --- | --- | --- |
| | | | |

## Persiapan

- [ ] Beri tahu semua penerima Telegram dan area produksi bahwa ini **uji coba**, terutama sebelum uji BAHAYA.
- [ ] Siapkan cara memanggil bantuan secara manual selama pengujian.
- [ ] `node --test` lulus.
- [ ] `docker compose ps` menunjukkan `n8n` dan `mock-api` berjalan.
- [ ] Kelima workflow n8n aktif, termasuk *Andon Pemulihan Eskalasi*.
- [ ] Di `http://localhost:3000/health`: `telegramButtons`, `webhookToken`, dan `backup.ok` bernilai `true`; `voice` juga `true` jika pesan suara dipakai.
- [ ] Tablet bisa membuka `http://<IP-PC>:3000/operator`; TV membuka dashboard dengan suara aktif.

Tulis "UJI COBA" di kolom **Masalah lain** untuk setiap andon biasa. Tutup semua andon setelah tiap uji. Waktu di bawah memakai jeda demo 1 menit; sesuaikan jika jeda diubah.

## A. Fungsi utama

| No | Langkah | Hasil yang diharapkan | Lulus? |
| --- | --- | --- | --- |
| A1 | Tarik andon, jangan direspon | L1 ≤ 10 detik, L2 sekitar 1 menit, L3 sekitar 2 menit; dashboard berbunyi dan berubah warna | |
| A2 | Tarik andon, klik **👀 Saya ke lokasi** sebelum 1 menit | Status DITANGANI dengan nama yang benar; L2 dan L3 tidak terkirim | |
| A3 | Klik **✅ Tangani**, lalu balas pertanyaan bot | Andon tertutup; catatan muncul di Riwayat | |
| A4 | Tarik andon, respon dan tutup dari dashboard | PIN diminta sekali di perangkat baru; eskalasi berhenti | |
| A5 | Tekan **⚠ BAHAYA**, pilih lokasi dan **Bahaya lain** | L1, L2, dan L3 terkirim berturut-turut tanpa jeda 1 menit; sirene terdengar di area kerja | |
| A6 | Tarik andon dengan masalah "UJI COBA sensor rusak", lalu "UJI COBA material habis" | Kategori Machine, lalu Material; chat PIC yang sesuai menerima L1 jika diisi | |
| A7 | Tarik andon biasa dan andon BAHAYA, klik **👀 Saya ke lokasi** di keduanya, jangan ditutup | Satu pengingat ⏰ per andon: bahaya sekitar 3 menit, biasa sekitar 15 menit; Supervisor menerima keduanya, Manager hanya yang bahaya (jika chat dipisah) | |

## B. Gangguan

| No | Langkah | Hasil yang diharapkan | Lulus? |
| --- | --- | --- | --- |
| B1 | Tarik andon, setelah L1 terkirim jalankan `docker compose restart n8n` | L2 dan L3 tetap terkirim, boleh terlambat; tidak ada level yang hilang | |
| B2 | `docker compose stop n8n`, lalu tarik andon dari tablet | Panel menampilkan **gagal**. Nyalakan lagi: `docker compose start n8n` | |
| B3 | `docker compose stop mock-api`, lalu tarik andon dari panel yang sudah terbuka | Panel menampilkan **gagal**. Nyalakan lagi: `docker compose start mock-api` | |
| B4 | Putuskan internet PC (jaringan lokal tetap hidup), tarik andon, tunggu 3 menit, sambungkan lagi | Andon tetap muncul dan berbunyi di dashboard; notifikasi Telegram menyusul setelah tersambung | |
| B5 | Restart PC | Sistem kembali berjalan; catat apakah perlu login Windows atau membuka Docker secara manual | |
| B6 | `docker compose stop n8n` selama 5 menit, nyalakan lagi; ulangi dengan `mock-api` | Admin mendapat peringatan Healthchecks.io ≤ 5 menit, lalu kabar pulih setelah dinyalakan | |

## C. Data & laporan

Lakukan C3 paling akhir. Restore mengganti **semua** data andon dan produksi saat ini.

| No | Langkah | Hasil yang diharapkan | Lulus? |
| --- | --- | --- | --- |
| C1 | Buka `http://localhost:5678/webhook/downtime-report` di PC | Laporan shift masuk Telegram; jumlah andon cocok dengan catatan uji | |
| C2 | Buka `http://localhost:5678/webhook/weekly-report` di PC | Grafik Pareto masuk Telegram | |
| C3 | `.\restore-backup.ps1` untuk melihat daftar, lalu pulihkan file terbaru | Data sesuai isi backup; salinan `sebelum-*.json` dibuat; tidak ada notifikasi eskalasi lama | |

## Temuan

| No uji | Yang terjadi | Penanggung jawab | Selesai? |
| --- | --- | --- | --- |
| | | | |

## Keputusan

**Siap pilot** hanya jika semua uji lulus dan P0 lain di PRD selesai. Kegagalan di A1, A2, A5, atau bagian B harus diperbaiki dan diuji ulang, tanpa pengecualian.

- [ ] Siap pilot
- [ ] Belum siap, uji ulang tanggal: ____________

| Peran | Nama | Tanda tangan |
| --- | --- | --- |
| Produksi | | |
| Admin sistem | | |
