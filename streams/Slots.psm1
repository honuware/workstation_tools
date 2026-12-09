# Slots (plan D1, 2.2): the long-lived worktrees streams work in, and putting work items in
# them.
#
# A slot is a letter (a, b: two streams at once, OQ-7). Slot a has a worktree per repo it
# has needed, C:\Users\mason\wt\<repo short name>\a, each with its own build tree, Linux
# volumes, ports and walkthrough database (from the repo note, D16). A work item is checked
# out into a free slot on its branch, and released from it again, leaving the branch.
#
# State, under a system-wide lock: <state>\streams\slots.json (which item each slot holds)
# and reservations.json (migration numbers per work item). <state> is
# %LOCALAPPDATA%\workstation_tools unless WORKSTATION_TOOLS_STATE says otherwise.
Set-StrictMode -Version 2.0
Import-Module (Join-Path $PSScriptRoot 'Notes.psm1')
Import-Module (Join-Path $PSScriptRoot 'WorkVault.psm1')
Import-Module (Join-Path $PSScriptRoot '..\queue\GateJobs.psm1')

$script:DefaultLockName = 'Global\WorkstationToolsStreams'
$script:PostgresContainer = 'knotty-postgres-docker'
$script:Utf8NoBom = New-Object System.Text.UTF8Encoding($false)

function Get-StreamLockName { if ($env:WORKSTATION_STREAM_LOCK) { $env:WORKSTATION_STREAM_LOCK } else { $script:DefaultLockName } }

function Invoke-WithStreamLock {
    <# Runs -Script holding the streams lock (slots.json, reservations.json). #>
    param([Parameter(Mandatory = $true)][scriptblock]$Script)
    $mutex = New-Object System.Threading.Mutex($false, (Get-StreamLockName))
    $held = $false
    try {
        try { $held = $mutex.WaitOne([TimeSpan]::FromMinutes(5)) } catch [System.Threading.AbandonedMutexException] { $held = $true }
        if (-not $held) { throw 'Timed out after 5 minutes waiting for the streams lock.' }
        & $Script
    } finally {
        if ($held) { $mutex.ReleaseMutex() }
        $mutex.Dispose()
    }
}

function Get-StreamsStateDir {
    $dir = Join-Path (Get-ToolsStateDir) 'streams'
    if (-not (Test-Path $dir)) { New-Item -ItemType Directory -Force $dir | Out-Null }
    $dir
}

function Read-JsonState([string]$Name) {
    $path = Join-Path (Get-StreamsStateDir) $Name
    if (-not (Test-Path $path)) { return [ordered]@{} }
    $obj = [IO.File]::ReadAllText($path) | ConvertFrom-Json
    ConvertTo-Dictionary $obj
}

function ConvertTo-Dictionary($Object) {
    if ($null -eq $Object) { return $null }
    if ($Object -is [System.Management.Automation.PSCustomObject]) {
        $d = [ordered]@{}
        foreach ($p in $Object.PSObject.Properties) { $d[$p.Name] = ConvertTo-Dictionary $p.Value }
        return $d
    }
    if ($Object -is [array]) { return , @($Object | ForEach-Object { ConvertTo-Dictionary $_ }) }
    $Object
}

function Write-JsonState([string]$Name, $Value) {
    $path = Join-Path (Get-StreamsStateDir) $Name
    [IO.File]::WriteAllText("$path.partial", ($Value | ConvertTo-Json -Depth 8), $script:Utf8NoBom)
    Move-Item -LiteralPath "$path.partial" -Destination $path -Force
}

function Invoke-Git {
    <# Invoke-Git <folder> <git args>: git -C <folder> ...; throws with git's own message on
       failure. Returns stdout lines. No param block on purpose: with one, PowerShell takes
       git's flags as its own parameters (-D as -Debug, -f as -Folder). #>
    $Folder = [string]$args[0]
    $GitArgs = @($args | Select-Object -Skip 1 | ForEach-Object { [string]$_ })
    if (-not $Folder) { throw 'Invoke-Git needs a folder.' }
    $saved = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    $out = & git -C $Folder @GitArgs 2>&1
    $ErrorActionPreference = $saved
    if ($LASTEXITCODE -ne 0) { throw "git $($GitArgs -join ' ') in ${Folder}: $(($out | Out-String).Trim())" }
    @($out | ForEach-Object { [string]$_ })
}

