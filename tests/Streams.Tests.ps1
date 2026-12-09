# Project and repo notes, slot allocations, new_slot, checkout_item, release_item and
# migration reservations (plan 2.2), on scratch repos and a scratch vault.
$root = Split-Path -Parent $PSScriptRoot
Import-Module (Join-Path $root 'streams\Notes.psm1') -Force
Import-Module (Join-Path $root 'streams\WorkVault.psm1') -Force
Import-Module (Join-Path $root 'streams\Slots.psm1') -Force
Import-Module (Join-Path $root 'queue\GateJobs.psm1') -Force
. (Join-Path $PSScriptRoot 'helpers\ScratchWorld.ps1')

function New-RepoNote([string]$Name, [hashtable]$p) {
    [pscustomobject]@{ Name = $Name; Project = 'X'; ShortName = $p.short; Folder = "C:\x\$Name"; Remote = ''; MainBranch = 'master'
        GitAccess = 'commit'; Gates = ''; Slots = 2; ServerPort = $p.server; NgServePort = $p.ng; WalkthroughPort = $p.walk
        Database = $p.db; DatabasePrefix = $p.prefix; LinuxVolumes = @($p.volumes | Where-Object { $_ }); UiFolder = ''; Migrations = ''; Path = '' }
}

Describe 'Slot allocations (D1)' {
    $ky = New-RepoNote 'knottyyoga' @{ short = 'ky'; server = 18080; ng = 4200; walk = 4300; db = 'knottyyoga'; prefix = 'stream_ky'; volumes = @('knottyyoga-pinned', 'knottyyoga-codev') }
    $cf = New-RepoNote 'communityfinder' @{ short = 'cf'; server = 18081; ng = 4201; walk = 4301; db = 'communityfinder'; prefix = 'stream_cf'; volumes = @('communityfinder-pinned') }
    It 'gives slot a and b the plan''s ports, databases and volumes' {
        $a = Get-SlotAllocation -Repo $ky -Slot 'a' -DefaultVolumes (Get-DefaultVolume)
        $a.ServerPort | Should Be 18180
        $a.NgServePort | Should Be 4210
        $a.WalkthroughPort | Should Be 4310
        $a.Database | Should Be 'stream_ky_a'
        $a.Volumes['knottyyoga-pinned'] | Should Be 'knottyyoga-linux-build-pinned-a'
        $a.Folder | Should Match '\\ky\\a$'
        $b = Get-SlotAllocation -Repo $cf -Slot 'b' -DefaultVolumes (Get-DefaultVolume)
        $b.ServerPort | Should Be 18281
        $b.NgServePort | Should Be 4221
        $b.Database | Should Be 'stream_cf_b'
    }
    It 'gives your own checkout today''s values (slot 0)' {
        $o = Get-SlotAllocation -Repo $ky -Slot 0 -DefaultVolumes (Get-DefaultVolume)
        $o.ServerPort | Should Be 18080
        $o.Database | Should Be 'knottyyoga'
        $o.Volumes['knottyyoga-codev'] | Should Be 'knottyyoga-linux-build'
    }
    It 'finds every slot of every project unique: no problems for the real layout' {
        @(Test-RepoConfig -Repos @($ky, $cf) -DefaultVolumes (Get-DefaultVolume)).Count | Should Be 0
    }
    It 'refuses two repos whose slots would share a port' {
        $clash = New-RepoNote 'video' @{ short = 'vd'; server = 18180; prefix = 'stream_vd'; db = 'video' }
        $problems = Test-RepoConfig -Repos @($ky, $clash) -DefaultVolumes (Get-DefaultVolume)
        ($problems -join "`n") | Should Match 'port 18180 is both knottyyoga slot a''s and video \(your checkout\)''s'
    }
    It 'refuses a shared short name, and a database prefix D8 wouldn''t let streams drop' {
        $dup = New-RepoNote 'other' @{ short = 'ky'; server = 19000; prefix = 'scratch'; db = 'other' }
        $problems = (Test-RepoConfig -Repos @($ky, $dup)) -join "`n"
        $problems | Should Match "short_name 'ky' is also knottyyoga's"
        $problems | Should Match 'database_prefix must start with stream_'
    }
    It 'compares remotes however they are written' {
        Get-NormalRemote 'git@github.com:honuware/x.git' | Should Be (Get-NormalRemote 'https://github.com/honuware/x')
    }
}

