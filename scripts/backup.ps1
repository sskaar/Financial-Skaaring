# One-command backup (docs/DESIGN.md §16.5) — Windows entry point for Task
# Scheduler. Delegates to scripts/backup.ts (the real cross-platform logic);
# this file only pins the working directory so it can be pointed at directly
# as a Scheduled Task action, no matter what directory the task runs from.
$ErrorActionPreference = "Stop"
Set-Location (Split-Path -Parent $PSScriptRoot)
npm run backup
