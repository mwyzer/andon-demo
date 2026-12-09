# PRD: Sistem Andon & Eskalasi Berjenjang

| | |
| --- | --- |
| Status | Draf, menunggu keputusan di [bagian 9](#9-keputusan-yang-dibutuhkan) |
| Tanggal | 8 Desember 2026 |
| Kondisi saat ini | Demo berfungsi, belum dipakai di lantai produksi |
| Panduan teknis | [README.md](../README.md) |

## 1. Ringkasan

Operator menarik andon dari tablet. Team Leader dan PIC langsung mendapat notifikasi Telegram. Jika tidak ada yang merespon, notifikasi naik ke Supervisor, lalu Manager. Semua kejadian tercatat untuk dashboard, laporan shift, Pareto, dan OEE.

Fitur inti demo sudah ada. Target berikutnya adalah **pilot di satu line**. Fokusnya keandalan dan kebenaran data, bukan menambah fitur.

## 2. Masalah

Asumsi awal, perlu dikonfirmasi dengan tim produksi sebelum pilot:

- Panggilan bantuan bergantung pada teriakan, radio, atau mencari orang.
- Tidak ada eskalasi pasti saat Leader tidak merespon.
- Downtime dan penyebabnya dicatat belakangan, sehingga sulit menentukan prioritas perbaikan.

## 3. Pengguna

| Pengguna | Kebutuhan | Dipakai lewat |
| --- | --- | --- |
| Operator | Memanggil bantuan dengan cepat, termasuk saat bahaya | Panel operator |
| Team Leader & PIC 4M | Tahu lokasi dan masalah, merespon, mencatat tindakan | Telegram, dashboard |
| Supervisor & Manager | Hanya dihubungi saat perlu, melihat tren | Telegram, dashboard, laporan |
| Admin sistem | Memasang, memantau, memulihkan data | `.env`, n8n, skrip PowerShell |

PIC 4M: Machine → Maintenance, Material → PPIC/Gudang, Method → Engineering/QC, Man → Team Leader.

## 4. Tujuan & ukuran keberhasilan

Target pilot di bawah adalah usulan. Ukur baseline sebelum pilot dimulai.

| Ukuran | Target usulan | Sumber |
| --- | --- | --- |
| Andon ditarik → notifikasi L1 terkirim | ≤ 10 detik untuk 95% andon | `createdAt` → `notified[1]` |
| Waktu respon rata-rata | Turun 30% dari baseline | `createdAt` → `ackAt` |
| Andon yang naik sampai L3 | < 5% (tanpa andon bahaya) | `notified[3]` |
| Andon closed dengan catatan tindakan yang nyata | ≥ 90% | `note`, di luar teks bawaan "Ditangani via Telegram" |
| Andon yang hilang tanpa notifikasi | 0 | Dibandingkan dengan catatan manual |

**Di luar cakupan pilot:** multi-pabrik, aplikasi mobile native, integrasi ERP/MES, menghentikan mesin otomatis, dan menggantikan alarm kebakaran atau prosedur darurat resmi.

## 5. Yang sudah ada

| Area | Kemampuan |
| --- | --- |
| Tarik andon | Pilih line, station, dan masalah; kategori 4M dan PIC terisi otomatis dari kata kunci |
| Bahaya | Tombol BAHAYA atau kata kunci; L1, L2, dan L3 dikirim berturut-turut tanpa jeda 1 menit |
| Eskalasi | L1 langsung, L2 setelah 1 menit, L3 setelah 2 menit (bisa diatur); berhenti saat direspon |
| Respon | Tombol "Saya ke lokasi" dan "Tangani", catatan tindakan lewat balasan Telegram |
| Suara | Pesan suara Telegram, beep, sirene, dan pengumuman di dashboard |
| Dashboard | Live, Analisis, OEE, Riwayat, ekspor CSV, Mode TV |
| Laporan | Per shift (07/15/23 WIB) dengan analisis Gemini; Pareto tiap Senin 07:00 |
| Ketahanan | Eskalasi dilanjutkan setelah n8n restart, pesan darurat saat API mati, backup per jam dan restore |
| Keamanan | Token webhook, token API, PIN perangkat, penolakan permintaan lintas situs |

**Alur status:** `open` → `ack` → `closed`. Andon boleh langsung ditutup dari `open`.

**Aturan yang tidak boleh rusak:**

1. Menarik andon tidak boleh terhalang login atau PIN.
2. Jika status tidak bisa dicek, eskalasi tetap jalan.
3. Kegagalan Gemini tidak boleh menahan notifikasi teks atau angka laporan.
4. Operator harus diberi tahu jika andon gagal dikirim.

## 6. Kebutuhan berikutnya

### P0: wajib sebelum pilot

| ID | Kebutuhan | Kriteria selesai |
| --- | --- | --- |
| P0-1 | ✅ **ID andon tidak dipakai ulang setelah reset.** Sebelumnya nomor kembali ke `ANDON-0001`, sehingga tombol Telegram lama bisa menutup andon baru dan cache suara bisa mengumumkan lokasi lama. | Setelah reset, tombol dan suara lama tidak pernah mengenai andon baru; ada tes |
| P0-2 | ✅ **Penutupan kedua tidak menimpa yang pertama.** Sebelumnya, lewat API/dashboard, menutup andon `closed` mengganti waktu, nama, dan catatan. | Data penutupan pertama tetap; ada tes |
| P0-3 | ✅ **Pengingat untuk andon `ack` yang tidak selesai.** Sebelumnya eskalasi berhenti total setelah "Saya ke lokasi", walau tidak ada yang datang. | Lewat batas waktu (15 menit; bahaya: 3 menit), penanggung jawab dan Supervisor diingatkan; tetap jalan setelah restart |
| P0-4 | ✅ **Jeda eskalasi bisa diatur di satu tempat.** Sebelumnya angka 1 menit tersebar di n8n, API, dashboard, dan teks suara. | Jeda L2/L3 diatur lewat `.env` dan semua bagian mengikutinya |
| P0-5 | **Pemantauan dari luar PC.** Pemantauan dari PC sudah aktif (`cek-sistem.ps1`, teruji); PC mati atau internet putus belum terdeteksi sampai `HEALTHCHECK_URL` diisi dan uji B6 lulus. | Admin mendapat peringatan ≤ 5 menit setelah PC, n8n, atau API mati; `backup.ok = false` juga memicu peringatan |
| P0-6 | **Prosedur manual saat sistem mati.** Draf: [PROSEDUR-MANUAL.md](PROSEDUR-MANUAL.md); kontak masih kosong. | Satu halaman di tiap station, sudah dilatih |
| P0-7 | **Uji lapangan** ([checklist](UJI-LAPANGAN.md)). Uji sistem dari PC lulus ([hasil](HASIL-UJI-2026-12-09.md)); tinggal perangkat pilot, B4–B6. | Skenario A, B, C, BAHAYA, restart n8n, internet putus, dan restore lulus di perangkat pilot |

### P1: selama pilot

| ID | Kebutuhan | Kriteria selesai |
| --- | --- | --- |
| P1-1 | Pertanyaan catatan tindakan tahan restart (sekarang hanya di memori) | Balasan setelah API restart tetap tersimpan |
| P1-2 | Line, station, masalah, dan cycle time dalam satu konfigurasi | Menambah line tidak perlu mengubah kode |
| P1-3 | Koreksi kategori 4M oleh Leader | Kategori bisa diubah dan laporan mengikutinya |
| P1-4 | Identitas per orang di dashboard (sekarang satu PIN bersama) | Riwayat mencatat siapa yang merespon dan menutup |
| P1-5 | Tes otomatis di setiap pull request | `node --test` wajib lulus sebelum merge |

### P2: setelah pilot terbukti

- Penyimpanan database jika jumlah data atau line membuat file JSON lambat.
- HTTPS dan hak akses per peran jika diakses di luar jaringan tepercaya.
- Tombol fisik atau lampu tower; jumlah produksi otomatis dari PLC.
- Grafik Pareto lokal jika data tidak boleh dikirim ke QuickChart.

## 7. Batasan & risiko

| Risiko | Dampak | Penanganan |
| --- | --- | --- |
| Semua berjalan di satu PC | PC mati = andon tidak bisa ditarik | P0-5, P0-6, UPS |
| Telegram perlu internet | Notifikasi HP tidak sampai | Dashboard lokal dengan suara aktif, prosedur manual |
| Backup default satu disk dengan PC | Disk rusak = data dan backup hilang | Isi `BACKUP_DIR` dengan disk lain atau folder tersinkron |
| Kata kunci salah mendeteksi | PIC keliru atau bahaya terlewat | Tombol BAHAYA, P1-3, tambah contoh nyata di tes |
| Alarm terlalu sering | Notifikasi diabaikan | Tinjau jeda dan jumlah L3 tiap minggu |
| Data dikirim ke Telegram, Gemini, QuickChart | Nama dan detail masalah keluar pabrik | Persetujuan IT (bagian 9) |

## 8. Tahapan

| Tahap | Isi | Syarat lanjut |
| --- | --- | --- |
| 1. Siap pilot | P0-1 sampai P0-7, ukur baseline | Semua P0 selesai |
| 2. Pilot | Satu line, 4 minggu, P1 sesuai temuan | Target bagian 4 tercapai, tidak ada andon hilang |
| 3. Perluasan | Line lain, pilih P2 | Disetujui Manager Produksi |

## 9. Keputusan yang dibutuhkan

| Pertanyaan | Pemutus | Usulan |
| --- | --- | --- |
| Line mana untuk pilot? | Manager Produksi | Line dengan andon terbanyak |
| Berapa jeda L2 dan L3 yang realistis? | Produksi | L2 5 menit, L3 10 menit; bahaya tetap langsung |
| Siapa penerima L1/L2/L3 tiap shift? | Supervisor | Satu grup Telegram per level |
| Bolehkah data dikirim ke Telegram, Gemini, dan QuickChart? | IT / manajemen | Putuskan sebelum memakai data nyata |
| Siapa yang merawat sistem dan menerima peringatan? | Manajemen | Satu admin dan satu cadangan |