Describe 'Repo notes checked against the repos' {
    $w = New-ScratchWorld (Join-Path $TestDrive 'w')
    It 'reads the scratch vault''s notes' {
        $repos = @(Get-RepoConfig)
        @($repos).Count | Should Be 2
        $ky = $repos | Where-Object { $_.Name -eq 'knottyyoga' }
        $ky.Project | Should Be 'Knotty Yoga'
        $ky.LinuxVolumes.Count | Should Be 2
        (Get-ProjectConfig | Where-Object { $_.Name -eq 'Knotty Yoga' }).Priority | Should Be 2
    }
    It 'reports nothing when the notes match the repos (remotes written two ways)' {
        @(Test-RepoConfig -Repos (Get-RepoConfig) -CheckGit).Count | Should Be 0
    }
    It 'reports a missing folder and a wrong remote, without acting on them' {
        $repos = @(Get-RepoConfig)
        $repos[0].Folder = Join-Path $TestDrive 'nowhere'
        $repos[1].Remote = 'https://github.example.invalid/someone/else.git'
        $problems = (Test-RepoConfig -Repos $repos -CheckGit) -join "`n"
        $problems | Should Match "doesn't exist"
        $problems | Should Match 'the note says remote https://github.example.invalid/someone/else.git'
    }
    It 'lets docker or npm warn on stderr under Stop, and fails them only on their exit code' {
        $ErrorActionPreference = 'Stop'
        try {
            (Invoke-ExternalCommand -Exe 'cmd' -ArgList @('/c', 'echo npm warn deprecated 1>&2 & echo done')) -join ' ' | Should Match 'done'
            { Invoke-ExternalCommand -Exe 'cmd' -ArgList @('/c', 'exit 2') } | Should Throw
        } finally { $ErrorActionPreference = 'Continue' }
    }
    It 'reports a folder that isn''t a git repository, even when errors stop the caller' {
        $repos = @(Get-RepoConfig)
        $plain = Join-Path $TestDrive 'not_git'
        New-Item -ItemType Directory -Force $plain | Out-Null
        $repos[0].Folder = $plain
        $ErrorActionPreference = 'Stop'
        $problems = (Test-RepoConfig -Repos $repos -CheckGit) -join "`n"
        $ErrorActionPreference = 'Continue'
        $problems | Should Match "isn't a git repository"
    }
    It 'reads the next migration number from the main branch' {
        Get-NextMigrationNumber -Repo ((Get-RepoConfig) | Where-Object { $_.Name -eq 'knottyyoga' }) | Should Be 23
    }
    Remove-ScratchWorld
}

