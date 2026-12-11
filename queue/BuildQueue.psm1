# The build queue (D2 of "Better using Claude for Agentic development"): one heavy job at a
# time on this machine, for every Claude session and every repo.
#
#   - A system-wide lock (a named mutex). Windows releases it when the process holding it
#     dies, so a job that's killed (for low memory, say) never leaves the queue stuck.
#   - Waiting jobs take turns by priority (D14): the highest priority first, the oldest first
#     among equals (a ticket file each). A running job is never stopped. A job moves up one
#     level for every two hours it waits, so low-priority work still gets its turn.
#   - Before a job starts, it waits until no heavy work is running outside the queue
#     (compilers, test programs, Angular test runs, build containers) and enough memory
#     is free, and it says what it's waiting for.
#   - One log per job, and a one-line result.
Set-StrictMode -Version 2.0

$script:DefaultLockName = 'Global\WorkstationToolsBuildQueue'
$script:DefaultStateDir = Join-Path $env:LOCALAPPDATA 'workstation_tools\queue'

# Containers that always run and aren't jobs (wildcards allowed): the servers and Mailpit that
# a slot or `wst dev` keeps up for as long as it's wanted (plan 6e.3, 6e.4), and a throwaway
# database a test starts in place of yours (`wst-scratch-*`).
$script:ServiceContainers = @('gitlab-runner', 'knotty-postgres-docker', 'mailpit-*', 'wst-server-*', 'wst-scheduler-*', 'wst-scratch-*')
# Programs that only run during a build or a test suite.
$script:HeavyProcessNames = @('cl', 'link', 'ninja', 'knottyyoga_tests', 'honuware_test_runner',
    'communityfinder_tests', 'obs_probe_tests')
# Node running an Angular test, lint or build, or a Playwright run (not `ng serve`).
$script:HeavyNodePattern = '\bng(\.js)?"?\s+(test|build|lint)\b|\bkarma\b|\bvitest\b|\bplaywright\S*\s+test\b'

# Priority levels, as in the work items (D14): 1 is the highest. Index 0 is unused.
$script:PriorityNames = @('', 'Urgent', 'High', 'Normal', 'Low', 'Someday')
$script:DefaultPriority = 3
$script:AgingHours = 2

function Get-DefaultStateDir { $script:DefaultStateDir }

function Get-PriorityName([int]$Priority) {
    if ($Priority -lt 1 -or $Priority -gt 5) { return [string]$Priority }
    "$Priority $($script:PriorityNames[$Priority])"
}

function Get-EffectivePriority {
    <# A job's priority after waiting: one level higher for every -AgingHours waited, never
       above 1 (Urgent). #>
    param([int]$Priority, [datetime]$Since, [datetime]$Now = (Get-Date), [double]$AgingHours = $script:AgingHours)
    $levels = [int][math]::Floor(($Now - $Since).TotalHours / $AgingHours)
    if ($levels -lt 0) { $levels = 0 }
    [math]::Max(1, $Priority - $levels)
}

function Get-TicketPriority($Ticket) {
    $p = $Ticket.PSObject.Properties['priority']
    if ($p -and $p.Value) { return [int]$p.Value }
    $script:DefaultPriority
}

