# The queue: one job at a time, by priority then arrival; a killed job frees the lock; what counts as
# heavy work; waiting for a quiet machine. The ordering tests start real PowerShell processes
# against a private lock and state folder, so they never touch the real queue.
Import-Module (Join-Path $PSScriptRoot '..\queue\BuildQueue.psm1') -Force
$helper = Join-Path $PSScriptRoot 'helpers\queued_job.ps1'

function New-TestQueue {
    $id = [guid]::NewGuid().ToString('N')
    $dir = Join-Path ([IO.Path]::GetTempPath()) "workstation_tools_test_$id"
    New-Item -ItemType Directory -Force $dir | Out-Null
    [pscustomobject]@{ Lock = "Local\workstation_tools_test_$id"; State = $dir; Marks = (Join-Path $dir 'marks.txt') }
}

function Start-QueuedJob($Queue, [string]$Name, [int]$Seconds, [int]$Priority = 3) {
    $out = Join-Path $Queue.State "$Name.out"
    Start-Process powershell -PassThru -WindowStyle Hidden -RedirectStandardOutput $out -ArgumentList @(
        '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', "`"$helper`"", '-Name', $Name,
        '-LockName', $Queue.Lock, '-StateDir', "`"$($Queue.State)`"", '-Marks', "`"$($Queue.Marks)`"", '-Seconds', $Seconds,
        '-Priority', $Priority)
}

function New-Ticket([string]$Job, [int]$Priority, [datetime]$Since, [string]$File = '') {
    if (-not $File) { $File = '{0:yyyyMMdd-HHmmss-fffffff}-1.json' -f $Since }
    [pscustomobject]@{ job = $Job; stream = 'test'; priority = $Priority; since = $Since.ToString('o'); file = $File }
}

function Read-Marks($Queue) {
    $m = @{}
    if (Test-Path $Queue.Marks) {
        foreach ($line in Get-Content $Queue.Marks) { $k, $n, $t = $line -split ' '; $m["$k $n"] = [long]$t }
    }
    $m
}

function Wait-Until([scriptblock]$Condition, [int]$Seconds = 30) {
    $deadline = (Get-Date).AddSeconds($Seconds)
    while ((Get-Date) -lt $deadline) { if (& $Condition) { return $true }; Start-Sleep -Milliseconds 200 }
    $false
}

function Stop-Leftovers($Queue) {
    # The sleeper a killed job leaves behind (its command line names the marks file).
    Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -and $_.CommandLine.Contains($Queue.Marks) } |
        ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
}