Describe 'new_slot' {
    $w = New-ScratchWorld (Join-Path $TestDrive 'w')
    $script:Ran.Clear(); $script:Databases.Clear()
    It 'makes the worktree, database, volumes, npm install and an idle stream.json' {
        $done = New-Slot -Repo knottyyoga -Slot a -Runner $script:RecordingRunner
        $folder = Join-Path $w.Worktrees 'ky\a'
        Test-Path (Join-Path $folder 'README.md') | Should Be $true
        (& git -C $folder rev-parse --abbrev-ref HEAD) | Should Be 'HEAD'
        ($script:Ran -join "`n") | Should Match 'CREATE DATABASE stream_ky_a'
        ($script:Ran -join "`n") | Should Match 'docker volume create knottyyoga-linux-build-pinned-a'
        ($script:Ran -join "`n") | Should Match 'npm ci --no-audit --no-fund \(in .*\\ky\\a\\ui\)'
        $s = Get-Content (Join-Path $folder 'stream.json') -Raw | ConvertFrom-Json
        $s.slot | Should Be 'a'
        $s.item | Should BeNullOrEmpty
        $s.server.port | Should Be 18180
        $s.server.bindAddress | Should Be '127.0.0.1'
        $s.env.HONUWARE_DB_NAME | Should Be 'stream_ky_a'
        $s.env.HONUWARE_BIND_ADDRESS | Should Be '127.0.0.1'
        $s.ui.port | Should Be 4210
        $s.ui.walkthroughPort | Should Be 4310
        $s.linuxVolumes.'knottyyoga-codev' | Should Be 'knottyyoga-linux-build-a'
        @($done).Count | Should BeGreaterThan 4
    }
    It 'keeps stream.json out of git' {
        (& git -C (Join-Path $w.Worktrees 'ky\a') status --porcelain) | Should BeNullOrEmpty
    }
    It 'is safe to run again: nothing is made twice' {
        $script:Ran.Clear()
        $done = New-Slot -Repo knottyyoga -Slot a -Runner $script:RecordingRunner
        ($script:Ran -join "`n") | Should Not Match 'CREATE DATABASE'
        ($done -join "`n") | Should Match 'already there'
    }
    It 'gets the settings gate.ps1 reads' {
        $settings = Get-StreamSettings -StreamFile (Join-Path $w.Worktrees 'ky\a\stream.json')
        $settings.Repos['knottyyoga'] | Should Be (Join-Path $w.Worktrees 'ky\a')
        $settings.Volumes['knottyyoga-pinned'] | Should Be 'knottyyoga-linux-build-pinned-a'
        $settings.Priority | Should Be 3
    }
    Remove-ScratchWorld
}

