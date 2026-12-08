# The build queue (D2 of "Better using Claude for Agentic development"): one heavy job at a
# time on this machine, for every Claude session and every repo.
#
#   - A system-wide lock (a named mutex). Windows releases it when the process holding it
#     dies, so a job that's killed (for low memory, say) never leaves the queue stuck.
#   - Waiting jobs take turns in arrival order (a ticket file each).
#   - Before a job starts, it waits until no heavy work is running outside the queue
#     (compilers, test programs, Angular test runs, build containers) and enough memory
#     is free, and it says what it's waiting for.
#   - One log per job, and a one-line result.
Set-StrictMode -Version 2.0

$script:DefaultLockName = 'Global\WorkstationToolsBuildQueue'
$script:DefaultStateDir = Join-Path $env:LOCALAPPDATA 'workstation_tools\queue'

# Containers that always run and aren't jobs.
$script:ServiceContainers = @('gitlab-runner', 'knotty-postgres-docker')
# Programs that only run during a build or a test suite.
$script:HeavyProcessNames = @('cl', 'link', 'ninja', 'knottyyoga_tests', 'honuware_test_runner',
    'communityfinder_tests', 'obs_probe_tests')
# Node running an Angular test, lint or build, or a Playwright run (not `ng serve`).
$script:HeavyNodePattern = '\bng(\.js)?"?\s+(test|build|lint)\b|\bkarma\b|\bvitest\b|\bplaywright\S*\s+test\b'

function Get-DefaultStateDir { $script:DefaultStateDir }

function Get-HeavyWork {
    <# What heavy work is running on the machine now, as short descriptions ("cl.exe x12").
       Tests pass -Processes (objects with Name, ProcessId, CommandLine) and -Containers. #>
    param(
        [object[]]$Processes,
        [string[]]$Containers,
        [string[]]$IgnoreContainers = @()
    )
    if (-not $PSBoundParameters.ContainsKey('Processes')) {
        $Processes = @(Get-CimInstance Win32_Process -Property Name, ProcessId, CommandLine)
    }
    if (-not $PSBoundParameters.ContainsKey('Containers')) {
        $Containers = @(docker ps --format '{{.Names}}' 2>$null)
    }
    $counts = [ordered]@{}
    foreach ($p in @($Processes)) {
        if (-not $p) { continue }
        $base = [IO.Path]::GetFileNameWithoutExtension([string]$p.Name)
        $label = $null
        if ($script:HeavyProcessNames -contains $base) { $label = [string]$p.Name }
        elseif ($base -eq 'node' -and [string]$p.CommandLine -match $script:HeavyNodePattern) {
            $label = 'node (' + ($Matches[0] -replace '"', '' -replace '\.(js|cmd)\b', '' -replace '\s+', ' ') + ')'
        }
        if ($label) { if ($counts.Contains($label)) { $counts[$label]++ } else { $counts[$label] = 1 } }
    }
    $found = @()
    foreach ($k in $counts.Keys) { $found += $(if ($counts[$k] -gt 1) { "$k x$($counts[$k])" } else { $k }) }
    foreach ($c in @($Containers)) {
        if ($c -and $script:ServiceContainers -notcontains $c -and $IgnoreContainers -notcontains $c) { $found += "container $c" }
    }
    $found
}

function Get-FreeMemoryGB {
    [math]::Round((Get-CimInstance Win32_OperatingSystem).FreePhysicalMemory / 1MB, 1)
}

