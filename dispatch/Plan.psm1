# The dispatcher's decisions (plan D11, D13, D14, D15), as a pure function of a snapshot:
# the work items, projects, slots, live sessions, moved bases, the time and any usage limit.
# Get-DispatchPlan returns actions; Dispatcher.psm1 carries them out. Nothing here touches
# git, Claude Code or the vault, so every rule is tested on plain objects.
Set-StrictMode -Version 2.0
Import-Module (Join-Path $PSScriptRoot '..\streams\WorkVault.psm1')

# D12/D13: each stage's model and effort. Code stages take a project's overrides (D16).
$script:StageModel = [ordered]@{
    build       = @{ Model = 'sonnet'; Effort = 'high'; Code = $true }
    option      = @{ Model = 'sonnet'; Effort = 'high'; Code = $true }     # D10: one option, built as far as it shows
    review      = @{ Model = 'opus'; Effort = 'high'; Code = $false }
    fix         = @{ Model = 'sonnet'; Effort = 'high'; Code = $true }
    walkthrough = @{ Model = 'sonnet'; Effort = 'medium'; Code = $false }
    tweaks      = @{ Model = 'sonnet'; Effort = 'medium'; Code = $true }
    merge       = @{ Model = 'sonnet'; Effort = 'medium'; Code = $false }
    restack     = @{ Model = 'sonnet'; Effort = 'high'; Code = $true }
}
$script:ResumeWindow = [TimeSpan]::FromHours(48)   # D11: a session older than this restarts its stage
$script:MaxResumes = 3                              # then it's blocked: something keeps stopping it
$script:Finished = @('completed', 'rejected', 'dropped', 'chosen', 'not-chosen')

function Get-StageModel {
    <# The model and effort a stage's session starts with. A merge that conflicts gets high
       effort (D12); a project's model or effort overrides the code stages (D16). #>
    param([Parameter(Mandatory = $true)][string]$Stage, $Project, [switch]$Conflicts)
    if (-not $script:StageModel.Contains($Stage)) { throw "No stage called '$Stage'." }
    $m = $script:StageModel[$Stage]
    $model = $m.Model; $effort = $m.Effort
    if ($Stage -eq 'merge' -and $Conflicts) { $effort = 'high' }
    if ($m.Code -and $Project) {
        if ($Project.Model) { $model = $Project.Model }
        if ($Project.Effort) { $effort = $Project.Effort }
    }
    [pscustomobject]@{ Model = $model; Effort = $effort }
}

function Get-ItemProperty([object]$Item, [string]$Name, $Default = '') {
    if ($Item.PSObject.Properties.Name -notcontains 'Properties') { return $Default }
    if ($Item.Properties -and $Item.Properties.Contains($Name) -and $null -ne $Item.Properties[$Name] -and "$($Item.Properties[$Name])" -ne '') {
        return $Item.Properties[$Name]
    }
    $Default
}

function Test-ItemFinished($Item) { $Item.State -eq 'Completed' -or $script:Finished -contains $Item.Status }

function Get-OptionOf {
    <# The work item -Item is an option of (D10), or ''. #>
    param($Item)
    ([string](Get-ItemProperty $Item 'option_of' '')) -replace '^\[\[([^\]|]+)(\|[^\]]*)?\]\]$', '$1'
}

function Get-NextStage {
    <# What comes after -Item's stage, once it's done (D13's table). 'for-you' hands the item
       to you; 'completed' files it. A restack goes back to review if it changed the item's
       code (D15), else on to what was next before it. An option of a decision (D10) is built
       as far as it shows and walked through, with no review: it's ready for the comparison. #>
    param([Parameter(Mandatory = $true)]$Item)
    $option = [bool](Get-OptionOf $Item)
    switch ($Item.Stage) {
        '' { if ($option) { return 'option' } else { return 'build' } }
        'build' { return 'review' }
        'option' { return 'walkthrough' }
        'review' { if ([int](Get-ItemProperty $Item 'findings' 0) -gt 0) { return 'fix' } else { return 'walkthrough' } }
        'fix' { return 'walkthrough' }
        'walkthrough' { if ($option) { return 'option-ready' } else { return 'for-you' } }
        'tweaks' { return 'for-you' }
        'merge' { return 'completed' }
        'restack' {
            if ((Get-ItemProperty $Item 'code_changed' 'false') -match '^(true|yes)$') { return 'review' }
            return [string](Get-ItemProperty $Item 'resume_stage' 'review')
        }
    }
    throw "$($Item.Name) has an unknown stage '$($Item.Stage)'."
}

