# The work vault (plan D11, D16): project notes, repo notes and work-item notes, read and
# written by the slot scripts and the dispatcher.
#
#   <vault>\Projects\<name>.md     one per project: short name, priority, rank, state, vault...
#   <vault>\Repos\<name>.md        one per repo: folder, remote, branch, gates, slots, ports...
#   <vault>\Queued\, Active\, For you\, Completed\<yyyy>\<MM>\   work items, by state
#   <vault>\Work items.md          the master list: a heading per project, a line per item
#
# The vault is C:\Users\mason\Documents\Obsidian\Agent Work unless WORKSTATION_WORK_VAULT
# says otherwise (the tests use a scratch vault).
Set-StrictMode -Version 2.0
Import-Module (Join-Path $PSScriptRoot 'Notes.psm1')

$script:PriorityNames = @('', 'Urgent', 'High', 'Normal', 'Low', 'Someday')
$script:States = [ordered]@{ Queued = 'Queued'; Active = 'Active'; 'For you' = 'For you'; Completed = 'Completed' }
$script:SlotLetters = 'abcdefghij'

function Get-WorkVaultPath {
    if ($env:WORKSTATION_WORK_VAULT) { return $env:WORKSTATION_WORK_VAULT }
    'C:\Users\mason\Documents\Obsidian\Agent Work'
}

function Get-WorktreeRoot {
    # Short on purpose: MSVC stops at about 260 characters per path (plan D1, 0.3).
    if ($env:WORKSTATION_WORKTREE_ROOT) { return $env:WORKSTATION_WORKTREE_ROOT }
    'C:\Users\mason\wt'
}

function Get-ToolsStateDir {
    if ($env:WORKSTATION_TOOLS_STATE) { return $env:WORKSTATION_TOOLS_STATE }
    Join-Path $env:LOCALAPPDATA 'workstation_tools'
}

function ConvertTo-PriorityLevel {
    <# "2 High", "2", 2, "High" -> 2. Empty -> $null. Anything else throws. #>
    param($Value)
    if ($null -eq $Value -or [string]$Value -eq '') { return $null }
    $s = ([string]$Value).Trim()
    if ($s -match '^([1-5])(\s|$)') { return [int]$Matches[1] }
    for ($i = 1; $i -le 5; $i++) { if ($s -eq $script:PriorityNames[$i]) { return $i } }
    throw "A priority is 1 Urgent, 2 High, 3 Normal, 4 Low or 5 Someday, not '$s'."
}

function Get-PriorityText([int]$Level) { "$Level $($script:PriorityNames[$Level])" }

function Get-IntValue($Properties, [string]$Name, $Default = $null) {
    $v = Get-PropertyValue $Properties $Name $null
    if ($null -eq $v) { return $Default }
    $n = 0
    if (-not [int]::TryParse([string]$v, [ref]$n)) { throw "'$Name' must be a whole number, not '$v'." }
    $n
}

function Get-ListValue($Properties, [string]$Name) {
    $v = Get-PropertyValue $Properties $Name $null
    if ($null -eq $v) { return }
    @($v | Where-Object { $null -ne $_ -and [string]$_ -ne '' } | ForEach-Object { [string]$_ })
}

# ---------------------------------------------------------------- projects and repos

function Get-ProjectConfig {
    <# Every project note in Projects\ (fileClass Project). #>
    param([string]$Vault = (Get-WorkVaultPath))
    $dir = Join-Path $Vault 'Projects'
    if (-not (Test-Path $dir)) { return }
    $out = @()
    foreach ($f in Get-ChildItem $dir -Filter *.md -File) {
        $n = Get-Note $f.FullName
        $p = $n.Properties
        if ((Get-PropertyValue $p 'fileClass' '') -ne 'Project') { continue }
        $out += [pscustomobject]@{
            Name            = $n.Name
            ShortName       = [string](Get-PropertyValue $p 'short_name' '')
            Priority        = $(if ($x = ConvertTo-PriorityLevel (Get-PropertyValue $p 'priority' $null)) { $x } else { 3 })
            Rank            = Get-IntValue $p 'rank' 99
            State           = [string](Get-PropertyValue $p 'state' 'active')
            Uses            = @(Get-ListValue $p 'uses' | ForEach-Object { Get-LinkTarget $_ })
            NeverUnattended = @(Get-ListValue $p 'never_unattended')
            Model           = [string](Get-PropertyValue $p 'model' '')
            Effort          = [string](Get-PropertyValue $p 'effort' '')
            VaultFolder     = [string](Get-PropertyValue $p 'vault_folder' '')
            VaultName       = [string](Get-PropertyValue $p 'vault_name' '')
            Path            = $n.Path
        }
    }
    $out
}

