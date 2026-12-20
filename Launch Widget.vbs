Set fso = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")
appDir = fso.GetParentFolderName(WScript.ScriptFullName)
electronExe = appDir & "\node_modules\electron\dist\electron.exe"
If fso.FileExists(electronExe) Then
  shell.CurrentDirectory = appDir
  shell.Run """" & electronExe & """ """ & appDir & """", 0, False
Else
  MsgBox "Electron is not installed yet. Run 'npm install' in " & appDir, 48, "Google Calendar Widget"
End If