function Get-RepoByName([AllowEmptyCollection()]$Repos, [string]$Name) {
    $r = @($Repos | Where-Object { $_.Name -eq $Name -or $_.ShortName -eq $Name })
    if (-not $r.Count) { throw "No repo note for '$Name'." }
    $r[0]
}

# ---------------------------------------------------------------- stream.json

function New-StreamSetting {
    <# What a slot's stream.json holds for one repo's worktree: the slot's folders, volumes,
       ports, database and environment, and the work item in it (none when idle). gate.ps1
       reads the first half (GateJobs.psm1); the repos' own tools read server, ui and env (2.3). #>
    param(
        [Parameter(Mandatory = $true)][string]$Slot,
        [Parameter(Mandatory = $true)]$Repo,                  # the worktree's repo
        [Parameter(Mandatory = $true)][AllowEmptyCollection()]$SlotRepos,   # every repo with a worktree in use by the item
        [string]$Item, [string]$Branch, [int]$Priority = 3, [string]$Project,
        [switch]$HonuwareCoDev, [int]$Cpus = 12
    )
    $defaults = Get-DefaultVolume
    $repos = [ordered]@{}
    $volumes = [ordered]@{}
    foreach ($r in @($SlotRepos) + @($Repo)) {
        $a = Get-SlotAllocation -Repo $r -Slot $Slot -DefaultVolumes $defaults
        $repos[$r.Name] = $a.Folder
        foreach ($k in $a.Volumes.Keys) { $volumes[$k] = $a.Volumes[$k] }
    }
    $mine = Get-SlotAllocation -Repo $Repo -Slot $Slot -DefaultVolumes $defaults
    $s = [ordered]@{
        name          = $(if ($Item) { "$Slot-" + (($Item.ToLower() -replace '[^a-z0-9]+', '-').Trim('-')) } else { $Slot })
        slot          = $Slot
        repo          = $Repo.Name
        project       = $Project
        item          = $Item
        branch        = $Branch
        priority      = $Priority
        repos         = $repos
        honuwareCoDev = [bool]$HonuwareCoDev
        linuxVolumes  = $volumes
        cpus          = $Cpus
    }
    if ($mine.ServerPort) {
        $s.server = [ordered]@{ port = $mine.ServerPort; bindAddress = '127.0.0.1'; database = $mine.Database }
        $s.env = [ordered]@{ PORT = [string]$mine.ServerPort; HONUWARE_BIND_ADDRESS = '127.0.0.1'; HONUWARE_DB_NAME = $mine.Database }
    }
    if ($mine.NgServePort) { $s.ui = [ordered]@{ port = $mine.NgServePort; walkthroughPort = $mine.WalkthroughPort } }
    $s
}

function Write-StreamFile([string]$Folder, $Setting) {
    [IO.File]::WriteAllText((Join-Path $Folder 'stream.json'), ($Setting | ConvertTo-Json -Depth 6), $script:Utf8NoBom)
}

# ---------------------------------------------------------------- new_slot

function Get-NewSlotStep {
    <# What making -Repo's worktree in -Slot takes, as steps a runner carries out (each
       is skipped when already done, so running new_slot again is safe). #>
    param([Parameter(Mandatory = $true)]$Repo, [Parameter(Mandatory = $true)][string]$Slot)
    $a = Get-SlotAllocation -Repo $Repo -Slot $Slot -DefaultVolumes (Get-DefaultVolume)
    $steps = @()
    $steps += [pscustomobject]@{ Kind = 'worktree'; What = "worktree $($a.Folder) ($($Repo.Name), detached at $($Repo.MainBranch))"; Folder = $a.Folder }
    $steps += [pscustomobject]@{ Kind = 'exclude'; What = 'stream.json kept out of git (info/exclude)'; Folder = $a.Folder }
    if ($a.Database) {
        $steps += [pscustomobject]@{ Kind = 'database'; What = "database $($a.Database)"; Database = $a.Database }
    }
    foreach ($v in $a.Volumes.Values) { $steps += [pscustomobject]@{ Kind = 'volume'; What = "Docker volume $v"; Volume = $v } }
    if ($Repo.UiFolder) {
        $steps += [pscustomobject]@{ Kind = 'npm'; What = "npm ci in $($Repo.UiFolder)"; Folder = (Join-Path $a.Folder $Repo.UiFolder) }
    }
    $steps += [pscustomobject]@{ Kind = 'stream'; What = 'stream.json (idle)'; Folder = $a.Folder }
    $steps
}

