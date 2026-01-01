# Keep-alive check (docs/DESIGN.md §16.2): idempotent "start the production
# server if it isn't already running." Invoked every few minutes by the
# "BudgetingAppServer" Scheduled Task (see the accompanying setup notes) —
# this machine's local security policy blocks non-admin accounts from
# registering an "At log on"/"At startup" triggered task, so this polls
# instead: cheap, and it covers both "the app crashed" and "the machine just
# rebooted and I logged back in" with the same simple check.
$ErrorActionPreference = "Stop"
$projectRoot = Split-Path -Parent $PSScriptRoot
Set-Location $projectRoot

$alreadyRunning = Get-NetTCPConnection -LocalPort 3000 -State Listen -ErrorAction SilentlyContinue
if ($alreadyRunning) {
  exit 0
}

New-Item -ItemType Directory -Force -Path (Join-Path $projectRoot "logs") | Out-Null
$logPath = Join-Path $projectRoot "logs\app.log"
$timestamp = Get-Date -Format "yyyy-MM-dd HH:mm:ss"
Add-Content -Path $logPath -Value "[$timestamp] Not running on port 3000 -- starting `"npm run start`""

Start-Process -FilePath "cmd.exe" `
  -ArgumentList "/c npm run start >> `"$logPath`" 2>&1" `
  -WorkingDirectory $projectRoot `
  -WindowStyle Hidden
