# Isi mock API dengan data andon 1 shift (8 jam terakhir) yang realistis untuk demo laporan.
# Data dikirim langsung ke mock API, jadi TIDAK memicu notifikasi eskalasi Telegram.
# Pakai: .\seed-demo.ps1            (data lama dihapus dulu; tambah -Keep untuk mempertahankannya)
#        .\seed-demo.ps1 -Report    (sekalian kirim laporan downtime ke Telegram)
#        .\seed-demo.ps1 -Week      (tambah data 6 hari sebelumnya untuk laporan mingguan / Pareto)
#        .\seed-demo.ps1 -Week -Report  (kirim laporan shift + laporan mingguan Pareto)
param([switch]$Report, [switch]$Keep, [switch]$Week)

$api = 'http://localhost:3000'
$now = Get-Date
$m = Select-String "$PSScriptRoot\.env" -Pattern '^ANDON_API_TOKEN=(.*)' -ErrorAction SilentlyContinue
$auth = @{ 'X-Api-Token' = if ($m) { $m.Matches.Groups[1].Value.Trim() } else { '' } }

if (-not $Keep) { Invoke-RestMethod -Method Post -Headers $auth -Uri "$api/andon/reset" | Out-Null; Write-Host 'Data lama dihapus.' }

# menitLalu = kapan andon ditarik; durasi = lama penanganan (menit); $null = masih open
$data = @(
  @{ line='Welding Line 1';  station='Spot Weld Robot 3'; problem='Robot alarm - electrode tip aus'; operator='Siti';  menitLalu=430; durasi=18; by='Leader Andi';  note='Ganti electrode tip' },
  @{ line='Assembly Line 2'; station='Torque Station 5';  problem='Nutrunner torque NG';             operator='Budi';  menitLalu=395; durasi=9;  by='Leader Rudi';  note='Ganti socket nutrunner' },
  @{ line='Press Line 3';    station='Stamping 400T';     problem='Die macet / misfeed';              operator='Andi';  menitLalu=340; durasi=27; by='Leader Dedi';  note='Die dibersihkan, feeder disetel ulang' },
  @{ line='Welding Line 1';  station='Spot Weld Robot 1'; problem='Robot alarm - electrode tip aus'; operator='Siti';  menitLalu=290; durasi=15; by='Leader Andi';  note='Ganti electrode tip, cek jadwal dressing' },
  @{ line='Paint Line 1';    station='Booth 2';           problem='Tekanan udara drop';               operator='Rina';  menitLalu=250; durasi=6;  by='Leader Wati';  note='Reset kompresor' },
  @{ line='Assembly Line 2'; station='Part Supply';       problem='Material habis di line';           operator='Joko';  menitLalu=205; durasi=12; by='Leader Rudi';  note='Forklift kirim part dari gudang' },
  @{ line='Welding Line 1';  station='Spot Weld Robot 3'; problem='Robot alarm - electrode tip aus'; operator='Siti';  menitLalu=150; durasi=21; by='Leader Andi';  note='Tip aus lagi, eskalasi ke maintenance' },
  @{ line='Press Line 3';    station='Stamping 400T';     problem='Die macet / misfeed';              operator='Andi';  menitLalu=95;  durasi=11; by='Leader Dedi';  note='Sensor feeder dibersihkan' },
  @{ line='Assembly Line 2'; station='Torque Station 5';  problem='Nutrunner torque NG';             operator='Budi';  menitLalu=40;  durasi=$null; ack=3; ackBy='Leader Rudi' },
  @{ line='Paint Line 1';    station='Booth 1';           problem='Cacat cat / bintik debu';          operator='Rina';  menitLalu=12;  durasi=$null }
)

if ($Week) {
  # 6 hari sebelumnya: 5-8 andon/hari dari pola masalah yang sama (acak tapi selalu sama hasilnya)
  $rnd = [Random]::new(42)
  $pola = $data | Where-Object { $null -ne $_.durasi }
  $minggu = foreach ($hari in 6..1) {
    foreach ($i in 1..$rnd.Next(5, 9)) {
      $p = $pola[$rnd.Next($pola.Count)]
      $dur = [Math]::Max(4, $p.durasi + $rnd.Next(-5, 9))
      @{ line=$p.line; station=$p.station; problem=$p.problem; operator=$p.operator; by=$p.by; note=$p.note
         menitLalu = $hari * 1440 + $rnd.Next(0, 1300); durasi=$dur; ack=[Math]::Min($dur - 1, $rnd.Next(1, 6)) }
    }
  }
  $data = @($minggu | Sort-Object { -$_.menitLalu }) + $data
}