Describe 'The queue runs one job at a time' {
    It 'runs two queued jobs one after the other, first come first served' {
        $q = New-TestQueue
        $a = Start-QueuedJob $q 'A' 3
        (Wait-Until { (Read-Marks $q).ContainsKey('start A') }) | Should Be $true
        $b = Start-QueuedJob $q 'B' 1
        $a.WaitForExit(60000) | Should Be $true
        $b.WaitForExit(60000) | Should Be $true
        $m = Read-Marks $q
        $m.Count | Should Be 4
        $m['end A'] -le $m['start B'] | Should Be $true
        (Get-Content (Join-Path $q.State 'B.out')) -join "`n" | Should Match 'Queued behind A \(test\)\.[\s\S]*exit=0'
        Remove-Item $q.State -Recurse -Force
    }

    It 'shows the running job and the waiting one, and a killed job frees the queue' {
        $q = New-TestQueue
        try {
            $a = Start-QueuedJob $q 'A' 60
            (Wait-Until { (Read-Marks $q).ContainsKey('start A') }) | Should Be $true
            $b = Start-QueuedJob $q 'B' 1
            (Wait-Until { @((Get-QueueStatus -StateDir $q.State).Waiting).Count -eq 1 }) | Should Be $true
            $status = Get-QueueStatus -StateDir $q.State
            $status.Running.job | Should Be 'A'
            $status.Waiting[0].job | Should Be 'B'

            Stop-Process -Id $a.Id -Force   # as a low-memory stop would
            $b.WaitForExit(30000) | Should Be $true
            $m = Read-Marks $q
            $m.ContainsKey('end B') | Should Be $true
            $m.ContainsKey('end A') | Should Be $false
            (Get-Content (Join-Path $q.State 'B.out')) -join "`n" | Should Match 'ended without releasing the queue'
            (Get-QueueStatus -StateDir $q.State).Running | Should BeNullOrEmpty
        }
        finally { Stop-Leftovers $q; Remove-Item $q.State -Recurse -Force -ErrorAction SilentlyContinue }
    }

    It 'runs a later high-priority job before an earlier low-priority one, and never stops the running job' {
        $q = New-TestQueue
        try {
            $a = Start-QueuedJob $q 'A' 6 5      # Someday, running first
            (Wait-Until { (Read-Marks $q).ContainsKey('start A') }) | Should Be $true
            $b = Start-QueuedJob $q 'B' 1 4      # Low, queued first
            (Wait-Until { @((Get-QueueStatus -StateDir $q.State).Waiting).Count -eq 1 }) | Should Be $true
            $c = Start-QueuedJob $q 'C' 1 1      # Urgent, queued second
            (Wait-Until { @((Get-QueueStatus -StateDir $q.State).Waiting).Count -eq 2 }) | Should Be $true
            $status = Get-QueueStatus -StateDir $q.State
            ($status.Waiting | ForEach-Object { $_.job }) -join ',' | Should Be 'C,B'
            $status.Running.job | Should Be 'A'
            $status.Running.priority | Should Be 5

            foreach ($p in @($a, $b, $c)) { $p.WaitForExit(60000) | Should Be $true }
            $m = Read-Marks $q
            $m.Count | Should Be 6
            $m['end A'] -le $m['start C'] | Should Be $true     # A finished; it wasn't stopped
            $m['end C'] -le $m['start B'] | Should Be $true     # C went ahead of B
        }
        finally { Stop-Leftovers $q; Remove-Item $q.State -Recurse -Force -ErrorAction SilentlyContinue }
    }

    It 'keeps arrival order among equal priorities' {
        $q = New-TestQueue
        try {
            $a = Start-QueuedJob $q 'A' 5 2
            (Wait-Until { (Read-Marks $q).ContainsKey('start A') }) | Should Be $true
            $b = Start-QueuedJob $q 'B' 1 2
            (Wait-Until { @((Get-QueueStatus -StateDir $q.State).Waiting).Count -eq 1 }) | Should Be $true
            $c = Start-QueuedJob $q 'C' 1 2
            (Wait-Until { @((Get-QueueStatus -StateDir $q.State).Waiting).Count -eq 2 }) | Should Be $true
            foreach ($p in @($a, $b, $c)) { $p.WaitForExit(60000) | Should Be $true }
            $m = Read-Marks $q
            $m['end B'] -le $m['start C'] | Should Be $true
        }
        finally { Stop-Leftovers $q; Remove-Item $q.State -Recurse -Force -ErrorAction SilentlyContinue }
    }
}

