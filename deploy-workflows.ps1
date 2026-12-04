# Import / update semua workflow n8n-*.json ke container n8n TANPA kehilangan credential.
# - Workflow yang namanya sudah ada di n8n ditimpa (id tetap sama), credential tiap node dipertahankan.
# - Node baru otomatis memakai credential yang sudah ada dengan tipe sama (Telegram, Gemini).
# - Setelah import, workflow di-publish (aktif) dan n8n di-restart.
# Pakai: .\deploy-workflows.ps1            (semua n8n-*.json)
#        .\deploy-workflows.ps1 -NoRestart (jangan restart n8n)
param([switch]$NoRestart)
$ErrorActionPreference = 'Stop'
$tmp = Join-Path ([IO.Path]::GetTempPath()) "andon-deploy"
New-Item -ItemType Directory -Force $tmp | Out-Null

# 1) Ambil workflow & credential yang ada sekarang
docker exec n8n n8n export:workflow --all --output=/tmp/live.json 2>&1 | Out-Null
docker cp n8n:/tmp/live.json "$tmp\live.json" | Out-Null
$live = @(Get-Content "$tmp\live.json" -Raw | ConvertFrom-Json)
Copy-Item "$tmp\live.json" "$tmp\backup-$(Get-Date -Format yyyyMMdd-HHmmss).json"

# credential per tipe (dipakai untuk node yang belum punya credential)
$credByType = @{}
foreach ($w in $live) { foreach ($n in $w.nodes) {
  if ($n.credentials) { foreach ($p in $n.credentials.PSObject.Properties) { if (-not $credByType[$p.Name]) { $credByType[$p.Name] = $p.Value } } }
} }
$credTypeForNode = @{
  'n8n-nodes-base.telegram' = 'telegramApi'
  '@n8n/n8n-nodes-langchain.lmChatGoogleGemini' = 'googlePalmApi'
}

$ids = @()
foreach ($file in Get-ChildItem $PSScriptRoot -Filter 'n8n-*.json') {
  $wf = Get-Content $file.FullName -Raw | ConvertFrom-Json
  $old = $live | Where-Object { $_.name -eq $wf.name } | Select-Object -First 1
  $id = if ($old) { $old.id } else { ('andon' + ($file.BaseName -replace '[^a-zA-Z0-9]', '') + '0000000000000000').Substring(0, 16) }
  $wf | Add-Member -NotePropertyName id -NotePropertyValue $id -Force

  foreach ($n in $wf.nodes) {
    $oldNode = if ($old) { $old.nodes | Where-Object { $_.name -eq $n.name } | Select-Object -First 1 }
    if ($oldNode -and $oldNode.credentials) {
      $n | Add-Member -NotePropertyName credentials -NotePropertyValue $oldNode.credentials -Force
    } elseif ($credTypeForNode[$n.type] -and $credByType[$credTypeForNode[$n.type]]) {
      $t = $credTypeForNode[$n.type]
      $n | Add-Member -NotePropertyName credentials -NotePropertyValue ([pscustomobject]@{ $t = $credByType[$t] }) -Force
    } elseif ($credTypeForNode[$n.type]) {
      Write-Warning "$($wf.name) / $($n.name): belum ada credential $($credTypeForNode[$n.type]) di n8n, pilih manual di editor."
    }
  }

  $out = "$tmp\$($file.Name)"
  $wf | ConvertTo-Json -Depth 100 | Set-Content $out -Encoding utf8
  docker cp $out "n8n:/tmp/$($file.Name)" | Out-Null
  docker exec n8n n8n import:workflow --input="/tmp/$($file.Name)" 2>&1 | Select-String 'Successfully|Error' | ForEach-Object { Write-Host "$($wf.name): $_" }
  $ids += $id
}

# 2) Aktifkan lagi (import menonaktifkan workflow)
foreach ($id in $ids) { docker exec n8n n8n publish:workflow --id=$id 2>&1 | Select-String 'Publishing' | ForEach-Object { Write-Host $_ } }

if (-not $NoRestart) {
  docker compose restart n8n | Out-Null
  Write-Host 'n8n di-restart. Tunggu ~15 detik sampai webhook aktif.'
}
Write-Host "Backup workflow lama: $tmp"
