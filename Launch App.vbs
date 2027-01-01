Set fso = CreateObject("Scripting.FileSystemObject")
appDir = Left(WScript.ScriptFullName, InStrRev(WScript.ScriptFullName, "\") - 1)
electronExe = appDir & "\node_modules\electron\dist\electron.exe"
Set WshShell = CreateObject("WScript.Shell")
WshShell.CurrentDirectory = appDir
If fso.FileExists(electronExe) Then
  WshShell.Run """" & electronExe & """ .", 0, False
Else
  WshShell.Run "cmd /c npm start", 0, False
End If
Set WshShell = Nothing
Set fso = Nothing
