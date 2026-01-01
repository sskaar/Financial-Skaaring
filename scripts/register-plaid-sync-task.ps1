# Registers the daily bank-sync Scheduled Task (3am) (docs/DESIGN.md 7.6).
#
# Run it once, yourself:   powershell -ExecutionPolicy Bypass -File scripts\register-plaid-sync-task.ps1
#
# What it creates: a task named "BudgetingAppPlaidSync" that runs
# scripts\plaid-sync-silent.vbs (-> plaid-sync.ps1 -> `npm run plaid-sync`) every
# day at 3am, windowless, as YOU (no admin, no stored password), logging to
# logs\plaid-sync.log. It's the same setup as the BudgetingAppServer keep-alive
# task: an Interactive-logon principal and a repeating time trigger, which this
# machine allows without elevation. StartWhenAvailable catches up a run that was
# missed while the PC was off or asleep; MultipleInstances IgnoreNew means a slow
# sync is never run on top of itself.
#
# The sync is safe to run as often as you like: transactions are de-duplicated
# (docs/DESIGN.md 7.6) and each run only pulls what is new.
#
# To remove it:  Unregister-ScheduledTask -TaskName BudgetingAppPlaidSync -Confirm:$false
$ErrorActionPreference = "Stop"
$repo = Split-Path -Parent $PSScriptRoot

$action    = New-ScheduledTaskAction -Execute "wscript.exe" -Argument "`"$repo\scripts\plaid-sync-silent.vbs`""
$trigger   = New-ScheduledTaskTrigger -Daily -At 3am
$settings  = New-ScheduledTaskSettingsSet -StartWhenAvailable -MultipleInstances IgnoreNew `
                -ExecutionTimeLimit (New-TimeSpan -Minutes 30) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
$principal = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType Interactive -RunLevel Limited

Register-ScheduledTask -TaskName "BudgetingAppPlaidSync" -Action $action -Trigger $trigger `
    -Settings $settings -Principal $principal -Force `
    -Description "Daily 3am bank sync for the household budgeting app (docs/DESIGN.md 7.6). Log: logs\plaid-sync.log" |
    Select-Object TaskName, State

Write-Host "Registered. Runs daily at 3am (or at the next chance if the PC was off). Watch: Get-Content logs\plaid-sync.log -Tail 20"
