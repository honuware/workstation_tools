<#
.SYNOPSIS
  One run of the dispatcher (plan D11, 2.7): resume, restack, fill the slots by priority,
  move notes, rewrite Queue.md, notify. Task Scheduler runs it at log-on and every 5 minutes.

.DESCRIPTION
  Short by design: look, decide, start sessions, exit. One run at a time (a second exits at
  once). Each run's log is <state>\dispatch\logs\<date>.log.
    -DryRun   prints what it would do, and does nothing
    -Pause    stops runs from doing anything until -Resume (running sessions carry on)

.EXAMPLE
  .\dispatch\dispatch.ps1 -DryRun
  .\dispatch\dispatch.ps1 -Pause
#>
param([switch]$DryRun, [switch]$Pause, [switch]$Resume, [int]$SlotCount = 2)
$ErrorActionPreference = 'Stop'
Import-Module (Join-Path $PSScriptRoot 'Dispatcher.psm1')
Import-Module (Join-Path $PSScriptRoot 'Sessions.psm1')
Import-Module (Join-Path $PSScriptRoot 'Notify.psm1')
Import-Module (Join-Path $PSScriptRoot '..\streams\WorkVault.psm1')
Import-Module (Join-Path $PSScriptRoot '..\streams\Packet.psm1')

$state = Get-DispatchStateDir
$paused = Join-Path $state 'paused'
if ($Pause) { Set-Content $paused (Get-Date).ToString('s'); 'Paused: runs do nothing until dispatch.ps1 -Resume.'; exit 0 }
if ($Resume) { Remove-Item $paused -Force -ErrorAction SilentlyContinue; 'Resumed.'; exit 0 }
if ((Test-Path $paused) -and -not $DryRun) { exit 0 }

$mutex = New-Object System.Threading.Mutex($false, 'Global\WorkstationToolsDispatcher')
$held = $false
try { $held = $mutex.WaitOne(0) } catch [System.Threading.AbandonedMutexException] { $held = $true }
if (-not $held) { 'Another dispatcher run is going.'; exit 0 }
$logDir = Join-Path $state 'logs'
New-Item -ItemType Directory -Force $logDir | Out-Null
$log = Join-Path $logDir ((Get-Date).ToString('yyyy-MM-dd') + '.log')
function Write-RunLog([string]$Text) {
    $line = "$((Get-Date).ToString('HH:mm:ss')) $Text"
    if ($DryRun) { $line } else { Add-Content -Path $log -Value $line -Encoding UTF8 }
}
try {
    $now = Get-Date
    $snapshot = Get-DispatchSnapshot -Now $now
    $plan = Get-SnapshotPlan $snapshot $SlotCount
    if ($DryRun) {
        foreach ($a in $plan.Actions) { Write-RunLog ("would " + (($a.PSObject.Properties | ForEach-Object { "$($_.Name)=$($_.Value)" }) -join ' ')) }
        foreach ($w in $plan.Waiting) { Write-RunLog "waiting: $w" }
        if (-not $plan.Actions.Count -and -not $plan.Waiting.Count) { Write-RunLog 'nothing to do' }
        exit 0
    }
    $events = New-Object System.Collections.ArrayList
    $resumed = 0
    foreach ($a in $plan.Actions) {
        try {
            Write-RunLog (Invoke-DispatchAction -Action $a -Snapshot $snapshot -Events $events -SlotCount $SlotCount)
            if ($a.Kind -in 'Resume', 'Restart') { $resumed++ }
        } catch {
            Write-RunLog "FAILED $($a.Kind) $($a.PSObject.Properties['Item'].Value): $($_.Exception.Message)"
            if ($a.PSObject.Properties.Name -contains 'Item' -and $a.Kind -in 'Start', 'Restart', 'Resume', 'Requeue') {
                try {
                    Set-WorkItemProperty -Name $a.Item -Values ([ordered]@{ status = 'blocked'; blocked_reason = "the dispatcher couldn't $($a.Kind.ToLower()) it: $($_.Exception.Message)" })
                    [void]$events.Add((New-DispatchEvent -Kind blocked -Item $a.Item -Text "$($a.Item) is blocked: the dispatcher couldn't $($a.Kind.ToLower()) it."))
                } catch { Write-RunLog "  and couldn't mark it blocked: $($_.Exception.Message)" }
            }
        }
    }
    # Notifications (D4: held from midnight to 9 AM, then one summary), then Queue.md, from the
    # state after the run.
    $after = Get-DispatchSnapshot -Now $now
    foreach ($d in @(Get-DecisionEvent -Items $after.Items -Comparisons $after.Comparisons -StateDir $state)) { [void]$events.Add($d) }
    # What the stream guard refused since the last run (D8), named by the slot's item.
    foreach ($g in @(Get-GuardEvent -StateDir $state -Folders (Get-SlotFolderMap -Snapshot $snapshot))) { Write-RunLog "guard: $($g.Text)"; [void]$events.Add($g) }
    $lastFile = Join-Path $state 'last_run.json'
    $lastRun = $(if (Test-Path $lastFile) { ([IO.File]::ReadAllText($lastFile) | ConvertFrom-Json).at } else { $null })
    $boot = (Get-CimInstance Win32_OperatingSystem).LastBootUpTime
    $pending = @($after.Items | Where-Object { $_.State -in 'Queued', 'Active' }).Count -gt 0
    $back = Get-BackNotice -LastRun $lastRun -BootTime $boot -Now $now -Resumed $resumed -WorkPending $pending
    if ($back) { [void]$events.Insert(0, (New-DispatchEvent -Kind other -Text $back)) }
    $send = { param([string]$Text) Send-Notification -Text $Text -StateDir $state | Out-Null }
    foreach ($line in @(Submit-DispatchEvent -Events $events -Now $now -StateDir $state -Sender $send)) { Write-RunLog "notify: $line" }
    Write-QueueNote -Vault $after.Vault -Text (Get-QueueText -Snapshot $after -Plan $plan -Held (Get-HeldEvent -StateDir $state))
    # The media clean-up (4.3), once a day.
    $cleanFile = Join-Path $state 'media_cleanup.json'
    $cleaned = $(if (Test-Path $cleanFile) { ([IO.File]::ReadAllText($cleanFile) | ConvertFrom-Json).on } else { '' })
    if ($cleaned -ne $now.ToString('yyyy-MM-dd')) {
        foreach ($line in @(Invoke-MediaCleanup -Vault $after.Vault -Now $now)) { Write-RunLog "media: $line" }
        [IO.File]::WriteAllText($cleanFile, ([ordered]@{ on = $now.ToString('yyyy-MM-dd') } | ConvertTo-Json))
    }
    $active = @($after.Items | Where-Object { $_.StageState -eq 'running' }).Count -gt 0
    Write-RunLog "keep awake: $(Update-KeepAwake -Active $active -StateDir $state -Now $now)"
    [IO.File]::WriteAllText($lastFile, ([ordered]@{ at = $now.ToString('s') } | ConvertTo-Json))
} catch {
    Write-RunLog "RUN FAILED: $($_.Exception.Message) at $($_.InvocationInfo.PositionMessage)"
    throw
} finally {
    $mutex.ReleaseMutex()
    $mutex.Dispose()
}