function Get-RepoConfig {
    <# Every repo note in Repos\ (fileClass Repo), with the numbers a slot needs. #>
    param([string]$Vault = (Get-WorkVaultPath))
    $dir = Join-Path $Vault 'Repos'
    if (-not (Test-Path $dir)) { return }
    $out = @()
    foreach ($f in Get-ChildItem $dir -Filter *.md -File) {
        $n = Get-Note $f.FullName
        $p = $n.Properties
        if ((Get-PropertyValue $p 'fileClass' '') -ne 'Repo') { continue }
        $out += [pscustomobject]@{
            Name            = $n.Name
            Project         = Get-LinkTarget (Get-PropertyValue $p 'project' '')
            ShortName       = [string](Get-PropertyValue $p 'short_name' '')
            Folder          = [string](Get-PropertyValue $p 'folder' '')
            Remote          = [string](Get-PropertyValue $p 'remote' '')
            MainBranch      = [string](Get-PropertyValue $p 'main_branch' 'master')
            GitAccess       = [string](Get-PropertyValue $p 'git_access' 'commit')
            Gates           = [string](Get-PropertyValue $p 'gates' '')
            Slots           = Get-IntValue $p 'slots' 2
            ServerPort      = Get-IntValue $p 'server_port'
            NgServePort     = Get-IntValue $p 'ng_serve_port'
            WalkthroughPort = Get-IntValue $p 'walkthrough_port'
            Database        = [string](Get-PropertyValue $p 'database' '')
            DatabasePrefix  = [string](Get-PropertyValue $p 'database_prefix' '')
            LinuxVolumes    = @(Get-ListValue $p 'linux_volumes')
            UiFolder        = [string](Get-PropertyValue $p 'ui_folder' '')
            Migrations      = [string](Get-PropertyValue $p 'migrations' '')
            Path            = $n.Path
        }
    }
    $out
}

function Get-SlotIndex([string]$Slot) {
    $i = $script:SlotLetters.IndexOf($Slot)
    if ($Slot.Length -ne 1 -or $i -lt 0) { throw "A slot is a letter a to j, not '$Slot'." }
    $i + 1
}

function Get-SlotLetter([int]$Index) { [string]$script:SlotLetters[$Index - 1] }

function Get-SlotAllocation {
    <# A repo's ports, database and Docker volumes in -Slot (a, b, ...), from its repo note
       (plan D1): servers at base + 100 per slot, ng serve and the walkthrough at base + 10
       per slot. Slot 0 is your own checkout. #>
    param([Parameter(Mandatory = $true)]$Repo, [Parameter(Mandatory = $true)]$Slot,
          [System.Collections.IDictionary]$DefaultVolumes)
    $index = $(if ($Slot -is [int]) { $Slot } else { Get-SlotIndex ([string]$Slot) })
    $letter = $(if ($index -eq 0) { '' } else { Get-SlotLetter $index })
    $volumes = [ordered]@{}
    foreach ($key in @($Repo.LinuxVolumes)) {
        if (-not $key) { continue }
        $base = $(if ($DefaultVolumes -and $DefaultVolumes.Contains($key)) { $DefaultVolumes[$key] } else { $key })
        $volumes[$key] = $(if ($index -eq 0) { $base } else { "$base-$letter" })
    }
    [pscustomobject]@{
        Repo            = $Repo.Name
        Slot            = $letter
        Index           = $index
        Folder          = $(if ($index -eq 0) { $Repo.Folder } else { Join-Path (Join-Path (Get-WorktreeRoot) $Repo.ShortName) $letter })
        ServerPort      = $(if ($Repo.ServerPort) { $Repo.ServerPort + 100 * $index } else { $null })
        NgServePort     = $(if ($Repo.NgServePort) { $Repo.NgServePort + 10 * $index } else { $null })
        WalkthroughPort = $(if ($Repo.WalkthroughPort) { $Repo.WalkthroughPort + 10 * $index } else { $null })
        Database        = $(if ($index -eq 0) { $Repo.Database } elseif ($Repo.DatabasePrefix) { "$($Repo.DatabasePrefix)_$letter" } else { $null })
        Volumes         = $volumes
    }
}