function Wait-QuietMachine {
    <# Returns once nothing heavy runs and at least -MinFreeGB is free. With -NoWait, throws
       instead of waiting. -Probe replaces the machine check in tests: it returns
       @{ Busy = string[]; FreeGB = double }. #>
    param(
        [double]$MinFreeGB = 10,
        [double]$MaxWaitMinutes = 180,
        [switch]$NoWait,
        [scriptblock]$Probe,
        [double]$PollSeconds = 15
    )
    if (-not $Probe) { $Probe = { @{ Busy = (Get-HeavyWork); FreeGB = (Get-FreeMemoryGB) } } }
    $start = Get-Date
    $lastSaid = ''
    while ($true) {
        $state = & $Probe
        $reasons = @($state.Busy | Where-Object { $_ })
        if ($state.FreeGB -lt $MinFreeGB) { $reasons += ('only {0:N1} GB free, needs {1}' -f $state.FreeGB, $MinFreeGB) }
        if ($reasons.Count -eq 0) { return }
        $said = $reasons -join '; '
        if ($NoWait) { throw "Not starting, the machine is busy: $said" }
        if (((Get-Date) - $start).TotalMinutes -ge $MaxWaitMinutes) { throw "Gave up after $MaxWaitMinutes minutes. Still busy: $said" }
        if ($said -ne $lastSaid) { Write-Host "Waiting for the machine: $said"; $lastSaid = $said }
        Start-Sleep -Milliseconds ([int]($PollSeconds * 1000))
    }
}

function Test-TicketAlive([string]$TicketPath) {
    # A ticket is alive while the process that wrote it runs. The start time guards
    # against a new process reusing the old one's id.
    try { $t = Get-Content $TicketPath -Raw | ConvertFrom-Json } catch { return $false }
    $p = Get-Process -Id $t.pid -ErrorAction SilentlyContinue
    if (-not $p) { return $false }
    try { return $p.StartTime.ToString('o') -eq $t.processStarted } catch { return $true }
}

function Enter-BuildQueue {
    <# Waits for this job's turn and takes the lock. Returns a handle for Exit-BuildQueue. #>
    param(
        [Parameter(Mandatory = $true)][string]$Job,
        [string]$Stream = 'master',
        [string]$LogPath = '',
        [string]$LockName = $script:DefaultLockName,
        [string]$StateDir = $script:DefaultStateDir,
        [double]$MaxWaitMinutes = 600
    )
    $waiting = Join-Path $StateDir 'waiting'
    New-Item -ItemType Directory -Force $waiting | Out-Null
    $me = Get-Process -Id $PID
    $ticket = Join-Path $waiting ('{0:yyyyMMdd-HHmmss-fffffff}-{1}.json' -f (Get-Date), $PID)
    [ordered]@{ job = $Job; stream = $Stream; pid = $PID; processStarted = $me.StartTime.ToString('o'); since = (Get-Date).ToString('o') } |
        ConvertTo-Json | Set-Content $ticket -Encoding UTF8

    $mutex = New-Object System.Threading.Mutex($false, $LockName)
    $start = Get-Date
    $said = $false
    try {
        while ($true) {
            # First in line: the oldest ticket whose process is still running.
            $first = $null
            foreach ($f in Get-ChildItem $waiting -Filter *.json | Sort-Object Name) {
                if (Test-TicketAlive $f.FullName) { $first = $f.FullName; break }
                Remove-Item $f.FullName -ErrorAction SilentlyContinue
            }
            if ($first -eq $ticket) {
                $got = $false
                try { $got = $mutex.WaitOne(2000) }
                catch [System.Threading.AbandonedMutexException] {
                    $got = $true
                    Write-Host 'The job before this one ended without releasing the queue (it was stopped). Continuing.'
                }
                if ($got) { break }
            }
            else { Start-Sleep -Milliseconds 500 }
            if (-not $said) {
                $current = Get-QueueStatus -StateDir $StateDir
                if ($current.Running) { Write-Host "Queued behind $($current.Running.job) ($($current.Running.stream))." }
                $said = $true
            }
            if (((Get-Date) - $start).TotalMinutes -ge $MaxWaitMinutes) { throw "Gave up waiting for the build queue after $MaxWaitMinutes minutes." }
        }
    }
    catch { Remove-Item $ticket -ErrorAction SilentlyContinue; $mutex.Dispose(); throw }
    Remove-Item $ticket -ErrorAction SilentlyContinue
    $running = Join-Path $StateDir 'running.json'
    [ordered]@{ job = $Job; stream = $Stream; pid = $PID; processStarted = $me.StartTime.ToString('o'); since = (Get-Date).ToString('o'); log = $LogPath } |
        ConvertTo-Json | Set-Content $running -Encoding UTF8
    [pscustomobject]@{ Mutex = $mutex; RunningFile = $running }
}