Describe 'checkout_item and release_item' {
    $w = New-ScratchWorld (Join-Path $TestDrive 'w')
    New-ScratchItem -World $w.Root -Name 'Beta 13.2' -Priority ''
    New-ScratchItem -World $w.Root -Name 'Beta 13.3' -Priority '1 Urgent' -Extra @{ needs_migration = 'true' }
    $script:Databases.Clear()
    It 'puts an item in the first free slot on a new branch from master, with its project''s priority' {
        $r = Enter-SlotItem -Item 'Beta 13.2' -Runner $script:RecordingRunner
        $r.Slot | Should Be 'a'
        $r.Branch | Should Be 'claude/ky/beta-13.2'
        $r.Base | Should Be 'master'
        (& git -C (Join-Path $w.Worktrees 'ky\a') rev-parse --abbrev-ref HEAD) | Should Be 'claude/ky/beta-13.2'
        $item = @(Get-WorkItem -Name 'Beta 13.2')[0]
        $item.Slot | Should Be 'a'
        $item.Branch | Should Be 'claude/ky/beta-13.2'
        $item.BaseCommit | Should Match '^[0-9a-f]{40}$'
        $s = Get-Content (Join-Path $w.Worktrees 'ky\a\stream.json') -Raw | ConvertFrom-Json
        $s.item | Should Be 'Beta 13.2'
        $s.priority | Should Be 2
        $s.project | Should Be 'ky'
    }
    It 'puts the next item in slot b, with its own priority and a reserved migration number' {
        $r = Enter-SlotItem -Item 'Beta 13.3' -Runner $script:RecordingRunner
        $r.Slot | Should Be 'b'
        @(Get-WorkItem -Name 'Beta 13.3')[0].Migration | Should Be '0023'
        (Get-Content (Join-Path $w.Worktrees 'ky\b\stream.json') -Raw | ConvertFrom-Json).priority | Should Be 1
    }
    It 'refuses a third item when both slots hold one, and leaves nothing claimed' {
        New-ScratchItem -World $w.Root -Name 'Beta 14' -Priority ''
        { Enter-SlotItem -Item 'Beta 14' -Runner $script:RecordingRunner } | Should Throw 'No free slot'
        @(Get-WorkItem -Name 'Beta 14')[0].Slot | Should BeNullOrEmpty
    }
    It 'refuses to switch a slot whose worktree has uncommitted work, and gives the slot back' {
        $folder = Join-Path $w.Worktrees 'ky\a'
        Exit-SlotItem -Item 'Beta 13.2' | Out-Null
        Add-Content (Join-Path $folder 'README.md') 'edit'
        { Enter-SlotItem -Item 'Beta 14' -Slot a -Runner $script:RecordingRunner } | Should Throw 'uncommitted changes'
        @(Get-FreeSlot) -contains 'a' | Should Be $true
        & git -C $folder checkout -- README.md
    }
    It 'releasing leaves the branch, detaches the worktree, frees the slot and idles stream.json' {
        $before = @(Get-FreeSlot)
        Exit-SlotItem -Item 'Beta 13.3' | Out-Null
        @(Get-FreeSlot) -contains 'b' | Should Be $true
        (& git -C $w.Ky branch --list 'claude/ky/beta-13.3') | Should Match 'beta-13.3'
        (& git -C (Join-Path $w.Worktrees 'ky\b') rev-parse --abbrev-ref HEAD) | Should Be 'HEAD'
        (Get-Content (Join-Path $w.Worktrees 'ky\b\stream.json') -Raw | ConvertFrom-Json).item | Should BeNullOrEmpty
        @(Get-WorkItem -Name 'Beta 13.3')[0].Slot | Should BeNullOrEmpty
    }
    It 'checks an existing branch out again, keeping its recorded base' {
        $base = @(Get-WorkItem -Name 'Beta 13.2')[0].BaseCommit
        $r = Enter-SlotItem -Item 'Beta 13.2' -Slot b -Runner $script:RecordingRunner
        $r.Branch | Should Be 'claude/ky/beta-13.2'
        @(Get-WorkItem -Name 'Beta 13.2')[0].BaseCommit | Should Be $base
        Exit-SlotItem -Item 'Beta 13.2' | Out-Null
    }
    It 'refuses to delete a branch that hasn''t merged' {
        Enter-SlotItem -Item 'Beta 13.3' -Slot a -Runner $script:RecordingRunner | Out-Null
        Add-ScratchCommit (Join-Path $w.Worktrees 'ky\a') 'feature.txt' 'x' | Out-Null
        { Exit-SlotItem -Item 'Beta 13.3' -DeleteBranch } | Should Throw "hasn't merged"
        @(Get-WorkItem -Name 'Beta 13.3')[0].Slot | Should Be 'a'
        Exit-SlotItem -Item 'Beta 13.3' | Out-Null
    }
    Remove-ScratchWorld
}

