# Registers the daily backup Scheduled Task (docs/DESIGN.md 16.5).
#
# Run it once, yourself:   powershell -ExecutionPolicy Bypass -File scripts\register-backup-task.ps1
# Set BACKUP_DEST_DIR in .env first (a different disk or a synced folder).
#
# What it creates: a task named "BudgetingAppBackup" that runs scripts\backup.ps1 (-> `npm run backup`)
# daily at 3:30am as YOU. StartWhenAvailable catches up a backup missed while the PC was off.
#
# To remove it:  Unregister-ScheduledTask -TaskName BudgetingAppBackup -Confirm:$false
$ErrorActionPreference = "Stop"
$repo = Split-Path -Parent $PSScriptRoot

$action    = New-ScheduledTaskAction -Execute "powershell.exe" -Argument "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$repo\scripts\backup.ps1`""
$trigger   = New-ScheduledTaskTrigger -Daily -At 3:30am
$settings  = New-ScheduledTaskSettingsSet -StartWhenAvailable -MultipleInstances IgnoreNew -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
$principal = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType Interactive -RunLevel Limited

Register-ScheduledTask -TaskName "BudgetingAppBackup" -Action $action -Trigger $trigger `
    -Settings $settings -Principal $principal -Force `
    -Description "Daily backup of the household budgeting app's database and photos." |
    Select-Object TaskName, State

Write-Host "Registered. Runs daily at 3:30am. Test it now: Start-ScheduledTask -TaskName BudgetingAppBackup"
