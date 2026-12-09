# Pemantauan dari PC ini: cek API Andon, n8n, dan backup; kirim Telegram saat bermasalah dan saat pulih.
# Tidak bisa memberi tahu jika PC ini mati, logout, atau internet putus (lihat README: Pemantauan dari luar).
# Pakai: .\cek-sistem.ps1            (cek sekali)
#        .\cek-sistem.ps1 -Install   (jalankan otomatis tiap 1 menit selama user login)
#        .\cek-sistem.ps1 -Uninstall
#        -DryRun: tampilkan pesan tanpa mengirim ke Telegram
param([switch]$Install, [switch]$Uninstall, [switch]$DryRun,
  [string]$Api = 'http://127.0.0.1:3000', [string]$N8n = 'http://127.0.0.1:5678',
  [string]$StateFile = (Join-Path $env:LOCALAPPDATA 'andon-cek-sistem.json'))
$ErrorActionPreference = 'Stop'
$task = 'Andon Cek Sistem'

if ($Uninstall) { Unregister-ScheduledTask -TaskName $task -Confirm:$false; Write-Host "Tugas '$task' dihapus."; return }
if ($Install) {
  # conhost --headless: tanpa jendela yang berkedip tiap menit
  $action = New-ScheduledTaskAction -Execute 'conhost.exe' -Argument "--headless powershell.exe -NoProfile -ExecutionPolicy Bypass -File `"$PSCommandPath`""
  $trigger = New-ScheduledTaskTrigger -Once -At (Get-Date) -RepetitionInterval (New-TimeSpan -Minutes 1)
  $set = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Minutes 2)
  Register-ScheduledTask -TaskName $task -Action $action -Trigger $trigger -Settings $set -Force | Out-Null
  Write-Host "Tugas '$task' aktif tiap 1 menit."
  return
}

$masalah = @()
try {
  $h = Invoke-RestMethod "$Api/health" -TimeoutSec 5
  if ($h.ok -ne $true) { $masalah += 'API Andon bermasalah' }
  elseif ($h.backup.ok -eq $false) { $masalah += 'backup gagal, cek folder backup' }
} catch { $masalah += 'API Andon tidak merespon' }
try { Invoke-RestMethod "$N8n/healthz" -TimeoutSec 5 | Out-Null } catch { $masalah += 'n8n tidak merespon (andon tidak bisa ditarik)' }

$s = @{ gagal = 0; diberitahu = $false }
try { $old = Get-Content $StateFile -Raw | ConvertFrom-Json; $s.gagal = [int]$old.gagal; $s.diberitahu = [bool]$old.diberitahu } catch {}
if ($masalah) { $s.gagal++ } else { $s.gagal = 0 }

# 3x gagal berturut-turut dulu, supaya restart biasa tidak memicu peringatan
$pesan = $null
if ($s.gagal -ge 3 -and -not $s.diberitahu) { $pesan = 'SISTEM ANDON BERMASALAH: ' + ($masalah -join '; ') + '. Pakai prosedur manual sampai pulih.' }
elseif (-not $masalah -and $s.diberitahu) { $pesan = 'Sistem andon sudah pulih.' }
if ($pesan) {
  try {
    if ($DryRun) { Write-Host "[DryRun] $pesan" }
    else {
      $cfg = @{}
      foreach ($l in Get-Content (Join-Path $PSScriptRoot '.env')) { if ($l -match '^(TELEGRAM_BOT_TOKEN|TELEGRAM_CHAT_ID)=(.*)$') { $cfg[$Matches[1]] = $Matches[2].Trim() } }
      [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
      Invoke-RestMethod -Method Post "https://api.telegram.org/bot$($cfg.TELEGRAM_BOT_TOKEN)/sendMessage" -Body @{ chat_id = $cfg.TELEGRAM_CHAT_ID; text = $pesan } -TimeoutSec 15 | Out-Null
    }
    $s.diberitahu = [bool]$masalah
  } catch { Write-Host 'Telegram gagal, dicoba lagi pada pengecekan berikutnya.' }
}
$s | ConvertTo-Json | Set-Content $StateFile
if ($masalah) { Write-Host "MASALAH ($($s.gagal)x): $($masalah -join '; ')" } else { Write-Host 'OK' }
