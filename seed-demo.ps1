# Isi mock API dengan data andon 1 shift (8 jam terakhir) yang realistis untuk demo laporan.
# Data dikirim langsung ke mock API, jadi TIDAK memicu notifikasi eskalasi Telegram.
# Pakai: .\seed-demo.ps1            (data lama dihapus dulu; tambah -Keep untuk mempertahankannya)
#        .\seed-demo.ps1 -Report    (sekalian kirim laporan downtime ke Telegram)
param([switch]$Report, [switch]$Keep)

$api = 'http://localhost:3000'
$now = Get-Date

if (-not $Keep) { Invoke-RestMethod -Method Post -Uri "$api/andon/reset" | Out-Null; Write-Host 'Data lama dihapus.' }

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
  @{ line='Assembly Line 2'; station='Torque Station 5';  problem='Nutrunner torque NG';             operator='Budi';  menitLalu=40;  durasi=$null },
  @{ line='Paint Line 1';    station='Booth 1';           problem='Cacat cat / bintik debu';          operator='Rina';  menitLalu=12;  durasi=$null }
)

foreach ($d in $data) {
  $created = $now.AddMinutes(-$d.menitLalu).ToUniversalTime().ToString('o')
  $body = @{ line=$d.line; station=$d.station; problem=$d.problem; operator=$d.operator; createdAt=$created } | ConvertTo-Json
  $a = Invoke-RestMethod -Method Post -Uri "$api/andon" -ContentType 'application/json' -Body $body
  if ($null -ne $d.durasi) {
    $closed = $now.AddMinutes(-$d.menitLalu + $d.durasi).ToUniversalTime().ToString('o')
    $cb = @{ handledBy=$d.by; note=$d.note; closedAt=$closed } | ConvertTo-Json
    Invoke-RestMethod -Method Post -Uri "$api/andon/$($a.id)/close" -ContentType 'application/json' -Body $cb | Out-Null
    Write-Host "$($a.id)  $($d.line) - $($d.problem)  [closed, $($d.durasi) mnt]"
  } else {
    Write-Host "$($a.id)  $($d.line) - $($d.problem)  [OPEN]"
  }
}

if ($Report) {
  Write-Host "`nMengirim laporan downtime ke Telegram..."
  Invoke-RestMethod 'http://localhost:5678/webhook/downtime-report?hours=8' | Out-Null
  Write-Host 'Terkirim. Cek Telegram.'
}
