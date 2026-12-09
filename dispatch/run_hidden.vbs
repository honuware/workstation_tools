' Runs a PowerShell script with no window, for Task Scheduler (a hidden powershell.exe
' still flashes a console on every run). Usage: wscript run_hidden.vbs <script.ps1> [args]
Dim shell, args, i
Set shell = CreateObject("WScript.Shell")
args = ""
For i = 1 To WScript.Arguments.Count - 1
    args = args & " """ & WScript.Arguments(i) & """"
Next
WScript.Quit shell.Run("powershell.exe -NoProfile -ExecutionPolicy Bypass -File """ & WScript.Arguments(0) & """" & args, 0, True)