function Test-RepoConfig {
    <# What's wrong with the repo notes, as sentences: nothing is acted on for a repo with a
       problem. -CheckGit compares each with the repo itself (folder, remote, main branch). #>
    param([Parameter(Mandatory = $true)][AllowEmptyCollection()]$Repos, [switch]$CheckGit,
          [System.Collections.IDictionary]$DefaultVolumes)
    $problems = @()
    $short = @{}
    foreach ($r in $Repos) {
        if (-not $r.ShortName) { $problems += "$($r.Name): no short_name." }
        elseif ($short.ContainsKey($r.ShortName)) { $problems += "$($r.Name): short_name '$($r.ShortName)' is also $($short[$r.ShortName])'s." }
        else { $short[$r.ShortName] = $r.Name }
        if (-not $r.Folder) { $problems += "$($r.Name): no folder." }
        if ($r.ServerPort -and -not $r.DatabasePrefix) { $problems += "$($r.Name): a server but no database_prefix for its slots' databases." }
        if ($r.DatabasePrefix -and $r.DatabasePrefix -notmatch '^stream_') { $problems += "$($r.Name): database_prefix must start with stream_ (only those may be dropped unattended, D8), not '$($r.DatabasePrefix)'." }
        if ($CheckGit -and $r.Folder) {
            if (-not (Test-Path $r.Folder)) { $problems += "$($r.Name): folder $($r.Folder) doesn't exist."; continue }
            # git's stderr would stop the caller under ErrorActionPreference Stop (PowerShell 5.1).
            $ErrorActionPreference = 'Continue'
            & git -C $r.Folder rev-parse --git-dir 2>$null | Out-Null
            if ($LASTEXITCODE -ne 0) { $problems += "$($r.Name): $($r.Folder) isn't a git repository."; continue }
            $remote = (& git -C $r.Folder remote get-url origin 2>$null)
            if ($LASTEXITCODE -ne 0 -or -not $remote) { $problems += "$($r.Name): $($r.Folder) has no remote 'origin'." }
            elseif ($r.Remote -and ((Get-NormalRemote $remote) -ne (Get-NormalRemote $r.Remote))) {
                $problems += "$($r.Name): the note says remote $($r.Remote), but $($r.Folder) has $remote."
            }
            & git -C $r.Folder rev-parse --verify --quiet "refs/heads/$($r.MainBranch)" 2>$null | Out-Null
            if ($LASTEXITCODE -ne 0) { $problems += "$($r.Name): no branch '$($r.MainBranch)' in $($r.Folder)." }
        }
    }
    # Every slot of every repo (and your own checkouts, slot 0) must get its own ports,
    # databases and volumes.
    $seen = @{}
    foreach ($r in $Repos) {
        for ($i = 0; $i -le $r.Slots; $i++) {
            $a = Get-SlotAllocation -Repo $r -Slot $i -DefaultVolumes $DefaultVolumes
            $where = $(if ($i -eq 0) { "$($r.Name) (your checkout)" } else { "$($r.Name) slot $($a.Slot)" })
            $things = @()
            foreach ($kind in 'ServerPort', 'NgServePort', 'WalkthroughPort') { if ($a.$kind) { $things += "port $($a.$kind)" } }
            if ($a.Database) { $things += "database $($a.Database)" }
            foreach ($v in $a.Volumes.Values) { $things += "volume $v" }
            foreach ($t in $things) {
                if ($seen.ContainsKey($t) -and $seen[$t] -ne $where) { $problems += "$t is both $($seen[$t])'s and $where's." }
                else { $seen[$t] = $where }
            }
        }
    }
    $problems
}

function Get-NormalRemote([string]$Url) {
    # https://github.com/a/b.git, git@github.com:a/b.git and https://github.com/a/b compare equal.
    $u = $Url.Trim().ToLower() -replace '\.git$', '' -replace '/$', ''
    $u = $u -replace '^git@([^:]+):', 'https://$1/'
    $u -replace '^ssh://git@', 'https://'
}

function Get-NextMigrationNumber {
    <# One past the highest four-digit migration id ("0022_...") in the repo's migrations file
       on its main branch, or 1 when it has none. #>
    param([Parameter(Mandatory = $true)]$Repo)
    if (-not $Repo.Migrations) { return $null }
    $text = (& git -C $Repo.Folder show "$($Repo.MainBranch):$($Repo.Migrations -replace '\\', '/')" 2>$null) -join "`n"
    if ($LASTEXITCODE -ne 0) { throw "$($Repo.Name): can't read $($Repo.Migrations) on $($Repo.MainBranch)." }
    $ids = @([regex]::Matches($text, '"(\d{4})_') | ForEach-Object { [int]$_.Groups[1].Value })
    $(if ($ids.Count) { ($ids | Measure-Object -Maximum).Maximum + 1 } else { 1 })
}

