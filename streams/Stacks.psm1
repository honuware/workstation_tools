# Work items built on other work items (plan D15, 2.8): spotting a moved base, the note's
# "built on" notice, merging a signed-off item, and the completion summary it leaves in the
# plan doc (OQ-19).
Set-StrictMode -Version 2.0
Import-Module (Join-Path $PSScriptRoot 'Notes.psm1')
Import-Module (Join-Path $PSScriptRoot 'WorkVault.psm1')
Import-Module (Join-Path $PSScriptRoot 'Slots.psm1')

function Get-GitCommit([string]$Folder, [string]$Ref) {
    $saved = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
    try {
        $out = & git -C $Folder rev-parse --verify --quiet "$Ref^{commit}" 2>$null
        $(if ($LASTEXITCODE -eq 0 -and $out) { [string]@($out)[0] } else { $null })
    } finally { $ErrorActionPreference = $saved }
}

function Get-BaseMoved {
    <# The stacked items whose base has moved since they were built (D15): item name ->
       Base (the branch to restack onto) and Commit (its tip). An item whose base has merged
       (or whose base branch is gone) restacks onto the main branch. Items built straight
       from the main branch aren't restacked: their merge takes in what's new. #>
    param([AllowEmptyCollection()]$Items, [AllowEmptyCollection()]$Repos)
    $moved = @{}
    $byName = @{}
    foreach ($i in $Items) { $byName[$i.Name] = $i }
    foreach ($i in $Items) {
        if ($i.State -eq 'Completed' -or $i.Status -in 'completed', 'rejected', 'dropped') { continue }
        if (-not $i.Branch -or -not $i.Base -or -not $i.BaseCommit) { continue }
        $repo = @($Repos | Where-Object { $_.Name -eq $i.Repo })
        if (-not $repo.Count) { continue }
        $repo = $repo[0]
        if ($i.Base -eq $repo.MainBranch) { continue }
        $base = $i.Base
        $baseItem = @($Items | Where-Object { $_.Branch -eq $base })
        $tip = Get-GitCommit $repo.Folder $base
        if (-not $tip -or ($baseItem.Count -and ($baseItem[0].State -eq 'Completed' -or $baseItem[0].Status -eq 'completed'))) {
            $base = $repo.MainBranch
            $tip = Get-GitCommit $repo.Folder $base
        }
        if ($tip -and $tip -ne $i.BaseCommit) { $moved[$i.Name] = [pscustomobject]@{ Base = $base; Commit = $tip } }
    }
    $moved
}

function Get-StackNotice {
    <# The lines at the top of an item's note saying what it's built on, and whether its packet
       is out of date (D15: nothing stale without a flag). Empty for an item built on the main
       branch. #>
    param([Parameter(Mandatory = $true)]$Item, [string]$MainBranch = 'master', $Moved = $null)
    if (-not $Item.Base -or $Item.Base -eq $MainBranch -or -not $Item.BaseCommit) { return @() }
    $short = $Item.BaseCommit.Substring(0, [Math]::Min(7, $Item.BaseCommit.Length))
    $lines = @("> [!info] Built on ``$($Item.Base)`` at ``$short``.")
    if ($Moved) {
        $lines += "> ``$($Item.Base)`` has changed since; restacking."
    } elseif ($Item.PacketBase -and $Item.PacketBase -ne $Item.BaseCommit) {
        $changed = ([string]$Item.Properties['code_changed']) -match '^(true|yes)$'
        if ($changed) { $lines += "> ``$($Item.Base)`` changed after this packet was recorded; restacked, and this item's code changed: new recording below once the walkthrough reruns." }
        else { $lines += "> ``$($Item.Base)`` changed after this packet was recorded; restacked, code unchanged." }
    }
    $lines
}