function Get-OpenTweakCount {
    <# Unticked, non-empty lines under "Anything you'd like different?" in a note's text. #>
    param([AllowEmptyString()][string]$Text)
    $m = [regex]::Match($Text, '(?ms)^## Anything you''d like different\?\s*$(.*?)(?=^## |\z)')
    if (-not $m.Success) { return 0 }
    @([regex]::Matches($m.Groups[1].Value, '(?m)^\s*- \[ \]\s*\S')).Count
}

function Get-DependencyClosure {
    <# Every item -Name depends on, directly or through others. #>
    param([string]$Name, [hashtable]$ByName)
    $seen = @{}
    $stack = New-Object System.Collections.Stack
    if ($ByName.ContainsKey($Name)) { foreach ($d in $ByName[$Name].DependsOn) { $stack.Push($d) } }
    while ($stack.Count) {
        $d = $stack.Pop()
        if ($seen.ContainsKey($d)) { continue }
        $seen[$d] = $true
        if ($ByName.ContainsKey($d)) { foreach ($x in $ByName[$d].DependsOn) { $stack.Push($x) } }
    }
    @($seen.Keys)
}

function Get-EffectivePriority {
    <# Each unfinished item's priority level (1 Urgent .. 5 Someday): its own, else its
       project's; then an item something depends on takes the highest priority of what needs
       it (D14: a library item inherits upwards, so a High item is never held up by a Normal
       item it needs). #>
    param([AllowEmptyCollection()]$Items, [AllowEmptyCollection()]$Projects)
    $eff = @{}
    $open = @($Items | Where-Object { -not (Test-ItemFinished $_) })
    foreach ($i in $open) { $eff[$i.Name] = [int](Get-ItemPriority -Item $i -Projects $Projects) }
    $changed = $true
    while ($changed) {
        $changed = $false
        foreach ($i in $open) {
            foreach ($d in $i.DependsOn) {
                if ($eff.ContainsKey($d) -and $eff[$d] -gt $eff[$i.Name]) { $eff[$d] = $eff[$i.Name]; $changed = $true }
            }
        }
    }
    $eff
}

function Get-DependencyBlock {
    <# Why -Item can't start yet because of what it depends on, or $null (D15: stack freely,
       once the item below has built something to stack on). #>
    param($Item, [hashtable]$ByName)
    foreach ($d in $Item.DependsOn) {
        if (-not $ByName.ContainsKey($d)) { return "depends on '$d', which isn't a work item" }
        $dep = $ByName[$d]
        if ($dep.State -eq 'Completed' -or $dep.Status -eq 'completed') { continue }
        if ($dep.Status -in 'rejected', 'dropped') { return "$d was $($dep.Status)" }
        if (-not $dep.Branch -or -not $dep.Stage -or ($dep.Stage -eq 'build' -and $dep.StageState -ne 'done')) { return "waits for $d to build" }
    }
    $null
}

function Get-Clash {
    <# Why -A and -B can't run side by side (D7), or $null: same repo, a shared hot file that
       isn't append-only for both. Items in one stack never clash (one is built on the other). #>
    param($A, $B, [hashtable]$ByName)
    if ($A.Repo -ne $B.Repo) { return $null }
    if ((Get-DependencyClosure $A.Name $ByName) -contains $B.Name -or (Get-DependencyClosure $B.Name $ByName) -contains $A.Name) { return $null }
    # A sweep through most of a repo's files (Touches: "hot files: everything") runs alone there.
    foreach ($x in @($A, $B)) { if ($x.HotFiles -contains 'everything') { return "$($x.Name) changes files all over $($A.Repo)" } }
    foreach ($f in $A.HotFiles) {
        if ($B.HotFiles -contains $f -and -not ($A.AppendOnly -contains $f -and $B.AppendOnly -contains $f)) { return "both change $f" }
    }
    $null
}

function Find-Session {
    param([AllowEmptyCollection()]$Sessions, [string]$Id)
    if (-not $Id) { return $null }
    $hit = @($Sessions | Where-Object { $_.Id -eq $Id -or ($_.SessionId -and ($_.SessionId -eq $Id -or $_.SessionId.StartsWith($Id))) })
    $(if ($hit.Count) { $hit[0] } else { $null })
}