function Get-QueueOrder {
    <# The waiting tickets in the order they'll run: effective priority, then arrival time,
       then ticket file name (arrival time to the 100 ns, then process id). Always an array. #>
    param([object[]]$Tickets, [datetime]$Now = (Get-Date), [double]$AgingHours = $script:AgingHours)
    $list = @($Tickets | Where-Object { $_ })
    $sorted = @($list | Sort-Object `
        @{ Expression = { Get-EffectivePriority -Priority (Get-TicketPriority $_) -Since ([datetime]$_.since) -Now $Now -AgingHours $AgingHours } },
        @{ Expression = { [datetime]$_.since } },
        @{ Expression = { [string]$_.file } })
    , $sorted
}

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
        if ($c -and -not @($script:ServiceContainers | Where-Object { $c -like $_ }).Count -and $IgnoreContainers -notcontains $c) { $found += "container $c" }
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

function Read-LiveTicket([string]$TicketPath) {
    # The ticket, with its file name added, if the process that wrote it still runs; else
    # $null. The start time guards against a new process reusing the old one's id.
    try { $t = Get-Content $TicketPath -Raw -ErrorAction Stop | ConvertFrom-Json } catch { return $null }
    if (-not $t) { return $null }
    $p = Get-Process -Id $t.pid -ErrorAction SilentlyContinue
    if (-not $p) { return $null }
    $alive = $true
    try { $alive = ($p.StartTime.ToString('o') -eq $t.processStarted) } catch { $alive = $true }
    if (-not $alive) { return $null }
    $t | Add-Member -NotePropertyName file -NotePropertyValue ([IO.Path]::GetFileName($TicketPath)) -Force
    $t
}

function Test-TicketAlive([string]$TicketPath) { [bool](Read-LiveTicket $TicketPath) }

function Get-WaitingTicket([string]$WaitingDir, [switch]$RemoveDead) {
    # The live tickets in -WaitingDir, in the order they'll run.
    $alive = @()
    if (Test-Path $WaitingDir) {
        foreach ($f in Get-ChildItem $WaitingDir -Filter *.json) {
            $t = Read-LiveTicket $f.FullName
            if ($t) { $alive += $t }
            elseif ($RemoveDead) { Remove-Item $f.FullName -ErrorAction SilentlyContinue }
        }
    }
    Get-QueueOrder -Tickets $alive
}

function Enter-BuildQueue {
    <# Waits for this job's turn and takes the lock. Returns a handle for Exit-BuildQueue.
       -Priority: 1 (Urgent) to 5 (Someday); see Get-QueueOrder for the order. #>
    param(
        [Parameter(Mandatory = $true)][string]$Job,
        [string]$Stream = 'master',
        [ValidateRange(1, 5)][int]$Priority = 3,
        [string]$LogPath = '',
        [string]$LockName = $script:DefaultLockName,
        [string]$StateDir = $script:DefaultStateDir,
        [double]$MaxWaitMinutes = 600
    )
    $waiting = Join-Path $StateDir 'waiting'
    New-Item -ItemType Directory -Force $waiting | Out-Null
    $me = Get-Process -Id $PID
    $ticketName = '{0:yyyyMMdd-HHmmss-fffffff}-{1}.json' -f (Get-Date), $PID
    $ticket = Join-Path $waiting $ticketName
    # Written under another name, then renamed, so no one reads it half-written.
    [ordered]@{ job = $Job; stream = $Stream; priority = $Priority; pid = $PID; processStarted = $me.StartTime.ToString('o'); since = (Get-Date).ToString('o') } |
        ConvertTo-Json | Set-Content "$ticket.partial" -Encoding UTF8
    Move-Item "$ticket.partial" $ticket -Force

    $mutex = New-Object System.Threading.Mutex($false, $LockName)
    $start = Get-Date
    $said = $false
    try {
        while ($true) {
            # First in line: the highest-priority live ticket (oldest among equals).
            $order = Get-WaitingTicket $waiting -RemoveDead
            $first = $null
            if ($order.Count -gt 0) { $first = $order[0].file }
            if ($first -eq $ticketName) {
                $got = $false
                try { $got = $mutex.WaitOne(500) }
                catch [System.Threading.AbandonedMutexException] {
                    $got = $true
                    Write-Host 'The job before this one ended without releasing the queue (it was stopped). Continuing.'
                }
                if ($got) {
                    # A higher-priority job may have arrived while this one waited for the lock.
                    $order = Get-WaitingTicket $waiting
                    if ($order.Count -eq 0 -or $order[0].file -eq $ticketName) { break }
                    $mutex.ReleaseMutex()
                }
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
    [ordered]@{ job = $Job; stream = $Stream; priority = $Priority; pid = $PID; processStarted = $me.StartTime.ToString('o'); since = (Get-Date).ToString('o'); log = $LogPath } |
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
    if (Test-Path $running) { $current = Read-LiveTicket $running }
    # Waiting jobs in the order they'll run.
    $waiting = Get-WaitingTicket (Join-Path $StateDir 'waiting')
    [pscustomobject]@{ Running = $current; Waiting = $waiting }
}

function Format-QueueStatus {
    <# The running job, then the waiting ones in the order they'll run, each with its priority
       now (and what it was, if waiting has raised it). #>
    param($Status, [datetime]$Now = (Get-Date))
    $lines = @()
    $r = $Status.Running
    if ($r) {
        $lines += "Running: $($r.job) for $($r.stream), priority $(Get-PriorityName (Get-TicketPriority $r)), since $(([datetime]$r.since).ToString('t')). Log: $($r.log)"
    }
    else { $lines += 'Running: nothing' }
    foreach ($w in @($Status.Waiting)) {
        if (-not $w) { continue }
        $own = Get-TicketPriority $w
        $level = Get-EffectivePriority -Priority $own -Since ([datetime]$w.since) -Now $Now
        $raised = $(if ($level -ne $own) { " (raised from $(Get-PriorityName $own) after waiting)" } else { '' })
        $lines += "Waiting: $($w.job) for $($w.stream), priority $(Get-PriorityName $level)$raised, since $(([datetime]$w.since).ToString('t'))"
    }
    $lines
}

function Invoke-QueuedJob {
    <# Runs one job through the queue: waits its turn, waits for a quiet machine, runs the
       .cmd file with all output in the job's log, then returns the exit code and log path.
       The caller turns the log into a result line (GateResults.psm1). #>
    param(
        [Parameter(Mandatory = $true)][string]$Job,
        [Parameter(Mandatory = $true)][string]$CommandFile,
        [string]$Stream = 'master',
        [ValidateRange(1, 5)][int]$Priority = 3,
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

    $handle = Enter-BuildQueue -Job $Job -Stream $Stream -Priority $Priority -LogPath $log -LockName $LockName -StateDir $StateDir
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
    Enter-BuildQueue, Exit-BuildQueue, Get-QueueStatus, Invoke-QueuedJob, Remove-OldLogs,
    Get-PriorityName, Get-EffectivePriority, Get-QueueOrder, Format-QueueStatus