function Set-StackNotice {
    <# Writes -Lines between the note's stack markers, under its title (or removes them). #>
    param([Parameter(Mandatory = $true)][string]$Path, [AllowNull()][AllowEmptyCollection()][string[]]$Lines = @())
    $Lines = @($Lines | Where-Object { $null -ne $_ })
    $text = Read-NoteText $Path
    $nl = $(if ($text.Contains("`r`n")) { "`r`n" } else { "`n" })
    $block = $(if ($Lines.Count) { "<!-- stack:start -->$nl" + ($Lines -join $nl) + "$nl<!-- stack:end -->" } else { '' })
    $m = [regex]::Match($text, '(?s)<!-- stack:start -->.*?<!-- stack:end -->')
    if ($m.Success) {
        $text = $text.Remove($m.Index, $m.Length).Insert($m.Index, $block)
        if (-not $block) { $text = [regex]::Replace($text, "(\r?\n){3,}", "$nl$nl") }
    } elseif ($block) {
        $title = [regex]::Match($text, '(?m)^# .*$')
        if ($title.Success) { $at = $title.Index + $title.Length; $text = $text.Insert($at, "$nl$nl$block") }
        else { $parts = Split-Note $text; $text = $parts.Frontmatter + $block + $nl + $nl + $parts.Body }
    }
    Write-NoteText $Path $text
}

function ConvertTo-SafeMarkdown([string]$Text) {
    <# Escapes a raw < outside code spans, so Obsidian doesn't read it as HTML. #>
    $parts = $Text -split '(`[^`]*`)'
    ($parts | ForEach-Object { if ($_.Length -ge 2 -and $_.StartsWith('`') -and $_.EndsWith('`')) { $_ } else { $_ -replace '(?<!\\)<', '\<' } }) -join ''
}

function Get-PhaseSection {
    <# Where -Phase's section is in a plan doc: its heading line and the line after its last.
       The heading is the first whose text starts with the phase (13.2, "Phase 13", "2.8 Stacked work items"). #>
    param([Parameter(Mandatory = $true)][AllowEmptyString()][string[]]$Lines, [Parameter(Mandatory = $true)][string]$Phase)
    $want = [regex]::Escape($Phase.Trim())
    $start = -1; $level = 0
    for ($n = 0; $n -lt $Lines.Count; $n++) {
        $m = [regex]::Match($Lines[$n], '^(#{1,6})\s+(.*)$')
        if (-not $m.Success) { continue }
        if ($m.Groups[2].Value -match "^(Phase\s+)?$want(\b|\s|$)") { $start = $n; $level = $m.Groups[1].Value.Length; break }
    }
    if ($start -lt 0) { throw "No heading for phase '$Phase' in the plan doc." }
    $end = $Lines.Count
    for ($n = $start + 1; $n -lt $Lines.Count; $n++) {
        $m = [regex]::Match($Lines[$n], '^(#{1,6})\s')
        if ($m.Success -and $m.Groups[1].Value.Length -le $level) { $end = $n; break }
    }
    [pscustomobject]@{ Start = $start; End = $end }
}

function Get-CompletionSummary {
    <# The completion summary's lines (D11, OQ-19): what was built and why, the choices made
       without asking (with their settings), what the code review found and what was fixed,
       Mason's tweaks and what was done, the gate counts on the merged tree and the merge
       commit, and a link to the item note. Refuses a summary with a part missing. #>
    param([Parameter(Mandatory = $true)]$Summary, [Parameter(Mandatory = $true)][string]$Item,
          [Parameter(Mandatory = $true)][string]$MergeCommit, [Parameter(Mandatory = $true)][string]$ItemLink,
          [datetime]$When = (Get-Date))
    $parts = [ordered]@{ built = 'Built'; choices = 'Choices made without asking'; review = 'Code review'; tweaks = 'Your tweaks'; gates = 'Gates on the merged tree' }
    $names = $(if ($Summary -is [System.Collections.IDictionary]) { @($Summary.Keys) } else { @($Summary.PSObject.Properties.Name) })
    $missing = @($parts.Keys | Where-Object { $names -notcontains $_ })
    if ($missing.Count) { throw "The completion summary has no $($missing -join ', ')." }
    $short = $MergeCommit.Substring(0, [Math]::Min(7, $MergeCommit.Length))
    $lines = @("**Completed $($When.ToString('M/d/yyyy'))** ($Item, merged as ``$short``; [the work item's note]($ItemLink) has the screenshots and recording for a month):")
    foreach ($k in $parts.Keys) {
        $values = @($Summary.$k | Where-Object { "$_".Trim() })
        if (-not $values.Count) { $lines += "- $($parts[$k]): none."; continue }
        if ($values.Count -eq 1) { $lines += "- $($parts[$k]): $(ConvertTo-SafeMarkdown ([string]$values[0]))"; continue }
        $lines += "- $($parts[$k]):"
        foreach ($v in $values) { $lines += "  - $(ConvertTo-SafeMarkdown ([string]$v))" }
    }
    $lines
}