function Exit-BuildQueue($Handle) {
    Remove-Item $Handle.RunningFile -ErrorAction SilentlyContinue
    try { $Handle.Mutex.ReleaseMutex() } catch { }
    $Handle.Mutex.Dispose()
}

function Get-QueueStatus {
    param([string]$StateDir = $script:DefaultStateDir)
    $running = Join-Path $StateDir 'running.json'
    $current = $null
    if ((Test-Path $running) -and (Test-TicketAlive $running)) { $current = Get-Content $running -Raw | ConvertFrom-Json }
    $waiting = @()
    $dir = Join-Path $StateDir 'waiting'
    if (Test-Path $dir) {
        foreach ($f in Get-ChildItem $dir -Filter *.json | Sort-Object Name) {
            if (Test-TicketAlive $f.FullName) { $waiting += (Get-Content $f.FullName -Raw | ConvertFrom-Json) }
        }
    }
    [pscustomobject]@{ Running = $current; Waiting = $waiting }
}

function Invoke-QueuedJob {
    <# Runs one job through the queue: waits its turn, waits for a quiet machine, runs the
       .cmd file with all output in the job's log, then returns the exit code and log path.
       The caller turns the log into a result line (GateResults.psm1). #>
    param(
        [Parameter(Mandatory = $true)][string]$Job,
        [Parameter(Mandatory = $true)][string]$CommandFile,
        [string]$Stream = 'master',
        [double]$MinFreeGB = 10,
        [switch]$NoWait,
        [switch]$SkipMachineCheck,
        [scriptblock]$Probe,
        [string]$LockName = $script:DefaultLockName,
        [string]$StateDir = $script:DefaultStateDir
    )
    $logs = Join-Path $StateDir 'logs'
    New-Item -ItemType Directory -Force $logs | Out-Null
    $safe = ($Stream + ' ' + $Job) -replace '[^\w.-]+', '_'
    $log = Join-Path $logs ('{0:yyyy-MM-dd_HHmmss}_{1}.log' -f (Get-Date), $safe)

    $handle = Enter-BuildQueue -Job $Job -Stream $Stream -LogPath $log -LockName $LockName -StateDir $StateDir
    try {
        # Inside the lock nothing else queued is running, so any heavy work found now is
        # outside the queue: someone's hand-started build, or a stopped job's leftovers.
        if (-not $SkipMachineCheck) { Wait-QuietMachine -MinFreeGB $MinFreeGB -NoWait:$NoWait -Probe $Probe }
        $started = Get-Date
        $process = Start-Process -FilePath cmd.exe -ArgumentList "/s /c `"`"$CommandFile`" > `"$log`" 2>&1`"" -NoNewWindow -PassThru
        $null = $process.Handle   # without this, PowerShell 5.1 loses the exit code
        $process.WaitForExit()
        [pscustomobject]@{ ExitCode = $process.ExitCode; Log = $log; Started = $started; Ended = (Get-Date) }
    }
    finally { Exit-BuildQueue $handle }
}

function Remove-OldLogs {
    param([string]$StateDir = $script:DefaultStateDir, [int]$Days = 30)
    $logs = Join-Path $StateDir 'logs'
    if (Test-Path $logs) {
        Get-ChildItem $logs -File | Where-Object { $_.LastWriteTime -lt (Get-Date).AddDays(-$Days) } | Remove-Item -ErrorAction SilentlyContinue
    }
}

Export-ModuleMember -Function Get-DefaultStateDir, Get-HeavyWork, Get-FreeMemoryGB, Wait-QuietMachine,
    Enter-BuildQueue, Exit-BuildQueue, Get-QueueStatus, Invoke-QueuedJob, Remove-OldLogs
