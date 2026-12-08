# Pulihkan data andon & produksi dari backup. Data sekarang disalin dulu ke sebelum-*.json.
# Pakai: .\restore-backup.ps1                          (lihat daftar backup)
#        .\restore-backup.ps1 andon-20261208-10.json   (pulihkan)
param([string]$File)
$ErrorActionPreference = 'Stop'
Push-Location $PSScriptRoot
try {
  if (-not $File) {
    docker compose exec -T mock-api ls -l /app/backups
    return
  }
  docker compose stop mock-api
  if ($LASTEXITCODE) { throw 'mock-api gagal dihentikan' }
  try {
    docker compose run --rm --no-deps -T mock-api node mock-andon-api.js --restore (Split-Path $File -Leaf)
    $code = $LASTEXITCODE
  } finally {
    docker compose start mock-api
  }
  if ($code) { throw 'Restore gagal, lihat pesan di atas.' }
} finally { Pop-Location }
