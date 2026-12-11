<#
.SYNOPSIS
  Runs gates (builds and test suites) through the machine's build queue, one at a time,
  and prints one result line per gate.

.DESCRIPTION
  Every heavy job on this machine goes through here, from every Claude session, so two never
  run at once. A gate waits for its turn, then until nothing heavy runs outside the queue and
  at least -MinFreeGB of memory is free. Each gate gets a log; its result line also goes to
  results.log beside the logs.

  Run from a stream's worktree (or pass -Stream), the gates use that stream's stream.json:
  its folders, Docker volumes, honuware mode and priority. Anywhere else they use your
  checkouts in C:\Users\mason\source\repos.

  Waiting gates run highest priority first (1 Urgent, 2 High, 3 Normal, 4 Low, 5 Someday),
  oldest first among equals. A running gate is never stopped, and a gate moves up one level
  for every two hours it waits. -Priority overrides stream.json's; the default is 3 (Normal).

.EXAMPLE
  .\gate.ps1 ky                        # knottyyoga: C++ and Angular, Windows and Linux
.EXAMPLE
  .\gate.ps1 ky-win -Filter 'ClassHelperTest.*'
.EXAMPLE
  .\gate.ps1 hw,ky-cpp -Stream C:\Users\mason\wt\ky\a
.EXAMPLE
  .\gate.ps1 cf -Priority 4
.EXAMPLE
  .\gate.ps1 -Status
.EXAMPLE
  .\gate.ps1 -List
#>
[CmdletBinding(DefaultParameterSetName = 'Run')]
param(
    [Parameter(ParameterSetName = 'Run', Position = 0, Mandatory = $true)][string[]]$Gates,
    [Parameter(ParameterSetName = 'Run')][string]$Stream,
    [Parameter(ParameterSetName = 'Run')][string]$Filter,
    [Parameter(ParameterSetName = 'Run')][ValidateRange(1, 5)][int]$Priority,
    [Parameter(ParameterSetName = 'Run')][switch]$NoWait,
    [Parameter(ParameterSetName = 'Run')][double]$MinFreeGB = 10,
    [Parameter(ParameterSetName = 'Status')][switch]$Status,
    [Parameter(ParameterSetName = 'List')][switch]$List
)
$ErrorActionPreference = 'Stop'
Import-Module (Join-Path $PSScriptRoot 'queue\BuildQueue.psm1') -Force
Import-Module (Join-Path $PSScriptRoot 'queue\GateResults.psm1') -Force
Import-Module (Join-Path $PSScriptRoot 'queue\GateJobs.psm1') -Force

$stateDir = Get-DefaultStateDir
$resultsFile = Join-Path $stateDir 'results.log'

if ($List) {
    $l = Get-GateList
    'Gates:'
    foreach ($k in $l.Gates.Keys) { '  {0,-12} {1}' -f $k, $l.Gates[$k] }
    'Groups:'
    foreach ($k in $l.Groups.Keys) { '  {0,-12} {1}' -f $k, ($l.Groups[$k] -join ', ') }
    return
}

if ($Status) {
    Format-QueueStatus (Get-QueueStatus -StateDir $stateDir)
    $busy = Get-HeavyWork
    if (@($busy).Count -gt 0) { "Heavy work outside the queue: $($busy -join '; ')" }
    'Free memory: {0:N1} GB' -f (Get-FreeMemoryGB)
    if (Test-Path $resultsFile) {
        'Last results:'
        Get-Content $resultsFile -Tail 10 | ForEach-Object { $f = $_ -split "`t"; '  {0}  {1}  {2}' -f $f[0], $f[1], $f[5] }
    }
    return
}

$names = Resolve-GateNames $Gates
$streamFile = Find-StreamFile $(if ($Stream) { $Stream } else { (Get-Location).Path })
if ($Stream -and -not $streamFile) { throw "No stream.json in $Stream or above it." }
$settings = Get-StreamSettings -StreamFile $streamFile
$jobPriority = $(if ($PSBoundParameters.ContainsKey('Priority')) { $Priority } else { $settings.Priority })
Remove-OldLogs -StateDir $stateDir
$scripts = Join-Path $stateDir 'scripts'
New-Item -ItemType Directory -Force $scripts | Out-Null

$failures = 0
# A stream's results also say which work item, branch and commit they're for, so the item's
# review packet can show its own gate counts (Phase 3.2).
$commit = ''
if ($settings.Repo -and $settings.Repos.Contains($settings.Repo)) {
    $saved = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
    $commit = [string](& git -C $settings.Repos[$settings.Repo] rev-parse --short HEAD 2>$null)
    $ErrorActionPreference = $saved
}
foreach ($gate in $names) {
    $job = Get-GateJob -Gate $gate -Settings $settings -Filter $Filter -ToolsDir $PSScriptRoot
    $commandFile = Join-Path $scripts ('{0}-{1}.cmd' -f $gate, $PID)
    Set-Content -Path $commandFile -Value $job.Script -Encoding ASCII
    Write-Host "[$((Get-Date).ToString('t'))] $($job.Label) for $($settings.Name): queued, priority $(Get-PriorityName $jobPriority)"
    $run = Invoke-QueuedJob -Job $gate -Stream $settings.Name -Priority $jobPriority -CommandFile $commandFile -MinFreeGB $MinFreeGB -NoWait:$NoWait -StateDir $stateDir
    Remove-Item $commandFile -ErrorAction SilentlyContinue
    $summary = Read-GateLog -Text ([IO.File]::ReadAllText($run.Log))
    $line = Format-GateResult -Label $job.Label -Summary $summary -ExitCode $run.ExitCode
    $minutes = [math]::Round(($run.Ended - $run.Started).TotalMinutes, 1)
    "{0}`t{1}`t{2}`t{3}`t{4}`t{5}`t{6}`t{7}`t{8}`t{9}" -f $run.Started.ToString('yyyy-MM-dd HH:mm'), $settings.Name, $gate, $run.ExitCode, $minutes, $line, $run.Log, $settings.Item, $settings.Branch, $commit |
        Add-Content -Path $resultsFile -Encoding UTF8
    if ($line -match ': FAILED: ') { $failures++ }
    if ($job.Night) {
        # A night check also writes its line in the Night report (plan 6b.5), read from this gate's log.
        $isScript = @($job.Night.PSObject.Properties.Name) -contains 'Script'
        $nightFolder = $(if ($isScript -and $settings.File) { Split-Path -Parent $settings.File } elseif ($isScript) { 'C:\Users\mason\wt\ky\b' } else { $settings.Repos['knottyyoga'] })
        $saved = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
        & node --no-warnings --experimental-strip-types (Join-Path $PSScriptRoot 'checks\shared\record-night.mts') --check $job.Night.Check --repo knottyyoga --folder $nightFolder --log $run.Log --exit $run.ExitCode --kind $job.Night.Kind
        $ErrorActionPreference = $saved
    }
    Write-Host "  log: $($run.Log) ($minutes min)"
    $line
}
if ($failures -gt 0) { exit 1 }
