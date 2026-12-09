Option Explicit
Dim shell, scriptPath, command, result
If WScript.Arguments.Count <> 1 Then WScript.Quit 2
scriptPath = WScript.Arguments(0)
Set shell = CreateObject("WScript.Shell")
command = "powershell.exe -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File """ & scriptPath & """"
result = shell.Run(command, 0, True)
WScript.Quit result
