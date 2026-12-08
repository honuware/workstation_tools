# The queue: one job at a time, in arrival order; a killed job frees the lock; what counts as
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

function Start-QueuedJob($Queue, [string]$Name, [int]$Seconds) {
    $out = Join-Path $Queue.State "$Name.out"
    Start-Process powershell -PassThru -WindowStyle Hidden -RedirectStandardOutput $out -ArgumentList @(
        '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', "`"$helper`"", '-Name', $Name,
        '-LockName', $Queue.Lock, '-StateDir', "`"$($Queue.State)`"", '-Marks', "`"$($Queue.Marks)`"", '-Seconds', $Seconds)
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