# ---------------------------------------------------------------- work items

function Get-WorkItem {
    <# Every work item, from the state folders. -Name picks one. #>
    param([string]$Vault = (Get-WorkVaultPath), [string]$Name)
    $out = @()
    foreach ($state in $script:States.Keys) {
        $dir = Join-Path $Vault $state
        if (-not (Test-Path $dir)) { continue }
        foreach ($f in Get-ChildItem $dir -Filter *.md -File -Recurse) {
            if ($Name -and $f.BaseName -ne $Name) { continue }
            $n = Get-Note $f.FullName
            $p = $n.Properties
            if ((Get-PropertyValue $p 'fileClass' '') -ne 'Work item') { continue }
            $out += [pscustomobject]@{
                Name        = $n.Name
                State       = $state
                Path        = $n.Path
                Project     = Get-LinkTarget (Get-PropertyValue $p 'project' '')
                Repo        = Get-LinkTarget (Get-PropertyValue $p 'repo' '')
                Doc         = [string](Get-PropertyValue $p 'doc' '')
                Phase       = [string](Get-PropertyValue $p 'phase' '')
                DependsOn   = @(Get-ListValue $p 'depends_on' | ForEach-Object { Get-LinkTarget $_ })
                Priority    = ConvertTo-PriorityLevel (Get-PropertyValue $p 'priority' $null)
                Status      = [string](Get-PropertyValue $p 'status' '')
                Stage       = [string](Get-PropertyValue $p 'stage' '')
                StageState  = [string](Get-PropertyValue $p 'stage_state' '')
                Branch      = [string](Get-PropertyValue $p 'branch' '')
                Base        = [string](Get-PropertyValue $p 'base' '')
                BaseCommit  = [string](Get-PropertyValue $p 'base_commit' '')
                Slot        = [string](Get-PropertyValue $p 'slot' '')
                Session     = [string](Get-PropertyValue $p 'session' '')
                SessionAt   = [string](Get-PropertyValue $p 'session_started' '')
                Migration   = [string](Get-PropertyValue $p 'migration' '')
                HotFiles    = @(Get-ListValue $p 'hot_files')
                AppendOnly  = @(Get-ListValue $p 'append_only')
                SignedOff   = ([string](Get-PropertyValue $p 'signed_off' 'false')) -match '^(true|yes|1)$'
                Queued      = [string](Get-PropertyValue $p 'queued' '')
                PacketBase  = [string](Get-PropertyValue $p 'packet_base_commit' '')
                Properties  = $p
            }
        }
    }
    if ($Name -and -not $out) { throw "No work item called '$Name' in $Vault." }
    $out
}

function Get-MasterListPath([string]$Vault) { Join-Path $Vault 'Work items.md' }

function Get-ItemLink([string]$RelativeFolder, [string]$Name) {
    # A path link, so the master list always says where the note is: [[Active/Beta 13.2|Beta 13.2]].
    $folder = $RelativeFolder -replace '\\', '/'
    "[[$folder/$Name|$Name]]"
}

function Get-MasterListOrder {
    <# Item names in the order the master list gives them (its position breaks priority ties). #>
    param([string]$Vault = (Get-WorkVaultPath))
    $path = Get-MasterListPath $Vault
    if (-not (Test-Path $path)) { return }
    @([regex]::Matches((Read-NoteText $path), '\[\[[^\]|]*/([^\]|/]+)\|[^\]]*\]\]|\[\[([^\]|/]+)\]\]') |
        ForEach-Object { if ($_.Groups[1].Success) { $_.Groups[1].Value } else { $_.Groups[2].Value } })
}

