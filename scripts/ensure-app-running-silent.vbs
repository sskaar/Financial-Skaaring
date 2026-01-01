' Windowless launcher for ensure-app-running.ps1 (docs/DESIGN.md §16.2).
'
' The "BudgetingAppServer" Scheduled Task used to invoke powershell.exe
' directly. Even with the script's own -WindowStyle Hidden on the process it
' spawns, Task Scheduler's Interactive-logon principal still creates a
' console window for powershell.exe ITSELF for a moment before that style
' applies -- a visible flash every 2 minutes. Changing the task's Principal
' to S4U ("run whether logged on or not") would avoid that session entirely,
' but requires elevation this machine's non-admin/UAC-filtered accounts don't
' have (same constraint as the earlier "At log on" trigger attempt -- see
' ensure-app-running.ps1's header).
'
' wscript.exe is a GUI-subsystem host, not a console host: Run(..., 0, ...)
' passes SW_HIDE at the actual CreateProcess call, so no console window is
' ever created for the child powershell.exe -- not "hidden after appearing,"
' never shown at all. This needs no elevation and no principal change.
Set objShell = CreateObject("WScript.Shell")
scriptDir = objFSO_GetParentFolder(WScript.ScriptFullName)
psCommand = "powershell.exe -NoProfile -ExecutionPolicy Bypass -File """ & scriptDir & "\ensure-app-running.ps1"""
objShell.Run psCommand, 0, True

Function objFSO_GetParentFolder(path)
  Set fso = CreateObject("Scripting.FileSystemObject")
  objFSO_GetParentFolder = fso.GetParentFolderName(path)
End Function