Describe 'Stacked and cross-repo checkouts' {
    $w = New-ScratchWorld (Join-Path $TestDrive 'w')
    New-ScratchItem -World $w.Root -Name 'A' -Priority ''
    New-ScratchItem -World $w.Root -Name 'B' -DependsOn @('A') -Priority ''
    New-ScratchItem -World $w.Root -Name 'H' -Repo 'server_components' -Project 'honuware' -Priority ''
    New-ScratchItem -World $w.Root -Name 'K' -DependsOn @('H') -Priority ''
    It 'starts B from A''s branch, not master (D15)' {
        Enter-SlotItem -Item 'A' -Slot a -Runner $script:RecordingRunner | Out-Null
        $tip = Add-ScratchCommit (Join-Path $w.Worktrees 'ky\a') 'a.txt' 'a'
        Exit-SlotItem -Item 'A' | Out-Null
        $r = Enter-SlotItem -Item 'B' -Slot b -Runner $script:RecordingRunner
        $r.Base | Should Be 'claude/ky/a'
        @(Get-WorkItem -Name 'B')[0].BaseCommit | Should Be $tip
        Test-Path (Join-Path $w.Worktrees 'ky\b\a.txt') | Should Be $true
        Exit-SlotItem -Item 'B' | Out-Null
    }
    It 'builds an app item against its unmerged honuware item''s branch, in the same slot (co-dev)' {
        Enter-SlotItem -Item 'H' -Slot a -Runner $script:RecordingRunner | Out-Null
        Add-ScratchCommit (Join-Path $w.Worktrees 'hw\a') 'h.txt' 'h' | Out-Null
        Exit-SlotItem -Item 'H' | Out-Null
        Enter-SlotItem -Item 'K' -Slot b -Runner $script:RecordingRunner | Out-Null
        $s = Get-Content (Join-Path $w.Worktrees 'ky\b\stream.json') -Raw | ConvertFrom-Json
        $s.honuwareCoDev | Should Be $true
        $s.repos.server_components | Should Be (Join-Path $w.Worktrees 'hw\b')
        Test-Path (Join-Path $w.Worktrees 'hw\b\h.txt') | Should Be $true
        (Get-Content (Join-Path $w.Worktrees 'hw\b\stream.json') -Raw | ConvertFrom-Json).item | Should Be 'K'
        $settings = Get-StreamSettings -StreamFile (Join-Path $w.Worktrees 'ky\b\stream.json')
        $job = Get-GateJob -Gate 'ky-linux' -Settings $settings -ToolsDir $root
        $job.Script | Should Match ([regex]::Escape(((Join-Path $w.Worktrees 'hw\b') -replace '\\', '/') + ':/honuware'))
        Exit-SlotItem -Item 'K' | Out-Null
    }
    Remove-ScratchWorld
}

Describe 'Migration reservations' {
    $env:WORKSTATION_TOOLS_STATE = Join-Path $TestDrive 'state'
    $env:WORKSTATION_STREAM_LOCK = 'Local\WorkstationToolsStreamsTest_' + [guid]::NewGuid().ToString('N')
    It 'gives two items two numbers, in the order they ask (stack order)' {
        Request-MigrationNumber -Repo knottyyoga -Item A -Floor 23 | Should Be 23
        Request-MigrationNumber -Repo knottyyoga -Item B -Floor 23 | Should Be 24
    }
    It 'gives the same item the same number again' {
        Request-MigrationNumber -Repo knottyyoga -Item A -Floor 23 | Should Be 23
    }
    It 'frees a dropped item''s number for the next item' {
        Remove-MigrationReservation -Repo knottyyoga -Item A
        Request-MigrationNumber -Repo knottyyoga -Item C -Floor 23 | Should Be 23
    }
    It 'keeps repos apart' {
        Request-MigrationNumber -Repo server_components -Item H -Floor 7 | Should Be 7
    }
    It 'keeps a merged number taken, and forgets it once the main branch is past it' {
        Complete-MigrationReservation -Repo knottyyoga -Item C
        Request-MigrationNumber -Repo knottyyoga -Item D -Floor 23 | Should Be 25
        Complete-MigrationReservation -Repo knottyyoga -Item B -Floor 25
        (Get-MigrationReservation)['knottyyoga'].Contains('0023') | Should Be $false
    }
    It 'never hands out one number twice when items ask at the same time' {
        $module = Join-Path $root 'streams\Slots.psm1'
        $jobs = 1..4 | ForEach-Object {
            Start-Job -ArgumentList $module, $env:WORKSTATION_TOOLS_STATE, $env:WORKSTATION_STREAM_LOCK, $_ -ScriptBlock {
                param($m, $state, $lock, $n)
                $env:WORKSTATION_TOOLS_STATE = $state; $env:WORKSTATION_STREAM_LOCK = $lock
                Import-Module $m
                Request-MigrationNumber -Repo communityfinder -Item "P$n" -Floor 2
            }
        }
        $numbers = $jobs | Wait-Job | Receive-Job
        $jobs | Remove-Job
        (@($numbers | Sort-Object -Unique)).Count | Should Be 4
    }
    Remove-ScratchWorld
}
