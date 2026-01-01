# Registers the keep-alive Scheduled Task for the app server (docs/DESIGN.md 16.2).
#
# Run it once, yourself:   powershell -ExecutionPolicy Bypass -File scripts\register-server-task.ps1
# (Run `npm run build` first so there is something to serve.)
#
# What it creates: a task named "BudgetingAppServer" that runs scripts\ensure-app-running-silent.vbs
# every 2 minutes, as YOU (no admin, no stored password). That script starts `npm start` if nothing is
# listening on port 3000, so it recovers both from a crash and from a reboot (once you sign in to
# Windows again). It also starts the server right now.
#
# To remove it:  Unregister-ScheduledTask -TaskName BudgetingAppServer -Confirm:$false
$ErrorActionPreference = "Stop"
$repo = Split-Path -Parent $PSScriptRoot

$action    = New-ScheduledTaskAction -Execute "wscript.exe" -Argument "`"$repo\scripts\ensure-app-running-silent.vbs`""
$trigger   = New-ScheduledTaskTrigger -Once -At (Get-Date) -RepetitionInterval (New-TimeSpan -Minutes 2) -RepetitionDuration (New-TimeSpan -Days 3650)
$settings  = New-ScheduledTaskSettingsSet -StartWhenAvailable -MultipleInstances IgnoreNew `
                -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
$principal = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType Interactive -RunLevel Limited

Register-ScheduledTask -TaskName "BudgetingAppServer" -Action $action -Trigger $trigger `
    -Settings $settings -Principal $principal -Force `
    -Description "Keeps the household budgeting app running on port 3000. Log: logs\app.log" |
    Select-Object TaskName, State

Start-ScheduledTask -TaskName "BudgetingAppServer"
Write-Host "Registered and started. The app should answer on http://localhost:3000 within a few seconds."