foreach ($d in $data) {
  $created = $now.AddMinutes(-$d.menitLalu).ToUniversalTime().ToString('o')
  $body = @{ line=$d.line; station=$d.station; problem=$d.problem; operator=$d.operator; createdAt=$created } | ConvertTo-Json
  $a = Invoke-RestMethod -Method Post -Headers $auth -Uri "$api/andon" -ContentType 'application/json' -Body $body
  # waktu respon (Leader tiba di lokasi): default 2 menit, maksimal sebelum ditutup
  $ack = if ($d.ack) { $d.ack } elseif ($d.durasi) { [Math]::Min(2, $d.durasi - 1) } else { $null }
  if ($null -ne $d.durasi) {
    $closed = $now.AddMinutes(-$d.menitLalu + $d.durasi).ToUniversalTime().ToString('o')
    $ackAt = $now.AddMinutes(-$d.menitLalu + $ack).ToUniversalTime().ToString('o')
    $cb = @{ handledBy=$d.by; note=$d.note; closedAt=$closed; ackAt=$ackAt } | ConvertTo-Json
    Invoke-RestMethod -Method Post -Headers $auth -Uri "$api/andon/$($a.id)/close" -ContentType 'application/json' -Body $cb | Out-Null
    if (-not $Week -or $d.menitLalu -lt 1440) { Write-Host "$($a.id)  $($d.line) - $($d.problem)  [closed, $($d.durasi) mnt]" }
  } elseif ($null -ne $ack) {
    $ackAt = $now.AddMinutes(-$d.menitLalu + $ack).ToUniversalTime().ToString('o')
    Invoke-RestMethod -Method Post -Headers $auth -Uri "$api/andon/$($a.id)/ack" -ContentType 'application/json' -Body (@{ by=$d.ackBy; ackAt=$ackAt } | ConvertTo-Json) | Out-Null
    Write-Host "$($a.id)  $($d.line) - $($d.problem)  [DITANGANI $($d.ackBy)]"
  } else {
    Write-Host "$($a.id)  $($d.line) - $($d.problem)  [OPEN]"
  }
}
# Hasil produksi untuk tab OEE: 1 shift terakhir; dengan -Week juga 3 shift/hari untuk 6 hari sebelumnya
$rndProd = [Random]::new(7)
$cycle = [ordered]@{ 'Assembly Line 2'=60; 'Welding Line 1'=45; 'Press Line 3'=12; 'Paint Line 1'=90 }
$shiftSelesai = @(0)   # menit lalu
if ($Week) { $shiftSelesai += foreach ($hari in 1..6) { foreach ($s in 0..2) { $hari * 1440 + $s * 480 } } }
$jumlahProd = 0
foreach ($selesai in $shiftSelesai) {
  foreach ($line in $cycle.Keys) {
    # 450 menit terencana (8 jam - istirahat 30 menit), output 72-86% dari kapasitas ideal, reject 1-4%
    $total = [int][Math]::Floor(450 * 60 / $cycle[$line] * $rndProd.Next(72, 87) / 100)
    $prod = @{ line=$line; total=$total; reject=[int][Math]::Round($total * $rndProd.Next(1, 5) / 100); breakMin=30; cycleSec=$cycle[$line]
      start=$now.AddMinutes(-$selesai - 480).ToUniversalTime().ToString('o'); end=$now.AddMinutes(-$selesai).ToUniversalTime().ToString('o') } | ConvertTo-Json
    try { Invoke-RestMethod -Method Post -Headers $auth -Uri "$api/production" -ContentType 'application/json' -Body $prod | Out-Null; $jumlahProd++ }
    catch { Write-Warning "Produksi $line dilewati: $($_.ErrorDetails.Message)" }  # mis. -Keep: periode sudah terisi
  }
}
Write-Host "$jumlahProd catatan produksi (OEE) dibuat."
if ($Week) { Write-Host "Total $($data.Count) andon (7 hari)." }
if ($Report) {
  Write-Host "`nMengirim laporan downtime ke Telegram..."
  Invoke-RestMethod 'http://localhost:5678/webhook/downtime-report?hours=8' | Out-Null
  if ($Week) { Invoke-RestMethod 'http://localhost:5678/webhook/weekly-report?days=7' | Out-Null; Write-Host 'Laporan mingguan (Pareto) terkirim.' }
  Write-Host 'Terkirim. Cek Telegram.'
}