Describe 'Queue order' {
    $now = [datetime]'2026-12-08T12:00:00'

    It 'puts a later high-priority job before an earlier low-priority one' {
        $order = Get-QueueOrder -Now $now -Tickets @(
            (New-Ticket 'low' 4 $now.AddMinutes(-30)),
            (New-Ticket 'high' 2 $now.AddMinutes(-5)))
        ($order | ForEach-Object { $_.job }) -join ',' | Should Be 'high,low'
    }
    It 'keeps arrival order among equal priorities' {
        $order = Get-QueueOrder -Now $now -Tickets @(
            (New-Ticket 'second' 3 $now.AddMinutes(-5)),
            (New-Ticket 'first' 3 $now.AddMinutes(-20)),
            (New-Ticket 'third' 3 $now.AddMinutes(-1)))
        ($order | ForEach-Object { $_.job }) -join ',' | Should Be 'first,second,third'
    }
    It 'breaks a tie at the same instant by ticket name' {
        $t = $now.AddMinutes(-3)
        $order = Get-QueueOrder -Now $now -Tickets @(
            (New-Ticket 'b' 3 $t '20261208-115700-0000000-200.json'),
            (New-Ticket 'a' 3 $t '20261208-115700-0000000-100.json'))
        ($order | ForEach-Object { $_.job }) -join ',' | Should Be 'a,b'
    }
    It 'moves a job up a level once it has waited two hours, ahead of newer jobs at that level' {
        $order = Get-QueueOrder -Now $now -Tickets @(
            (New-Ticket 'normal-new' 3 $now.AddMinutes(-10)),
            (New-Ticket 'low-old' 4 $now.AddHours(-2.1)))
        ($order | ForEach-Object { $_.job }) -join ',' | Should Be 'low-old,normal-new'
    }
    It 'doesn''t move a job up before two hours' {
        $order = Get-QueueOrder -Now $now -Tickets @(
            (New-Ticket 'normal-new' 3 $now.AddMinutes(-10)),
            (New-Ticket 'low-old' 4 $now.AddHours(-1.9)))
        ($order | ForEach-Object { $_.job }) -join ',' | Should Be 'normal-new,low-old'
    }
    It 'treats a ticket without a priority as Normal' {
        $old = [pscustomobject]@{ job = 'old'; stream = 'test'; since = $now.AddMinutes(-20).ToString('o'); file = 'x.json' }
        $order = Get-QueueOrder -Now $now -Tickets @((New-Ticket 'low' 4 $now.AddMinutes(-30)), $old)
        ($order | ForEach-Object { $_.job }) -join ',' | Should Be 'old,low'
    }
    It 'returns an empty list for no tickets' {
        (Get-QueueOrder -Tickets @()).Count | Should Be 0
    }
}

Describe 'Get-EffectivePriority' {
    $now = [datetime]'2026-12-08T12:00:00'
    It 'is the job''s own priority for under two hours' {
        Get-EffectivePriority -Priority 4 -Since $now.AddMinutes(-119) -Now $now | Should Be 4
    }
    It 'rises one level for every two hours' {
        Get-EffectivePriority -Priority 4 -Since $now.AddHours(-2) -Now $now | Should Be 3
        Get-EffectivePriority -Priority 5 -Since $now.AddHours(-5) -Now $now | Should Be 3
    }
    It 'never rises above Urgent' {
        Get-EffectivePriority -Priority 3 -Since $now.AddHours(-30) -Now $now | Should Be 1
    }
    It 'ignores a start time in the future (a clock change)' {
        Get-EffectivePriority -Priority 3 -Since $now.AddHours(3) -Now $now | Should Be 3
    }
}

Describe 'Format-QueueStatus' {
    $now = [datetime]'2026-12-08T12:00:00'
    It 'shows the running job and each waiting job with its priority, in run order' {
        $status = [pscustomobject]@{
            Running = [pscustomobject]@{ job = 'ky-win'; stream = 'ky-a'; priority = 2; since = $now.AddMinutes(-4).ToString('o'); log = 'C:\x.log' }
            Waiting = @((New-Ticket 'cf-linux' 4 $now.AddMinutes(-3)))
        }
        $lines = Format-QueueStatus $status -Now $now
        $lines[0] | Should Match '^Running: ky-win for ky-a, priority 2 High, since .*Log: C:\\x\.log$'
        $lines[1] | Should Match '^Waiting: cf-linux for test, priority 4 Low, since '
    }
    It 'says when waiting has raised a job''s priority' {
        $status = [pscustomobject]@{ Running = $null; Waiting = @((New-Ticket 'obs-linux' 5 $now.AddHours(-2.5))) }
        $lines = Format-QueueStatus $status -Now $now
        $lines[0] | Should Be 'Running: nothing'
        $lines[1] | Should Match 'priority 4 Low \(raised from 5 Someday after waiting\)'
    }
}