function Update-MasterListLine {
    <# The item's line in Work items.md points at -Folder and says -State. A missing line is
       added under its project's heading (made if missing). Returns the new text. #>
    param([AllowEmptyString()][string]$Text, [string]$Name, [string]$Folder, [string]$State, [string]$Project)
    $link = Get-ItemLink $Folder $Name
    $line = "- $link · $State"
    $nl = $(if ($Text -match "`r`n") { "`r`n" } else { "`n" })
    $lines = [System.Collections.ArrayList]@($Text -split "`r?`n", -1)
    $pattern = '\[\[([^\]|]*/)?' + [regex]::Escape($Name) + '(\|[^\]]*)?\]\]'
    for ($i = 0; $i -lt $lines.Count; $i++) {
        if ($lines[$i] -match $pattern) {
            # Keep the line's own lead ("- [ ] ", indentation) and anything after " · state".
            $lead = $(if ($lines[$i] -match '^(\s*-\s(\[.\]\s)?)') { $Matches[1] } else { '- ' })
            $lines[$i] = "$lead$link · $State"
            return ($lines -join $nl)
        }
    }
    $heading = "## $(if ($Project) { $Project } else { 'Other' })"
    $at = -1
    for ($i = 0; $i -lt $lines.Count; $i++) { if ($lines[$i].Trim() -eq $heading) { $at = $i; break } }
    if ($at -lt 0) {
        while ($lines.Count -and $lines[$lines.Count - 1] -eq '') { $lines.RemoveAt($lines.Count - 1) }
        [void]$lines.Add(''); [void]$lines.Add($heading); [void]$lines.Add($line); [void]$lines.Add('')
        return ($lines -join $nl)
    }
    $end = $at + 1
    while ($end -lt $lines.Count -and $lines[$end] -notmatch '^#') { $end++ }
    $insert = $end
    while ($insert -gt $at + 1 -and $lines[$insert - 1].Trim() -eq '') { $insert-- }
    $lines.Insert($insert, $line)
    $lines -join $nl
}

function Move-WorkItem {
    <# Moves an item's note to the folder for -To (Queued, Active, For you, Completed), sets
       its status, and updates its line in Work items.md. Completed notes go to
       Completed\<yyyy>\<MM>\ for -When. The note's text and its media links are unchanged:
       media is linked from the vault's top (media\<item>\...), so moves never break it. #>
    param(
        [Parameter(Mandatory = $true)][string]$Name,
        [Parameter(Mandatory = $true)][ValidateSet('Queued', 'Active', 'For you', 'Completed')][string]$To,
        [string]$Vault = (Get-WorkVaultPath),
        [datetime]$When = (Get-Date),
        [string]$Status
    )
    $item = @(Get-WorkItem -Vault $Vault -Name $Name)[0]
    $relative = $(if ($To -eq 'Completed') { 'Completed\{0:yyyy}\{0:MM}' -f $When } else { $To })
    $target = Join-Path (Join-Path $Vault $relative) "$Name.md"
    if ($item.Path -ne $target) {
        if (Test-Path $target) { throw "There's already a note at $target." }
        New-Item -ItemType Directory -Force (Split-Path $target) | Out-Null
        Move-Item -LiteralPath $item.Path -Destination $target
    }
    $statusValue = $(if ($Status) { $Status } else { $To.ToLower() -replace ' ', '-' })
    Set-NoteProperty -Path $target -Values ([ordered]@{ status = $statusValue })
    $list = Get-MasterListPath $Vault
    $text = $(if (Test-Path $list) { Read-NoteText $list } else { "# Work items`n" })
    Write-NoteText $list (Update-MasterListLine -Text $text -Name $Name -Folder $relative -State $To -Project $item.Project)
    $target
}

function Set-WorkItemProperty {
    param([Parameter(Mandatory = $true)][string]$Name, [Parameter(Mandatory = $true)][System.Collections.IDictionary]$Values,
          [string]$Vault = (Get-WorkVaultPath))
    $item = @(Get-WorkItem -Vault $Vault -Name $Name)[0]
    Set-NoteProperty -Path $item.Path -Values $Values
}

function Get-ItemPriority {
    <# The item's own priority, else its project's (D14). #>
    param([Parameter(Mandatory = $true)]$Item, [AllowEmptyCollection()]$Projects = @())
    if ($Item.Priority) { return $Item.Priority }
    $project = @($Projects | Where-Object { $_.Name -eq $Item.Project })
    $(if ($project.Count) { $project[0].Priority } else { 3 })
}

Export-ModuleMember -Function Get-WorkVaultPath, Get-WorktreeRoot, Get-ToolsStateDir,ConvertTo-PriorityLevel, Get-PriorityText, Get-ProjectConfig, Get-RepoConfig,
    Get-SlotIndex, Get-SlotLetter, Get-SlotAllocation, Test-RepoConfig, Get-NormalRemote, Get-NextMigrationNumber,
    Get-WorkItem, Get-MasterListOrder, Update-MasterListLine, Move-WorkItem, Set-WorkItemProperty, Get-ItemPriority, Get-ItemLink