function Invoke-ExternalCommand {
    <# The default runner for steps outside git: docker and npm. Tests replace it. #>
    param([string]$Exe, [string[]]$ArgList, [string]$WorkingDirectory)
    $old = Get-Location
    # Warnings on stderr (npm's deprecations) must not stop a caller running under Stop; the
    # exit code decides.
    $ErrorActionPreference = 'Continue'
    if ($Exe -eq 'npm') { $Exe = 'npm.cmd' }
    try {
        if ($WorkingDirectory) { Set-Location $WorkingDirectory }
        $out = & $Exe @ArgList 2>&1
        if ($LASTEXITCODE -ne 0) { throw "$Exe $($ArgList -join ' '): $(($out | Out-String).Trim())" }
        @($out | ForEach-Object { [string]$_ })
    } finally { Set-Location $old }
}

function New-Slot {
    <# new_slot: makes -Repo's worktree in -Slot, its database and volumes, installs the UI's
       packages, and writes an idle stream.json. Once per slot; safe to run again. #>
    param(
        [Parameter(Mandatory = $true)][string]$Repo, [Parameter(Mandatory = $true)][string]$Slot,
        [string]$Vault = (Get-WorkVaultPath), [scriptblock]$Runner = ${function:Invoke-ExternalCommand}
    )
    $repos = @(Get-RepoConfig -Vault $Vault)
    $r = Get-RepoByName $repos $Repo
    $problems = @(Test-RepoConfig -Repos $repos -CheckGit -DefaultVolumes (Get-DefaultVolume) | Where-Object { $_ -like "$($r.Name):*" -or $_ -match 'both' })
    if ($problems.Count) { throw "Not making a slot while the repo notes have problems:`n  $($problems -join "`n  ")" }
    $done = @()
    foreach ($step in @(Get-NewSlotStep -Repo $r -Slot $Slot)) {
        switch ($step.Kind) {
            'worktree' {
                if (Test-Path (Join-Path $step.Folder '.git')) { $done += "$($step.What): already there"; continue }
                New-Item -ItemType Directory -Force (Split-Path $step.Folder) | Out-Null
                Invoke-Git $r.Folder worktree add --detach $step.Folder $r.MainBranch | Out-Null
                $done += $step.What
            }
            'exclude' {
                $common = @(Invoke-Git $step.Folder rev-parse --git-common-dir)[0]
                if (-not [IO.Path]::IsPathRooted($common)) { $common = Join-Path $step.Folder $common }
                $exclude = Join-Path $common 'info\exclude'
                New-Item -ItemType Directory -Force (Split-Path $exclude) | Out-Null
                $existing = $(if (Test-Path $exclude) { [IO.File]::ReadAllLines($exclude) } else { @() })
                if ($existing -notcontains '/stream.json') { Add-Content -Path $exclude -Value '/stream.json' -Encoding ASCII; $done += $step.What }
            }
            'database' {
                $exists = & $Runner 'docker' @('exec', $script:PostgresContainer, 'psql', '-U', 'docker', '-d', 'postgres', '-tAc',
                    "SELECT 1 FROM pg_database WHERE datname='$($step.Database)'") $null
                if (($exists -join '').Trim() -ne '1') {
                    & $Runner 'docker' @('exec', $script:PostgresContainer, 'psql', '-U', 'docker', '-d', 'postgres', '-c', "CREATE DATABASE $($step.Database)") $null | Out-Null
                    $done += $step.What
                }
            }
            'volume' { & $Runner 'docker' @('volume', 'create', $step.Volume) $null | Out-Null; $done += $step.What }
            'npm' {
                if (Test-Path (Join-Path $step.Folder 'package-lock.json')) {
                    & $Runner 'npm' @('ci', '--no-audit', '--no-fund') $step.Folder | Out-Null
                    $done += $step.What
                }
            }
            'stream' {
                if (-not (Test-Path (Join-Path $step.Folder 'stream.json'))) {
                    Write-StreamFile $step.Folder (New-StreamSetting -Slot $Slot -Repo $r -SlotRepos @())
                    $done += $step.What
                }
            }
        }
    }
    $done
}

# ---------------------------------------------------------------- migration reservations

function Get-MigrationReservation {
    <# Every reservation: repo -> number -> item. #>
    Read-JsonState 'reservations.json'
}

function Request-MigrationNumber {
    <# Reserves a migration number for -Item in -Repo: the lowest one at or above the repo's
       next free number on its main branch that no other item holds. The same item asking
       again gets the same number. #>
    param([Parameter(Mandatory = $true)][string]$Repo, [Parameter(Mandatory = $true)][string]$Item,
          [Parameter(Mandatory = $true)][int]$Floor)
    $result = $null
    Invoke-WithStreamLock {
        $all = Read-JsonState 'reservations.json'
        if (-not $all.Contains($Repo)) { $all[$Repo] = [ordered]@{} }
        $mine = $all[$Repo]
        foreach ($k in @($mine.Keys)) {
            if ($mine[$k].item -eq $Item) { $script:reserved = [int]$k; return }
        }
        $n = $Floor
        while ($mine.Contains(('{0:D4}' -f $n))) { $n++ }
        $mine[('{0:D4}' -f $n)] = [ordered]@{ item = $Item; state = 'reserved'; at = (Get-Date).ToString('s') }
        Write-JsonState 'reservations.json' $all
        $script:reserved = $n
    }
    $result = $script:reserved
    $result
}

function Remove-MigrationReservation {
    <# Frees -Item's number in -Repo (the item was dropped). #>
    param([Parameter(Mandatory = $true)][string]$Repo, [Parameter(Mandatory = $true)][string]$Item)
    Invoke-WithStreamLock {
        $all = Read-JsonState 'reservations.json'
        if ($all.Contains($Repo)) {
            foreach ($k in @($all[$Repo].Keys)) { if ($all[$Repo][$k].item -eq $Item) { $all[$Repo].Remove($k) } }
            Write-JsonState 'reservations.json' $all
        }
    }
}

function Complete-MigrationReservation {
    <# Marks -Item's number in -Repo permanent (its item merged). Numbers below -Floor (now on
       the main branch itself) are forgotten. #>
    param([Parameter(Mandatory = $true)][string]$Repo, [Parameter(Mandatory = $true)][string]$Item, [int]$Floor = 0)
    Invoke-WithStreamLock {
        $all = Read-JsonState 'reservations.json'
        if ($all.Contains($Repo)) {
            foreach ($k in @($all[$Repo].Keys)) {
                if ($all[$Repo][$k].item -eq $Item) { $all[$Repo][$k].state = 'merged' }
                if ([int]$k -lt $Floor) { $all[$Repo].Remove($k) }
            }
            Write-JsonState 'reservations.json' $all
        }
    }
}

# ---------------------------------------------------------------- checkout_item / release_item

function Get-SlotState { Read-JsonState 'slots.json' }

function Get-FreeSlot {
    <# The slots not holding an item, in order, out of -Count (two streams, OQ-7). #>
    param([int]$Count = 2)
    $state = Get-SlotState
    @(1..$Count | ForEach-Object { Get-SlotLetter $_ } | Where-Object { -not $state.Contains($_) -or -not $state[$_] })
}

function Get-ItemBranchName {
    param([Parameter(Mandatory = $true)]$Item, [AllowEmptyCollection()]$Projects = @())
    if ($Item.Branch) { return $Item.Branch }
    $p = @($Projects | Where-Object { $_.Name -eq $Item.Project })
    $short = $(if ($p.Count -and $p[0].ShortName) { $p[0].ShortName } else { 'work' })
    "claude/$short/" + (($Item.Name.ToLower() -replace '[^a-z0-9.]+', '-').Trim('-'))
}

function Test-BranchExists([string]$Folder, [string]$Branch) {
    $ErrorActionPreference = 'Continue'   # git's stderr must not stop a caller running under Stop
    & git -C $Folder rev-parse --verify --quiet "refs/heads/$Branch" 2>$null | Out-Null
    $LASTEXITCODE -eq 0
}

function Test-BranchMerged([string]$Folder, [string]$Branch, [string]$Into) {
    $ErrorActionPreference = 'Continue'
    & git -C $Folder merge-base --is-ancestor $Branch $Into 2>$null
    $LASTEXITCODE -eq 0
}

function Get-ItemBase {
    <# What -Item's branch starts from (D15): the branch of the item it depends on in the same
       repo, if that hasn't merged, else the repo's main branch. #>
    param([Parameter(Mandatory = $true)]$Item, [Parameter(Mandatory = $true)][AllowEmptyCollection()]$Items, [Parameter(Mandatory = $true)]$Repo)
    $bases = @()
    foreach ($d in $Item.DependsOn) {
        $dep = @($Items | Where-Object { $_.Name -eq $d })
        if (-not $dep.Count) { throw "$($Item.Name) depends on '$d', which isn't a work item." }
        $dep = $dep[0]
        if ($dep.Repo -ne $Repo.Name -or -not $dep.Branch) { continue }
        if ($dep.State -eq 'Completed' -or $dep.Status -eq 'completed' -or -not (Test-BranchExists $Repo.Folder $dep.Branch) -or
            (Test-BranchMerged $Repo.Folder $dep.Branch $Repo.MainBranch)) { continue }
        $bases += $dep.Branch
    }
    if ($bases.Count -gt 1) { throw "$($Item.Name) would build on two unmerged branches ($($bases -join ', ')); make one depend on the other." }
    $(if ($bases.Count) { $bases[0] } else { $Repo.MainBranch })
}

function Get-HonuwareBase {
    <# The honuware branch an app item builds against (co-dev): an unmerged server_components
       item it depends on, directly or through others. $null for the pin. #>
    param([Parameter(Mandatory = $true)]$Item, [Parameter(Mandatory = $true)][AllowEmptyCollection()]$Items, [AllowNull()]$Honuware)
    if (-not $Honuware) { return $null }
    $seen = @{}
    $queue = New-Object System.Collections.Queue
    foreach ($d in $Item.DependsOn) { $queue.Enqueue($d) }
    while ($queue.Count) {
        $name = $queue.Dequeue()
        if ($seen.ContainsKey($name)) { continue }
        $seen[$name] = $true
        $dep = @($Items | Where-Object { $_.Name -eq $name })
        if (-not $dep.Count) { continue }
        if ($dep[0].Repo -eq $Honuware.Name -and $dep[0].Branch -and $dep[0].State -ne 'Completed' -and $dep[0].Status -ne 'completed' -and
            (Test-BranchExists $Honuware.Folder $dep[0].Branch) -and
            -not (Test-BranchMerged $Honuware.Folder $dep[0].Branch $Honuware.MainBranch)) { return $dep[0].Branch }
        foreach ($d in $dep[0].DependsOn) { $queue.Enqueue($d) }
    }
    $null
}

function Enter-SlotItem {
    <# checkout_item: puts -Item's branch in -Slot (a free one if not given), from its base
       (D15) when the branch is new. Records the slot, branch and base in the item note,
       reserves a migration number if the item needs one, and writes the item's priority into
       the slot's stream.json for gate.ps1 (1.4). Returns what it did. #>
    param(
        [Parameter(Mandatory = $true)][string]$Item, [string]$Slot,
        [string]$Vault = (Get-WorkVaultPath), [int]$SlotCount = 2,
        [scriptblock]$Runner = ${function:Invoke-ExternalCommand}
    )
    $items = @(Get-WorkItem -Vault $Vault)
    $it = @($items | Where-Object { $_.Name -eq $Item })
    if (-not $it.Count) { throw "No work item called '$Item' in $Vault." }
    $it = $it[0]
    $repos = @(Get-RepoConfig -Vault $Vault)
    $projects = @(Get-ProjectConfig -Vault $Vault)
    if (-not $it.Repo) { throw "$Item has no repo." }
    $repo = Get-RepoByName $repos $it.Repo
    $honuware = @($repos | Where-Object { $_.Name -eq 'server_components' })
    $honuware = $(if ($honuware.Count) { $honuware[0] } else { $null })

    $claimed = $null
    Invoke-WithStreamLock {
        $state = Read-JsonState 'slots.json'
        foreach ($k in $state.Keys) {
            if ($state[$k] -and $state[$k].item -eq $Item) { throw "$Item is already in slot $k." }
        }
        $want = $Slot
        if (-not $want) {
            $free = @(1..$SlotCount | ForEach-Object { Get-SlotLetter $_ } | Where-Object { -not $state.Contains($_) -or -not $state[$_] })
            if (-not $free.Count) { throw "No free slot for $Item (all $SlotCount hold work items)." }
            $want = $free[0]
        } elseif ($state.Contains($want) -and $state[$want]) {
            throw "Slot $want already holds $($state[$want].item)."
        }
        $state[$want] = [ordered]@{ item = $Item; since = (Get-Date).ToString('s'); repos = @() }
        Write-JsonState 'slots.json' $state
        $script:claimedSlot = $want
    }
    $claimed = $script:claimedSlot

    try {
        $done = @()
        $branch = Get-ItemBranchName -Item $it -Projects $projects
        $base = $(if ($it.Base) { $it.Base } else { Get-ItemBase -Item $it -Items $items -Repo $repo })
        $hwBranch = $(if ($repo.Name -ne 'server_components') { Get-HonuwareBase -Item $it -Items $items -Honuware $honuware } else { $null })

        $slotRepos = @($repo)
        if ($hwBranch) { $slotRepos += $honuware }
        foreach ($r in $slotRepos) {
            $folder = (Get-SlotAllocation -Repo $r -Slot $claimed).Folder
            if (-not (Test-Path (Join-Path $folder '.git'))) { $done += New-Slot -Repo $r.Name -Slot $claimed -Vault $Vault -Runner $Runner }
            $dirty = @(Invoke-Git $folder status --porcelain --untracked-files=no)
            if ($dirty.Count) { throw "Slot $claimed's $($r.Name) worktree has uncommitted changes; not switching it to $Item." }
        }
        $folder = (Get-SlotAllocation -Repo $repo -Slot $claimed).Folder
        & git -C $folder rev-parse --verify --quiet "refs/heads/$branch" 2>$null | Out-Null
        $baseCommit = $it.BaseCommit
        if ($LASTEXITCODE -eq 0) {
            Invoke-Git $folder checkout $branch | Out-Null
            $done += "checked out $branch in $folder"
        } else {
            $baseCommit = @(Invoke-Git $folder rev-parse $base)[0]
            Invoke-Git $folder checkout -b $branch $base | Out-Null
            $done += "made $branch from $base ($($baseCommit.Substring(0, 7))) in $folder"
        }
        if ($hwBranch) {
            $hwFolder = (Get-SlotAllocation -Repo $honuware -Slot $claimed).Folder
            Invoke-Git $hwFolder checkout --detach $hwBranch | Out-Null
            $done += "honuware worktree $hwFolder at $hwBranch (co-dev)"
        }

        $values = [ordered]@{ slot = $claimed; branch = $branch; base = $base }
        if ($baseCommit) { $values.base_commit = $baseCommit }
        if ($it.Properties.Contains('needs_migration') -and ([string]$it.Properties['needs_migration']) -match '^(true|yes)$' -and -not $it.Migration) {
            $n = Request-MigrationNumber -Repo $repo.Name -Item $Item -Floor (Get-NextMigrationNumber -Repo $repo)
            $values.migration = '{0:D4}' -f $n
            $done += "migration $($values.migration) reserved"
        }
        Set-NoteProperty -Path $it.Path -Values $values

        $priority = Get-ItemPriority -Item $it -Projects $projects
        $project = @($projects | Where-Object { $_.Name -eq $it.Project })
        $projectShort = $(if ($project.Count) { $project[0].ShortName } else { '' })
        foreach ($r in $slotRepos) {
            $setting = New-StreamSetting -Slot $claimed -Repo $r -SlotRepos $slotRepos -Item $Item -Branch $branch -Priority $priority `
                -Project $projectShort -HonuwareCoDev:([bool]$hwBranch)
            Write-StreamFile (Get-SlotAllocation -Repo $r -Slot $claimed).Folder $setting
        }
        Invoke-WithStreamLock {
            $state = Read-JsonState 'slots.json'
            $state[$claimed].repos = @($slotRepos | ForEach-Object { $_.Name })
            $state[$claimed].branch = $branch
            Write-JsonState 'slots.json' $state
        }
        [pscustomobject]@{ Slot = $claimed; Branch = $branch; Base = $base; Folder = $folder; Done = $done }
    } catch {
        # Give the slot back: nothing half-checked-out stays claimed.
        Invoke-WithStreamLock {
            $state = Read-JsonState 'slots.json'
            if ($state.Contains($claimed) -and $state[$claimed] -and $state[$claimed].item -eq $Item) { $state[$claimed] = $null }
            Write-JsonState 'slots.json' $state
        }
        throw
    }
}