Describe 'Get-HeavyWork' {
    $processes = @(
        [pscustomobject]@{ Name = 'cl.exe'; ProcessId = 1; CommandLine = 'cl.exe /c a.cpp' }
        [pscustomobject]@{ Name = 'cl.exe'; ProcessId = 2; CommandLine = 'cl.exe /c b.cpp' }
        [pscustomobject]@{ Name = 'cl.exe'; ProcessId = 3; CommandLine = 'cl.exe /c c.cpp' }
        [pscustomobject]@{ Name = 'node.exe'; ProcessId = 4; CommandLine = '"C:\Program Files\nodejs\node.exe" "C:\ui\node_modules\@angular\cli\bin\ng.js" test --watch=false' }
        [pscustomobject]@{ Name = 'node.exe'; ProcessId = 5; CommandLine = '"C:\Program Files\nodejs\node.exe" "C:\ui\node_modules\@angular\cli\bin\ng.js" serve' }
        [pscustomobject]@{ Name = 'notepad.exe'; ProcessId = 6; CommandLine = 'notepad.exe' }
        [pscustomobject]@{ Name = 'knottyyoga_tests.exe'; ProcessId = 7; CommandLine = '.\knottyyoga_tests.exe' }
    )

    It 'counts compilers, test programs and Angular test runs, but not ng serve' {
        $found = Get-HeavyWork -Processes $processes -Containers @()
        @($found) -join '; ' | Should Be 'cl.exe x3; node (ng test); knottyyoga_tests.exe'
    }
    It 'counts build containers, but not Postgres or the GitLab runner' {
        $found = Get-HeavyWork -Processes @() -Containers @('gitlab-runner', 'knotty-postgres-docker', 'wq-ky-linux-master')
        @($found) -join '; ' | Should Be 'container wq-ky-linux-master'
    }
    It 'does not wait for the servers and Mailpit a slot or wst dev keeps up (6e.3, 6e.4), but does for wst dev builds' {
        $found = Get-HeavyWork -Processes @() -Containers @('mailpit-a', 'wst-server-ky-a', 'wst-scheduler-ky-a', 'wst-server-knottyyoga', 'wst-scratch-pg', 'wst-dev-knottyyoga-build')
        @($found) -join '; ' | Should Be 'container wst-dev-knottyyoga-build'
    }
    It 'finds nothing on a quiet machine' {
        @(Get-HeavyWork -Processes @($processes[5]) -Containers @('gitlab-runner')).Count | Should Be 0
    }
}

Describe 'Wait-QuietMachine' {
    It 'returns once the machine is quiet' {
        $script:calls = 0
        $probe = { $script:calls++; if ($script:calls -lt 3) { @{ Busy = @('cl.exe x12'); FreeGB = 20 } } else { @{ Busy = @(); FreeGB = 20 } } }
        Wait-QuietMachine -Probe $probe -PollSeconds 0.01
        $script:calls | Should Be 3
    }
    It 'waits for memory as well' {
        $script:calls = 0
        $probe = { $script:calls++; @{ Busy = @(); FreeGB = $(if ($script:calls -lt 2) { 4 } else { 12 }) } }
        Wait-QuietMachine -Probe $probe -PollSeconds 0.01 -MinFreeGB 10
        $script:calls | Should Be 2
    }
    It 'refuses with -NoWait, and says what is running' {
        { Wait-QuietMachine -NoWait -Probe { @{ Busy = @('cl.exe x12', 'container wq-ky-linux-master'); FreeGB = 3 } } } |
            Should Throw 'cl.exe x12; container wq-ky-linux-master; only 3.0 GB free, needs 10'
    }
    It 'gives up after the longest wait' {
        { Wait-QuietMachine -MaxWaitMinutes 0.001 -PollSeconds 0.05 -Probe { @{ Busy = @('ninja.exe'); FreeGB = 20 } } } |
            Should Throw 'Still busy: ninja.exe'
    }
}
