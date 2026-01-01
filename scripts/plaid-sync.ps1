# Plaid sync job (docs/DESIGN.md 7.6) - Windows entry point for Task Scheduler.
# Delegates to scripts/plaid-sync.ts (the real cross-platform logic); this file
# pins the working directory so it can be pointed at directly as a Scheduled
# Task action, no matter what directory the task runs from, and writes what
# happened to logs/plaid-sync.log.
#
# The log matters: the scheduled task runs windowless (plaid-sync-silent.vbs), so
# without it a failed sync - a revoked bank connection, a Plaid outage, a bad
# API key - would leave no trace anywhere.
$ErrorActionPreference = "Continue"   # npm writes progress to stderr; that must not abort the run
$repo = Split-Path -Parent $PSScriptRoot
Set-Location $repo

$logDir = Join-Path $repo "logs"
New-Item -ItemType Directory -Force $logDir | Out-Null
$log = Join-Path $logDir "plaid-sync.log"

# Keep the log small: past ~512 KB, keep only its last 300 lines.
if ((Test-Path $log) -and ((Get-Item $log).Length -gt 512KB)) {
    Get-Content $log -Tail 300 | Set-Content $log
}

"=== $(Get-Date -Format s) plaid-sync start" | Add-Content $log
& npm run plaid-sync 2>&1 | ForEach-Object { "$_" } | Add-Content $log
$code = $LASTEXITCODE
"=== $(Get-Date -Format s) plaid-sync finished (exit $code)" | Add-Content $log
exit $code