function Exit-SlotItem {
    <# release_item: takes -Item out of its slot. Each worktree goes back to a detached HEAD
       (so the branch can be checked out elsewhere) with an idle stream.json; the branch is
       kept. -DeleteBranch also deletes it, but only once it has merged into the main branch. #>
    param([Parameter(Mandatory = $true)][string]$Item, [string]$Vault = (Get-WorkVaultPath), [switch]$DeleteBranch)
    $it = @(Get-WorkItem -Vault $Vault -Name $Item)[0]
    $repos = @(Get-RepoConfig -Vault $Vault)
    $repo = Get-RepoByName $repos $it.Repo
    $state = Get-SlotState
    $slot = $null
    foreach ($k in $state.Keys) { if ($state[$k] -and $state[$k].item -eq $Item) { $slot = $k } }
    if (-not $slot -and $it.Slot) { $slot = $it.Slot }
    if (-not $slot) { throw "$Item isn't in a slot." }
    if ($DeleteBranch -and $it.Branch -and -not (Test-BranchMerged $repo.Folder $it.Branch $repo.MainBranch)) {
        throw "Not deleting $($it.Branch): it hasn't merged into $($repo.MainBranch)."
    }
    $names = $(if ($state.Contains($slot) -and $state[$slot] -and $state[$slot].repos) { @($state[$slot].repos) } else { @($repo.Name) })
    $done = @()
    foreach ($name in $names) {
        $r = Get-RepoByName $repos $name
        $folder = (Get-SlotAllocation -Repo $r -Slot $slot).Folder
        if (-not (Test-Path (Join-Path $folder '.git'))) { continue }
        $dirty = @(Invoke-Git $folder status --porcelain --untracked-files=no)
        if ($dirty.Count) { throw "Slot $slot's $name worktree has uncommitted changes; commit or discard them before releasing $Item." }
        Invoke-Git $folder checkout --detach | Out-Null
        Write-StreamFile $folder (New-StreamSetting -Slot $slot -Repo $r -SlotRepos @())
        $done += "$folder detached, stream.json idle"
    }
    if ($DeleteBranch -and $it.Branch) {
        Invoke-Git $repo.Folder branch -D $it.Branch | Out-Null
        $done += "deleted $($it.Branch) (merged)"
    }
    Set-NoteProperty -Path $it.Path -Values ([ordered]@{ slot = $null })
    Invoke-WithStreamLock {
        $s = Read-JsonState 'slots.json'
        if ($s.Contains($slot)) { $s[$slot] = $null }
        Write-JsonState 'slots.json' $s
    }
    $done
}

Export-ModuleMember -Function Invoke-WithStreamLock, New-StreamSetting, Write-StreamFile, Get-NewSlotStep, New-Slot,
    Get-MigrationReservation, Request-MigrationNumber, Remove-MigrationReservation, Complete-MigrationReservation,
    Get-SlotState, Get-FreeSlot, Get-ItemBranchName, Test-BranchMerged, Get-ItemBase, Get-HonuwareBase,
    Enter-SlotItem, Exit-SlotItem, Invoke-Git, Invoke-ExternalCommand