function New-Action([string]$Kind, [hashtable]$Values = @{}) {
    $o = [ordered]@{ Kind = $Kind }
    foreach ($k in $Values.Keys) { $o[$k] = $Values[$k] }
    [pscustomobject]$o
}

function Get-DispatchPlan {
    <# One dispatcher run's decisions (D11's four steps), from a snapshot:
         -Items      Get-WorkItem's items, each with OpenTweaks (Get-OpenTweakCount)
         -Projects   Get-ProjectConfig
         -Slots      slots.json: letter -> @{ item = ... } or $null
         -Sessions   Get-ClaudeSession: Id, SessionId, State (working, blocked, done, failed, stopped)
         -BaseMoved  item name -> its base branch's new commit (D15)
         -LimitUntil when a usage limit ends, if one is in force
         -Comparisons Get-ComparisonNote's notes: Item, OptionItems, Chosen (D10)
       Returns the actions, in order, and why each waiting item waits. #>
    param(
        [AllowEmptyCollection()]$Items = @(), [AllowEmptyCollection()]$Projects = @(),
        [System.Collections.IDictionary]$Slots = @{}, [AllowEmptyCollection()]$Sessions = @(),
        [hashtable]$BaseMoved = @{}, [datetime]$Now = (Get-Date), $LimitUntil = $null,
        [AllowEmptyCollection()][string[]]$MasterOrder = @(), [int]$SlotCount = 2,
        [AllowEmptyCollection()]$Comparisons = @()
    )
    $actions = New-Object System.Collections.ArrayList
    $waiting = New-Object System.Collections.ArrayList
    $byName = @{}
    foreach ($i in $Items) { $byName[$i.Name] = $i }
    $projectOf = @{}
    foreach ($p in $Projects) { $projectOf[$p.Name] = $p }
    $eff = Get-EffectivePriority -Items $Items -Projects $Projects
    $limited = ($null -ne $LimitUntil -and [datetime]$LimitUntil -gt $Now)
    if ($limited) { [void]$actions.Add((New-Action 'Hold' @{ Until = [datetime]$LimitUntil; Reason = "the usage limit, until $(([datetime]$LimitUntil).ToString('h:mm tt'))" })) }

    # Which slot holds which item (slots.json is the record).
    $slotOf = @{}
    $letters = @(1..$SlotCount | ForEach-Object { Get-SlotLetter $_ })
    foreach ($l in $letters) { if ($Slots.Contains($l) -and $Slots[$l]) { $slotOf[[string]$Slots[$l].item] = $l } }

    # A rejected base sends everything above it back to Queued (D15); a dropped item frees
    # its migration number (D1). Neither keeps a slot.
    $requeued = @{}
    foreach ($i in $Items) {
        if ($i.Status -notin 'rejected', 'dropped') { continue }
        if ($slotOf.ContainsKey($i.Name) -and $i.StageState -ne 'running') { [void]$actions.Add((New-Action 'Release' @{ Item = $i.Name; Slot = $slotOf[$i.Name] })); $slotOf.Remove($i.Name) }
        if ($i.Status -eq 'dropped' -and $i.Migration) { [void]$actions.Add((New-Action 'FreeMigration' @{ Item = $i.Name })) }
    }
    foreach ($i in $Items) {
        if (Test-ItemFinished $i) { continue }
        $bad = @(Get-DependencyClosure $i.Name $byName | Where-Object { $byName.ContainsKey($_) -and $byName[$_].Status -eq 'rejected' })
        if (-not $bad.Count -or ($i.State -eq 'Queued' -and -not $i.Stage)) { continue }
        if ($i.StageState -eq 'running') { [void]$waiting.Add("$($i.Name): goes back to Queued after this stage ($($bad[0]) was rejected)"); $requeued[$i.Name] = $true; continue }
        [void]$actions.Add((New-Action 'Requeue' @{ Item = $i.Name; Slot = $(if ($slotOf.ContainsKey($i.Name)) { $slotOf[$i.Name] } else { $null }); Reason = "$($bad[0]) was rejected" }))
        $slotOf.Remove($i.Name)
        $requeued[$i.Name] = $true
    }

    # 1. Stages in progress: leave them, resume them, or restart them (D11).
    $running = @()
    $pool = @()
    foreach ($i in $Items) {
        if ((Test-ItemFinished $i) -or ($requeued.ContainsKey($i.Name) -and $i.StageState -ne 'running')) { continue }
        if ($i.StageState -eq 'running') {
            $slot = $(if ($slotOf.ContainsKey($i.Name)) { $slotOf[$i.Name] } else { $i.Slot })
            $running += $i
            $s = Find-Session $Sessions $i.Session
            if ($s -and $s.SessionId -and $s.SessionId -ne $i.Session) { [void]$actions.Add((New-Action 'RecordSession' @{ Item = $i.Name; SessionId = $s.SessionId })) }
            $state = $(if ($s) { [string]$s.State } else { 'missing' })
            if ($state -eq 'working') { continue }
            if ($state -eq 'blocked') {
                if ($i.Status -ne 'blocked') { [void]$actions.Add((New-Action 'Blocked' @{ Item = $i.Name; Reason = "the $($i.Stage) session is waiting for an answer" })) }
                continue
            }
            if ($state -eq 'done' -and -not $limited) {
                if ($i.Status -ne 'blocked') { [void]$actions.Add((New-Action 'Blocked' @{ Item = $i.Name; Reason = "the $($i.Stage) session ended without finishing its stage" })) }
                continue
            }
            # Interrupted: a restart, a low-memory stop, the usage limit.
            if ($limited) { [void]$waiting.Add("$($i.Name): $($i.Stage) resumes after the usage limit"); continue }
            $started = $null
            if ($i.SessionAt) { try { $started = [datetime]$i.SessionAt } catch { $started = $null } }
            $resumes = [int](Get-ItemProperty $i 'resumes' 0)
            $id = $(if ($s -and $s.SessionId) { $s.SessionId } elseif ($i.Session -match '^[0-9a-f]{8}-[0-9a-f-]{27}$') { $i.Session } else { '' })
            if ($resumes -ge $script:MaxResumes) {
                if ($i.Status -ne 'blocked') { [void]$actions.Add((New-Action 'Blocked' @{ Item = $i.Name; Reason = "the $($i.Stage) stage stopped $resumes times" })) }
            } elseif ($id -and $started -and ($Now - $started) -lt $script:ResumeWindow) {
                [void]$actions.Add((New-Action 'Resume' @{ Item = $i.Name; Slot = $slot; Stage = $i.Stage; SessionId = $id }))
            } else {
                [void]$actions.Add((New-Action 'Restart' @{ Item = $i.Name; Slot = $slot; Stage = $i.Stage }))
            }
            continue
        }

        # 2. What each item not mid-stage needs next.
        $holds = $slotOf.ContainsKey($i.Name)
        $slotHeld = $(if ($holds) { $slotOf[$i.Name] } else { $null })
        $next = $null
        $forYou = ($i.State -eq 'For you' -or $i.Status -eq 'for-you')
        if ($i.State -eq 'Queued' -and -not $i.Stage) {
            $p = $(if ($projectOf.ContainsKey($i.Project)) { $projectOf[$i.Project] } else { $null })
            if ($p -and $p.State -eq 'paused') { [void]$waiting.Add("$($i.Name): $($i.Project) is paused"); continue }
            if ($i.Status -in 'waiting-decision', 'blocked') { [void]$waiting.Add("$($i.Name): $($i.Status)"); continue }
            $block = Get-DependencyBlock $i $byName
            if ($block) { [void]$waiting.Add("$($i.Name): $block"); continue }
            $next = Get-NextStage $i
        } elseif ($i.Status -eq 'option-ready') {
            continue    # built and walked through; waits for the comparison (D10), in no slot
        } elseif ($i.Status -eq 'waiting-options') {
            # D10: a choice only you can make, built as options side by side. The item waits in
            # no slot while its options are built; when all are walked through, a comparison
            # note asks you; when you tick one, it carries on in this item.
            if ($holds -and $i.StageState -ne 'running') { [void]$actions.Add((New-Action 'Release' @{ Item = $i.Name; Slot = $slotHeld })); $slotOf.Remove($i.Name) }
            $options = @($Items | Where-Object { (Get-OptionOf $_) -eq $i.Name -and $_.Status -notin 'dropped', 'rejected', 'not-chosen' })
            $comparison = @($Comparisons | Where-Object { $null -ne $_ -and $_.Item -eq $i.Name })
            if ($comparison.Count -and $comparison[0].Chosen) {
                $c = $comparison[0]
                if (-not $c.OptionItems.Contains($c.Chosen) -or -not $byName.ContainsKey([string]$c.OptionItems[$c.Chosen])) {
                    [void]$waiting.Add("$($i.Name): option $($c.Chosen) in $($c.Name) isn't one of its work items"); continue
                }
                [void]$actions.Add((New-Action 'Choose' @{ Item = $i.Name; Chosen = $c.Chosen; ChosenItem = [string]$c.OptionItems[$c.Chosen]
                    Others = @($c.OptionItems.Keys | Where-Object { $_ -ne $c.Chosen } | ForEach-Object { [string]$c.OptionItems[$_] }); Comparison = $c.Path }))
            } elseif ($comparison.Count) {
                [void]$waiting.Add("$($i.Name): waits for you to choose in $($comparison[0].Name) (D10)")
            } elseif ($options.Count -ge 2 -and -not @($options | Where-Object { $_.Status -ne 'option-ready' }).Count) {
                $list = @($options | Sort-Object { [string](Get-ItemProperty $_ 'option' '') } | ForEach-Object { @{ Name = [string](Get-ItemProperty $_ 'option' '?'); Item = $_.Name } })
                [void]$actions.Add((New-Action 'Compare' @{ Item = $i.Name; Options = $list; Question = [string](Get-ItemProperty $i 'options_question' 'which option') }))
            } else {
                $state = @($options | Sort-Object { [string](Get-ItemProperty $_ 'option' '') } | ForEach-Object {
                    "$(Get-ItemProperty $_ 'option' '?') $(if ($_.Status -eq 'option-ready') { 'ready' } elseif ($_.Status -eq 'blocked') { 'blocked' } else { 'building' })" })
                [void]$waiting.Add("$($i.Name): its options are being built ($($state -join ', ')) (D10)")
            }
            continue
        } elseif ($i.Status -in 'waiting-decision', 'blocked') {
            [void]$waiting.Add("$($i.Name): $($i.Status)"); continue
        } elseif ($i.StageState -eq 'pending') {
            $next = $i.Stage
        } elseif ($forYou) {
            if ($i.SignedOff) { $next = 'merge' }
            elseif ([int]$i.OpenTweaks -gt 0) { $next = 'tweaks' }
            else { $next = 'for-you' }
        } elseif ($i.StageState -eq 'done') {
            $next = Get-NextStage $i
            if ($i.Stage -eq 'restack' -and $next -eq 'review' -and $i.SignedOff) {
                # Your sign-off covered the code before the restack changed it (D15).
                [void]$actions.Add((New-Action 'ClearSignOff' @{ Item = $i.Name }))
            }
        } else { continue }

        # A moved base comes first: restack, then carry on with what was next (D15).
        if ($BaseMoved.ContainsKey($i.Name) -and $i.Branch -and $next -notin 'build', 'restack', 'completed') {
            [void]$actions.Add((New-Action 'SetResumeStage' @{ Item = $i.Name; Stage = $next }))
            $next = 'restack'
        }
        if ($next -eq 'for-you') {
            if (-not $forYou) { [void]$actions.Add((New-Action 'HandToYou' @{ Item = $i.Name; Slot = $slotHeld })); if ($holds) { $slotOf.Remove($i.Name) } }
            continue    # waiting for you holds no slot (D14)
        }
        if ($next -eq 'option-ready') {
            [void]$actions.Add((New-Action 'OptionReady' @{ Item = $i.Name; Slot = $slotHeld }))
            if ($holds) { $slotOf.Remove($i.Name) }
            continue
        }
        if ($next -eq 'completed') {
            [void]$actions.Add((New-Action 'Complete' @{ Item = $i.Name; Slot = $slotHeld }))
            if ($holds) { $slotOf.Remove($i.Name) }
            continue
        }
        if ($next -eq 'merge') {
            # Merges go in order: a signed-off item waits for what it's built on (D15).
            $unmerged = @($i.DependsOn | Where-Object { $byName.ContainsKey($_) -and -not ($byName[$_].State -eq 'Completed' -or $byName[$_].Status -eq 'completed') })
            if ($unmerged.Count) { [void]$waiting.Add("$($i.Name): signed off; merges after $($unmerged -join ', ') (D15)"); continue }
        }
        # Restacks go from the bottom up: nothing above a restack that's due moves first.
        $below = @(Get-DependencyClosure $i.Name $byName | Where-Object {
            $BaseMoved.ContainsKey($_) -or ($byName.ContainsKey($_) -and $byName[$_].Stage -eq 'restack' -and $byName[$_].StageState -in 'running', 'pending') })
        if ($below.Count) { [void]$waiting.Add("$($i.Name): waits for $($below[0]) to restack (D15)"); continue }
        $p = $(if ($projectOf.ContainsKey($i.Project)) { $projectOf[$i.Project] } else { $null })
        $pos = [array]::IndexOf($MasterOrder, $i.Name)
        $pool += [pscustomobject]@{
            Item = $i; Stage = $next; Continuing = $holds
            Level = $(if ($eff.ContainsKey($i.Name)) { $eff[$i.Name] } else { 3 })
            ProjectLevel = $(if ($p) { $p.Priority } else { 3 })
            Rank = $(if ($p) { $p.Rank } else { 99 })
            Keep = $(if ($holds) { 0 } else { 1 })
            Position = $(if ($pos -ge 0) { $pos } else { 99999 })
            Queued = $(if ($i.Queued) { $i.Queued } else { '9999' })
        }
    }

    # 3. Fill the slots (D14): highest priority first; on a tie the higher-priority project,
    # then rank, then an item already in a slot keeps it, then the master list, then age.
    $busy = @($running | Where-Object { $slotOf.ContainsKey($_.Name) -or $_.Slot })
    $taken = @{}
    foreach ($r in $busy) { $taken[$(if ($slotOf.ContainsKey($r.Name)) { $slotOf[$r.Name] } else { $r.Slot })] = $true }
    $open = @($letters | Where-Object { -not $taken.ContainsKey($_) })
    $picked = @()
    foreach ($c in @($pool | Sort-Object Level, ProjectLevel, Rank, Keep, Position, Queued)) {
        if ($limited) { if (-not $c.Continuing) { [void]$waiting.Add("$($c.Item.Name): $($c.Stage) waits for the usage limit") }; continue }
        if ($picked.Count -ge $open.Count) { if (-not $c.Continuing) { [void]$waiting.Add("$($c.Item.Name): $($c.Stage) waits for a slot") }; continue }
        $clash = $null
        foreach ($o in @($busy) + @($picked | ForEach-Object { $_.Item })) {
            $why = Get-Clash $c.Item $o $byName
            if ($why) { $clash = "clashes with $($o.Name): $why (D7)"; break }
        }
        if ($clash) { [void]$waiting.Add("$($c.Item.Name): $clash"); continue }
        $picked += $c
    }
    # An item at a stage boundary that wasn't picked gives its slot up (D14); nothing is
    # stopped mid-stage.
    foreach ($c in $pool) {
        if ($c.Continuing -and -not ($picked -contains $c) -and -not $limited) {
            [void]$actions.Add((New-Action 'Yield' @{ Item = $c.Item.Name; Slot = $slotOf[$c.Item.Name]; Stage = $c.Stage }))
            [void]$waiting.Add("$($c.Item.Name): gave its slot to higher-priority work; $($c.Stage) next")
        }
    }
    $mine = @($picked | Where-Object { $_.Continuing } | ForEach-Object { $slotOf[$_.Item.Name] })
    $spare = New-Object System.Collections.Queue
    foreach ($l in $open) { if ($mine -notcontains $l) { $spare.Enqueue($l) } }
    foreach ($c in $picked) {
        $slot = $(if ($c.Continuing) { $slotOf[$c.Item.Name] } else { $spare.Dequeue() })
        [void]$actions.Add((New-Action 'Start' @{ Item = $c.Item.Name; Slot = $slot; Stage = $c.Stage; Continuing = [bool]$c.Continuing; Level = $c.Level }))
    }
    [pscustomobject]@{ Actions = @($actions); Waiting = @($waiting) }
}

Export-ModuleMember -Function Get-StageModel, Get-NextStage, Get-OptionOf, Get-OpenTweakCount, Get-DependencyClosure, Get-EffectivePriority,
    Get-DependencyBlock, Get-Clash, Find-Session, Get-DispatchPlan
