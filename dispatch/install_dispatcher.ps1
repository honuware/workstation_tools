<#
.SYNOPSIS
  Registers the dispatcher with Task Scheduler (plan D11): at log-on and every 5 minutes,
  as you, with no window. -Remove takes it out again.

.DESCRIPTION
  Your step: run it once you're ready for streams to start on their own (after the D8 dry
  run in Phase 5). Until then, .\dispatch\dispatch.ps1 -DryRun shows what it would do.
  For after a restart (OQ-16), also: Sysinternals Autologon, and the BIOS's
  "Restore on AC power loss" set to "Power on"; see the README.

.EXAMPLE
  .\dispatch\install_dispatcher.ps1
  .\dispatch\install_dispatcher.ps1 -Remove
#>
param([switch]$Remove)
$ErrorActionPreference = 'Stop'
Import-Module (Join-Path $PSScriptRoot 'Dispatcher.psm1')
$task = Get-DispatcherTask
if ($Remove) {
    Unregister-ScheduledTask -TaskName $task.Name -Confirm:$false -ErrorAction SilentlyContinue
    "Removed '$($task.Name)'."
    exit 0
}
$user = "$env:USERDOMAIN\$env:USERNAME"
$action = New-ScheduledTaskAction -Execute $task.Execute -Argument $task.Argument
$logOn = New-ScheduledTaskTrigger -AtLogOn -User $user
$every = New-ScheduledTaskTrigger -Once -At ((Get-Date).AddMinutes(1)) -RepetitionInterval $task.Interval
$settings = New-ScheduledTaskSettingsSet -MultipleInstances $task.Multiple -ExecutionTimeLimit $task.TimeLimit `
    -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable
$principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
Register-ScheduledTask -TaskName $task.Name -Action $action -Trigger @($logOn, $every) -Settings $settings -Principal $principal -Force | Out-Null
"Registered '$($task.Name)': at log-on and every $($task.Interval.TotalMinutes) minutes, as $user."
