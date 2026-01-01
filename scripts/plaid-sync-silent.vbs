' Windowless launcher for plaid-sync.ps1 (docs/DESIGN.md 7.6 / 16.2).
'
' Same reason and same technique as ensure-app-running-silent.vbs: a Scheduled
' Task with an Interactive-logon principal would flash a console window every
' time powershell.exe starts. wscript.exe is a GUI-subsystem host, so Run(..., 0,
' ...) passes SW_HIDE at the actual CreateProcess call - no window is ever
' created. Needs no elevation.
Set objShell = CreateObject("WScript.Shell")
scriptDir = GetParentFolder(WScript.ScriptFullName)
psCommand = "powershell.exe -NoProfile -ExecutionPolicy Bypass -File """ & scriptDir & "\plaid-sync.ps1"""
objShell.Run psCommand, 0, True

Function GetParentFolder(path)
  Set fso = CreateObject("Scripting.FileSystemObject")
  GetParentFolder = fso.GetParentFolderName(path)
End Function
