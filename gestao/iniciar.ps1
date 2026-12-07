# Inicia o painel em segundo plano (idempotente), independente da sessão do Claude Code.
# Uso: powershell -File gestao/iniciar.ps1   ->   http://localhost:4317
$root = Split-Path -Parent $PSScriptRoot
$porta = 4317
if (Get-NetTCPConnection -LocalPort $porta -State Listen -ErrorAction SilentlyContinue) {
  Write-Host "Painel já está rodando em http://localhost:$porta"; exit 0
}
Start-Process -FilePath node -ArgumentList "gestao/serve.mjs" -WorkingDirectory $root -WindowStyle Hidden `
  -RedirectStandardOutput "$env:TEMP\gestao-$(Split-Path $root -Leaf).log" -RedirectStandardError "$env:TEMP\gestao-$(Split-Path $root -Leaf).err"
Start-Sleep -Seconds 1
Write-Host "Painel iniciado em http://localhost:$porta"
