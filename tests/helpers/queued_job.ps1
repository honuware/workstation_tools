# One job through a test queue, for BuildQueue.Tests.ps1: it appends "start <name> <ticks>"
# and "end <name> <ticks>" to -Marks around a sleep of -Seconds.
param([string]$Name, [string]$LockName, [string]$StateDir, [string]$Marks, [int]$Seconds, [int]$Priority = 3)
Import-Module (Join-Path $PSScriptRoot '..\..\queue\BuildQueue.psm1') -Force
New-Item -ItemType Directory -Force $StateDir | Out-Null
$cmd = Join-Path $StateDir "$Name.cmd"
$ps = "[IO.File]::AppendAllText('$Marks', 'start $Name ' + [DateTime]::UtcNow.Ticks + [Environment]::NewLine); " +
      "Start-Sleep -Seconds $Seconds; " +
      "[IO.File]::AppendAllText('$Marks', 'end $Name ' + [DateTime]::UtcNow.Ticks + [Environment]::NewLine)"
Set-Content $cmd "@echo off`r`npowershell -NoProfile -Command `"$ps`"" -Encoding ASCII
$r = Invoke-QueuedJob -Job $Name -Stream 'test' -Priority $Priority -CommandFile $cmd -LockName $LockName -StateDir $StateDir -SkipMachineCheck
"exit=$($r.ExitCode)"