function Write-CompletionSummary {
    <# Adds the completion summary at the end of -Phase's section of the plan doc -Doc, and
       changes nothing else in it. #>
    param([Parameter(Mandatory = $true)][string]$Doc, [Parameter(Mandatory = $true)][string]$Phase,
          [Parameter(Mandatory = $true)][AllowEmptyString()][string[]]$SummaryLines)
    $text = Read-NoteText $Doc
    $nl = $(if ($text.Contains("`r`n")) { "`r`n" } else { "`n" })
    $lines = [System.Collections.Generic.List[string]]($text -split '\r?\n')
    $section = Get-PhaseSection -Lines $lines.ToArray() -Phase $Phase
    $at = $section.End
    while ($at -gt $section.Start + 1 -and -not $lines[$at - 1].Trim()) { $at-- }
    $insert = @('') + $SummaryLines
    $lines.InsertRange($at, [string[]]$insert)
    Write-NoteText $Doc ($lines -join $nl)
}

function Get-ObsidianLink {
    <# obsidian://open?vault=...&file=... for a note, so a plan doc in another vault links to it. #>
    param([Parameter(Mandatory = $true)][string]$Vault, [Parameter(Mandatory = $true)][string]$Path)
    $relative = $Path.Substring($Vault.TrimEnd('\').Length + 1) -replace '\.md$', '' -replace '\\', '/'
    'obsidian://open?vault=' + [Uri]::EscapeDataString((Split-Path $Vault -Leaf)) + '&file=' + [Uri]::EscapeDataString($relative)
}

function Invoke-GitQuiet {
    param([string]$Folder, [string[]]$GitArgs)
    $saved = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
    try {
        $out = & git -C $Folder @GitArgs 2>&1
        [pscustomobject]@{ Code = $LASTEXITCODE; Output = @($out | ForEach-Object { [string]$_ }) }
    } finally { $ErrorActionPreference = $saved }
}

function Start-ItemMerge {
    <# merge_item -Prepare: merges a signed-off item's branch into the main branch in its slot
       (a detached HEAD, since your checkout holds the main branch), after everything it's built
       on has merged (D15). Returns the files in conflict (none on a clean merge), leaving the
       merge in progress for the merge stage to resolve. #>
    param([Parameter(Mandatory = $true)][string]$Item, [string]$Vault = (Get-WorkVaultPath))
    $items = @(Get-WorkItem -Vault $Vault)
    $it = @($items | Where-Object { $_.Name -eq $Item })
    if (-not $it.Count) { throw "No work item called '$Item'." }
    $it = $it[0]
    if (-not $it.SignedOff) { throw "$Item isn't signed off: nothing merges without your sign-off (D6)." }
    foreach ($d in $it.DependsOn) {
        $dep = @($items | Where-Object { $_.Name -eq $d })
        if ($dep.Count -and -not ($dep[0].State -eq 'Completed' -or $dep[0].Status -eq 'completed')) { throw "$Item merges after $d (D15)." }
    }
    if (-not $it.Slot) { throw "$Item isn't in a slot." }
    $repo = @(Get-RepoConfig -Vault $Vault | Where-Object { $_.Name -eq $it.Repo })[0]
    $folder = (Get-SlotAllocation -Repo $repo -Slot $it.Slot).Folder
    Invoke-Git $folder checkout --detach $repo.MainBranch | Out-Null
    $r = Invoke-GitQuiet $folder @('merge', '--no-ff', '-m', "Merge $($it.Branch): $Item", $it.Branch)
    if ($r.Code -eq 0) { Set-NoteProperty -Path $it.Path -Values ([ordered]@{ merge_conflicts = 0 }); return @() }
    $conflicts = @(Invoke-Git $folder diff --name-only --diff-filter=U)
    if (-not $conflicts.Count) { throw "git merge failed in ${folder}: $($r.Output -join ' ')" }
    Set-NoteProperty -Path $it.Path -Values ([ordered]@{ merge_conflicts = $conflicts.Count })
    $conflicts
}

function Complete-ItemMerge {
    <# merge_item -Finish: the merge (tested on the merged tree by the merge stage) becomes the
       main branch: your checkout is fast-forwarded to it (only a fast-forward, and never over
       your uncommitted changes to the same files). Then the branch is deleted, the migration
       number made permanent and the slot freed. If your checkout can't fast-forward, the merge
       is kept on <branch>-merged and the item waits for you. Never pushes. #>
    param([Parameter(Mandatory = $true)][string]$Item, [string]$Vault = (Get-WorkVaultPath))
    $it = @(Get-WorkItem -Vault $Vault -Name $Item)[0]
    $repo = @(Get-RepoConfig -Vault $Vault | Where-Object { $_.Name -eq $it.Repo })[0]
    $folder = (Get-SlotAllocation -Repo $repo -Slot $it.Slot).Folder
    $gitDir = @(Invoke-Git $folder rev-parse --git-dir)[0]
    if (-not [IO.Path]::IsPathRooted($gitDir)) { $gitDir = Join-Path $folder $gitDir }
    if (Test-Path (Join-Path $gitDir 'MERGE_HEAD')) { throw "The merge in $folder isn't finished: resolve and commit it first." }
    $merge = @(Invoke-Git $folder rev-parse HEAD)[0]
    if (-not (Test-BranchMerged $folder $it.Branch $merge)) { throw "HEAD in $folder doesn't contain $($it.Branch)." }
    $current = Invoke-GitQuiet $repo.Folder @('symbolic-ref', '--short', 'HEAD')
    $ff = $null
    if ($current.Code -eq 0 -and $current.Output[0] -eq $repo.MainBranch) { $ff = Invoke-GitQuiet $repo.Folder @('merge', '--ff-only', $merge) }
    if (-not $ff -or $ff.Code -ne 0) {
        $kept = "$($it.Branch)-merged"
        Invoke-Git $repo.Folder branch -f $kept $merge | Out-Null
        $why = $(if (-not $ff) { "your checkout isn't on $($repo.MainBranch)" } else { "a fast-forward of your checkout failed: $(($ff.Output | Select-Object -First 3) -join ' ')" })
        Set-NoteProperty -Path $it.Path -Values ([ordered]@{ merge_commit = $merge; status = 'blocked'; blocked_reason = "Merged and tested as $($merge.Substring(0,7)) (kept on $kept), but $why. Run merge_item.ps1 -Item '$Item' -Finish when your checkout is ready." })
        return [pscustomobject]@{ Merged = $false; Commit = $merge; Kept = $kept; Reason = $why }
    }
    Set-NoteProperty -Path $it.Path -Values ([ordered]@{ merge_commit = $merge; status = 'active'; blocked_reason = $null })
    Exit-SlotItem -Item $Item -Vault $Vault -DeleteBranch | Out-Null
    $kept = "$($it.Branch)-merged"
    if (Get-GitCommit $repo.Folder "refs/heads/$kept") { Invoke-Git $repo.Folder branch -D $kept | Out-Null }
    if ($it.Migration) { Complete-MigrationReservation -Repo $repo.Name -Item $Item -Floor (Get-NextMigrationNumber -Repo $repo) }
    [pscustomobject]@{ Merged = $true; Commit = $merge; Kept = $null; Reason = $null }
}

Export-ModuleMember -Function Get-BaseMoved, Get-StackNotice, Set-StackNotice, ConvertTo-SafeMarkdown, Get-PhaseSection,
    Get-CompletionSummary, Write-CompletionSummary, Get-ObsidianLink, Start-ItemMerge, Complete-ItemMerge
