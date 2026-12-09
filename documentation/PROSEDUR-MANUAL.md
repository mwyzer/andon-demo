# Prosedur Manual saat Sistem Andon Mati

Untuk kebutuhan P0-6 di [PRD.md](PRD.md). Halaman 1 dicetak dan ditempel di setiap station. Halaman 2 untuk Team Leader dan admin.

Isi semua bagian `____` sebelum pilot, lalu latih bersama operator dan Leader setiap shift.

---

## Halaman 1: untuk operator (tempel di station)

### ⚠ BAHAYA: kebakaran, orang cedera, tersengat listrik, gas atau bahan kimia

**Jangan menunggu sistem.** Ikuti prosedur darurat pabrik:

1. Selamatkan diri dan orang di sekitar. Tekan tombol darurat mesin jika aman.
2. Kebakaran: bunyikan alarm kebakaran di ____________________.
3. Hubungi tim tanggap darurat: ____________________ (ext. / HP).
4. Setelah aman, tekan **⚠ BAHAYA** di panel andon jika sistem hidup.

Sistem andon membantu memberi tahu, tetapi **tidak menggantikan alarm kebakaran atau prosedur darurat pabrik**.

### Panel andon gagal

Tanda sistem mati:
- Panel operator menampilkan **✖ Gagal** atau tidak bisa dibuka.
- Tidak ada Leader yang datang dalam ____ menit setelah andon ditarik.

Langkah:

1. Panggil Team Leader lewat **____________________** (radio channel / ext. / HP).
2. Tidak ada jawaban dalam ____ menit: panggil Supervisor di ____________________.
3. Masih tidak ada jawaban dalam ____ menit: panggil Manager Produksi di ____________________.
4. Isi **Formulir Andon Manual** di station: jam tarik, masalah, nama Anda.

| Peran | Shift 1 (07–15) | Shift 2 (15–23) | Shift 3 (23–07) |
| --- | --- | --- | --- |
| Team Leader | | | |
| Maintenance (mesin) | | | |
| PPIC / Gudang (material) | | | |
| Supervisor | | | |
| Manager Produksi | | | |

---

## Halaman 2: untuk Team Leader & admin

### Saat sistem mati

1. Umumkan ke semua line bahwa andon memakai prosedur manual, lewat ____________________.
2. Hubungi admin sistem: ____________________ (cadangan: ____________________).
3. Pastikan setiap station punya Formulir Andon Manual dan pulpen.

### Admin: memulihkan sistem

| Gejala | Langkah |
| --- | --- |
| PC mati | Nyalakan PC, login Windows, tunggu Docker Desktop *Engine running* |
| Panel gagal, PC hidup | `docker compose ps`; jika ada container mati: `docker compose up -d` |
| Perintah `docker` tidak merespon | Tutup paksa Docker Desktop di Task Manager, jalankan `wsl --shutdown`, lalu buka Docker Desktop lagi |
| Telegram tidak masuk, dashboard normal | Cek internet; andon tetap tampil di dashboard |

Setelah pulih:

1. Tarik satu andon "UJI COBA" dan pastikan Telegram masuk, lalu tutup.
2. Umumkan bahwa andon kembali memakai panel.
3. Catat kejadiannya di bawah.

### Setelah pulih: data manual

Kumpulkan Formulir Andon Manual di akhir shift dan serahkan ke ____________________. Andon manual belum tercatat di sistem, jadi tidak muncul di dashboard, laporan, Pareto, dan OEE. Tulis jumlahnya di catatan kejadian, supaya laporan shift dibaca dengan konteks itu.

### Catatan kejadian

| Tanggal | Mati (jam) | Pulih (jam) | Penyebab | Andon manual | Ditangani oleh |
| --- | --- | --- | --- | --- | --- |
| | | | | | |

---

## Formulir Andon Manual

Line: __________ Station: __________ Tanggal: __________ Shift: ____

| Jam tarik | Masalah | Operator | Jam Leader datang | Jam selesai | Tindakan | Ditangani oleh |
| --- | --- | --- | --- | --- | --- | --- |
| | | | | | | |
| | | | | | | |
| | | | | | | |
| | | | | | | |
| | | | | | | |
