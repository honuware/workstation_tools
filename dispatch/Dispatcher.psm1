# The dispatcher's run (plan D11, 2.7): read the vault, the slots, the sessions and git;
# decide (Plan.psm1); carry the actions out; then rewrite Queue.md, notify, and keep the
# machine awake while work is active.
Set-StrictMode -Version 2.0
Import-Module (Join-Path $PSScriptRoot '..\streams\Notes.psm1')
Import-Module (Join-Path $PSScriptRoot '..\streams\WorkVault.psm1')
Import-Module (Join-Path $PSScriptRoot '..\queue\GateJobs.psm1')
Import-Module (Join-Path $PSScriptRoot '..\streams\Slots.psm1')
Import-Module (Join-Path $PSScriptRoot '..\streams\Stacks.psm1')
Import-Module (Join-Path $PSScriptRoot '..\streams\Packet.psm1')
Import-Module (Join-Path $PSScriptRoot 'Plan.psm1')
Import-Module (Join-Path $PSScriptRoot 'Sessions.psm1')
Import-Module (Join-Path $PSScriptRoot 'Notify.psm1')

$script:Utf8NoBom = New-Object System.Text.UTF8Encoding($false)
$script:PromptDir = Join-Path $PSScriptRoot 'prompts'
$script:ToolsRoot = Split-Path -Parent $PSScriptRoot

# ---------------------------------------------------------------- the snapshot

function Get-DispatchSnapshot {
    <# Everything one run decides from. -ClaudeRunner reads the sessions (tests replace it). #>
    param([string]$Vault = (Get-WorkVaultPath), [datetime]$Now = (Get-Date), [scriptblock]$ClaudeRunner = ${function:Invoke-Claude},
          [string]$StateDir = (Get-DispatchStateDir))
    $items = @(Get-WorkItem -Vault $Vault)
    foreach ($i in $items) { $i | Add-Member -NotePropertyName OpenTweaks -NotePropertyValue (Get-OpenTweakCount (Read-NoteText $i.Path)) -Force }
    $repos = @(Get-RepoConfig -Vault $Vault)
    [pscustomobject]@{
        Vault       = $Vault
        Items       = $items
        Projects    = @(Get-ProjectConfig -Vault $Vault)
        Repos       = $repos
        Slots       = Get-SlotState
        Sessions    = @(Get-ClaudeSession -Runner $ClaudeRunner)
        BaseMoved   = Get-BaseMoved -Items $items -Repos $repos
        LimitUntil  = Get-UsageLimitUntil -StateDir $StateDir -Now $Now
        MasterOrder = @(Get-MasterListOrder -Vault $Vault)
        Problems    = @(Test-RepoConfig -Repos $repos -CheckGit -DefaultVolumes (Get-DefaultVolume))
        Comparisons = @(Get-ComparisonNote -Vault $Vault)
        Now         = $Now
    }
}

function Get-SnapshotPlan($Snapshot, [int]$SlotCount = 2) {
    Get-DispatchPlan -Items $Snapshot.Items -Projects $Snapshot.Projects -Slots $Snapshot.Slots -Sessions $Snapshot.Sessions `
        -BaseMoved $Snapshot.BaseMoved -Now $Snapshot.Now -LimitUntil $Snapshot.LimitUntil -MasterOrder $Snapshot.MasterOrder -SlotCount $SlotCount `
        -Comparisons $(if ($Snapshot.PSObject.Properties.Name -contains 'Comparisons') { @($Snapshot.Comparisons) } else { @() })
}

# ---------------------------------------------------------------- stage prompts

function Get-ItemText($Item, [string]$Name) {
    # A property of an item as text, '' when it has none (or no properties at all).
    if ($Item.PSObject.Properties.Name -notcontains 'Properties' -or -not $Item.Properties) { return '' }
    [string](Get-PropertyValue $Item.Properties $Name '')
}

function Get-StagePrompt {
    <# The instructions a stage's session reads (D13): its stage's prompt and the rules for
       every stage, filled in from the item. The review's never includes the item's hand-over. #>
    param([Parameter(Mandatory = $true)][string]$Stage, [Parameter(Mandatory = $true)]$Item, [Parameter(Mandatory = $true)]$Repo,
          [Parameter(Mandatory = $true)][string]$Folder, [string]$Vault = (Get-WorkVaultPath), $Moved = $null, [int]$Conflicts = 0)
    $file = Join-Path $script:PromptDir "$Stage.md"
    if (-not (Test-Path $file)) { throw "No prompt for the $Stage stage." }
    $optionOf = Get-OptionOf $Item
    $gates = $(if ($Repo.Gates) { '`gate.ps1 ' + $Repo.Gates + '`' } else { 'this repo has no gates: its own tests' })
    $walkthroughGates = $(if ($optionOf) { '**No gates** for an option of a decision: they run only on the option Mason picks (D10).' }
                          else { "**The gates** on the branch's latest commit ($gates), if they haven't run on it." })
    $values = [ordered]@{
        item = $Item.Name; note = $Item.Path; doc = $Item.Doc; phase = $Item.Phase; repo = $Repo.Name
        branch = $Item.Branch; base = $(if ($Item.Base) { $Item.Base } else { $Repo.MainBranch }); base_commit = $Item.BaseCommit
        folder = $Folder; vault = $Vault; main = $Repo.MainBranch
        gates = $gates
        base_now = $(if ($Moved) { $Moved.Commit } else { '' })
        stack_line = $(if ($Item.Base -and $Item.Base -ne $Repo.MainBranch) { " (another work item's branch: build on it, and don't change its code)" } else { '' })
        option_of = $optionOf; option = (Get-ItemText $Item 'option'); option_text = (Get-ItemText $Item 'option_text')
        question = $(if ($optionOf) { Get-ItemText (@(Get-WorkItem -Vault $Vault -Name $optionOf)[0]) 'options_question' } else { '' })
        walkthrough_gates = $walkthroughGates
        conflict_line = $(if ($Conflicts) { ", with $Conflicts files in conflict: resolve them first (``git diff --name-only --diff-filter=U``), keeping both sides' intent, and commit the merge" } else { ', cleanly' })
    }
    $text = [IO.File]::ReadAllText($file) + "`n" + [IO.File]::ReadAllText((Join-Path $script:PromptDir 'common.md'))
    foreach ($k in $values.Keys) { $text = $text.Replace("{$k}", [string]$values[$k]) }
    $text
}

function Write-StagePrompt {
    <# Writes a stage's instructions to a file and returns the short prompt pointing at it:
       PowerShell 5.1 mangles quotes in a long argument, so the session reads the file. #>
    param([Parameter(Mandatory = $true)][string]$Text, [Parameter(Mandatory = $true)][string]$Item, [Parameter(Mandatory = $true)][string]$Stage,
          [string]$StateDir = (Get-DispatchStateDir))
    $dir = Join-Path $StateDir 'prompts'
    New-Item -ItemType Directory -Force $dir | Out-Null
    $safe = ($Item -replace '[^A-Za-z0-9.-]+', '-').Trim('-')
    $path = Join-Path $dir "$safe-$Stage.md"
    [IO.File]::WriteAllText($path, $Text, $script:Utf8NoBom)
    "You are the $Stage stage of the work item $Item. Your instructions are in $path : read that file first and follow it exactly."
}

# ---------------------------------------------------------------- carrying out actions

function Get-ItemByName($Snapshot, [string]$Name) {
    $i = @(Get-WorkItem -Vault $Snapshot.Vault -Name $Name)
    if (-not $i.Count) { throw "No work item called '$Name'." }
    $i[0]
}

function Invoke-DispatchAction {
    <# Carries out one action of the plan. Returns a line for the log; notifications are
       added to -Events. #>
    param([Parameter(Mandatory = $true)]$Action, [Parameter(Mandatory = $true)]$Snapshot,
          [System.Collections.ArrayList]$Events = (New-Object System.Collections.ArrayList),
          [scriptblock]$ClaudeRunner = ${function:Invoke-Claude}, [scriptblock]$Runner = ${function:Invoke-ExternalCommand},
          [string]$StateDir = (Get-DispatchStateDir), [int]$SlotCount = 2)
    $vault = $Snapshot.Vault
    $name = $(if ($Action.PSObject.Properties.Name -contains 'Item') { $Action.Item } else { '' })
    switch ($Action.Kind) {
        'Hold' { return "Holding: $($Action.Reason)." }
        'RecordSession' { Set-WorkItemProperty -Vault $vault -Name $name -Values ([ordered]@{ session = $Action.SessionId }); return "$name's session is $($Action.SessionId)." }
        'SetResumeStage' { Set-WorkItemProperty -Vault $vault -Name $name -Values ([ordered]@{ resume_stage = $Action.Stage }); return "$name restacks, then $($Action.Stage)." }
        'ClearSignOff' {
            Set-WorkItemProperty -Vault $vault -Name $name -Values ([ordered]@{ signed_off = $false })
            [void]$Events.Add((New-DispatchEvent -Kind other -Item $name -Text "${name}: its restack changed its code, so it goes back through review; your sign-off is cleared."))
            return "$name's sign-off cleared (code changed in a restack)."
        }
        'Release' { Exit-SlotItem -Item $name -Vault $vault | Out-Null; return "$name released from slot $($Action.Slot)." }
        'FreeMigration' {
            $it = Get-ItemByName $Snapshot $name
            Remove-MigrationReservation -Repo $it.Repo -Item $name
            Set-WorkItemProperty -Vault $vault -Name $name -Values ([ordered]@{ migration = $null })
            return "$name's migration number $($it.Migration) freed (dropped)."
        }
        'Blocked' {
            Set-WorkItemProperty -Vault $vault -Name $name -Values ([ordered]@{ status = 'blocked'; blocked_reason = $Action.Reason })
            [void]$Events.Add((New-DispatchEvent -Kind blocked -Item $name -Text "$name is blocked: $($Action.Reason)."))
            return "$name blocked: $($Action.Reason)."
        }
        'Requeue' {
            $it = Get-ItemByName $Snapshot $name
            if ($Action.Slot) { Exit-SlotItem -Item $name -Vault $vault | Out-Null }
            $kept = $null
            if ($it.Branch) {
                $repo = @($Snapshot.Repos | Where-Object { $_.Name -eq $it.Repo })[0]
                $kept = "$($it.Branch)-on-rejected-base-$((Get-Date).ToString('yyyyMMdd'))"
                Invoke-Git $repo.Folder branch -m $it.Branch $kept | Out-Null
            }
            Set-WorkItemProperty -Vault $vault -Name $name -Values ([ordered]@{
                branch = $null; base = $null; base_commit = $null; stage = $null; stage_state = $null; session = $null
                session_started = $null; resume_stage = $null; previous_branch = $kept; signed_off = $false })
            Move-WorkItem -Vault $vault -Name $name -To Queued -Status queued | Out-Null
            [void]$Events.Add((New-DispatchEvent -Kind other -Item $name -Text "$name went back to Queued: $($Action.Reason). Its branch is kept as $kept."))
            return "$name requeued ($($Action.Reason)); branch kept as $kept."
        }
        'Yield' {
            Exit-SlotItem -Item $name -Vault $vault | Out-Null
            Set-WorkItemProperty -Vault $vault -Name $name -Values ([ordered]@{ stage = $Action.Stage; stage_state = 'pending' })
            return "$name gave slot $($Action.Slot) to higher-priority work; $($Action.Stage) waits."
        }
        'HandToYou' {
            if ($Action.Slot) { Exit-SlotItem -Item $name -Vault $vault | Out-Null }
            Move-WorkItem -Vault $vault -Name $name -To 'For you' -Status 'for-you' | Out-Null
            Set-WorkItemProperty -Vault $vault -Name $name -Values ([ordered]@{ for_you_since = $Snapshot.Now.ToString('s') })
            [void]$Events.Add((New-DispatchEvent -Kind ready -Item $name -Text "$name is ready for you."))
            return "$name is ready for you."
        }
        'Complete' {
            $it = Get-ItemByName $Snapshot $name
            if ($Action.Slot -and $it.Slot) { Exit-SlotItem -Item $name -Vault $vault | Out-Null }
            Move-WorkItem -Vault $vault -Name $name -To Completed -When $Snapshot.Now -Status completed | Out-Null
            Set-WorkItemProperty -Vault $vault -Name $name -Values ([ordered]@{ completed_on = $Snapshot.Now.ToString('yyyy-MM-dd') })
            [void]$Events.Add((New-DispatchEvent -Kind merged -Item $name -Text "$name merged."))
            return "$name completed."
        }
        'OptionReady' {
            if ($Action.Slot) { Exit-SlotItem -Item $name -Vault $vault | Out-Null }
            Set-WorkItemProperty -Vault $vault -Name $name -Values ([ordered]@{ status = 'option-ready' })
            return "$name is built and walked through; it waits for its comparison (D10)."
        }
        'Compare' {
            $parent = Get-ItemByName $Snapshot $name
            $decision = @(Get-OptionDecisionLines -Item $parent -Options $Action.Options -Snapshot $Snapshot)
            $path = New-ComparisonNote -Vault $vault -Title "${name}: $($Action.Question)" -Options @($Action.Options) -Item $name -Decision $decision
            return "$name's options compared in $(Split-Path -Leaf $path)."
        }
        'Choose' { return Invoke-OptionChoice -Action $Action -Snapshot $Snapshot -Events $Events }
        { $_ -in 'Start', 'Restart', 'Resume' } {
            return Start-ActionStage -Action $Action -Snapshot $Snapshot -ClaudeRunner $ClaudeRunner -Runner $Runner -StateDir $StateDir -SlotCount $SlotCount
        }
    }
    throw "No such action: $($Action.Kind)."
}

function Get-OptionDecisionLines {
    <# The comparison note's "The decision" (D10): the question, each option as its stage was
       asked to build it, and the default, from options.ps1's properties. #>
    param([Parameter(Mandatory = $true)]$Item, [Parameter(Mandatory = $true)][object[]]$Options, [Parameter(Mandatory = $true)]$Snapshot)
    $lines = @("**For** [[$($Item.Name)]]: $(Get-PropertyValue $Item.Properties 'options_question' '')", '')
    foreach ($o in $Options) {
        $opt = @($Snapshot.Items | Where-Object { $_.Name -eq $o.Item })
        $what = $(if ($opt.Count) { [string](Get-PropertyValue $opt[0].Properties 'option_text' '') } else { '' })
        $lines += "- **Option $($o.Name):** $(ConvertTo-SafeMarkdown $what)"
    }
    $default = [string](Get-PropertyValue $Item.Properties 'options_default' '')
    if ($default) { $lines += @('', "**My default:** $(ConvertTo-SafeMarkdown $default)") }
    $lines
}

function Invoke-OptionChoice {
    <# You ticked an option in a comparison note (D10): the item's branch moves up to the chosen
       option's (which was built on it), every option's branch is deleted, the options are filed
       as chosen or not, the comparison note goes to Completed\, and the item carries on with
       the rest of its build. #>
    param([Parameter(Mandatory = $true)]$Action, [Parameter(Mandatory = $true)]$Snapshot, [System.Collections.ArrayList]$Events)
    $vault = $Snapshot.Vault
    $name = $Action.Item
    $parent = Get-ItemByName $Snapshot $name
    $chosen = Get-ItemByName $Snapshot $Action.ChosenItem
    $repo = @($Snapshot.Repos | Where-Object { $_.Name -eq $parent.Repo })
    if (-not $repo.Count) { throw "$name's repo '$($parent.Repo)' has no repo note." }
    $folder = $repo[0].Folder
    if (-not $parent.Branch -or -not $chosen.Branch) { throw "$name or $($chosen.Name) has no branch." }
    # @(...): one line of output comes back as a string, and [0] would take its first letter.
    $old = @(Invoke-Git $folder rev-parse --verify "refs/heads/$($parent.Branch)")[0]
    $new = @(Invoke-Git $folder rev-parse --verify "refs/heads/$($chosen.Branch)")[0]
    try { Invoke-Git $folder merge-base --is-ancestor $old $new | Out-Null }
    catch { throw "$($chosen.Branch) isn't built on $($parent.Branch) as it is now, so it can't carry on there: $($_.Exception.Message)" }
    # Only moves the branch forward (the old value is checked), and never a checked-out one:
    # the item and its options are in no slot by now.
    Invoke-Git $folder update-ref "refs/heads/$($parent.Branch)" $new $old | Out-Null
    $when = $Snapshot.Now
    foreach ($o in @($Action.ChosenItem) + @($Action.Others)) {
        $it = Get-ItemByName $Snapshot $o
        if ($it.Slot) { Exit-SlotItem -Item $o -Vault $vault | Out-Null }
        if ($it.Branch) { try { Invoke-Git $folder branch -D $it.Branch | Out-Null } catch { } }
        if ($it.Migration) { Remove-MigrationReservation -Repo $it.Repo -Item $o }
        $status = $(if ($o -eq $Action.ChosenItem) { 'chosen' } else { 'not-chosen' })
        Move-WorkItem -Vault $vault -Name $o -To Completed -When $when -Status $status | Out-Null
        Set-WorkItemProperty -Vault $vault -Name $o -Values ([ordered]@{ branch = $null; migration = $null; completed_on = $when.ToString('yyyy-MM-dd') })
    }
    # The comparison note is filed with the completed work of the month.
    if ($Action.Comparison -and (Test-Path -LiteralPath $Action.Comparison)) {
        $dir = Join-Path $vault ('Completed\{0:yyyy}\{0:MM}' -f $when)
        New-Item -ItemType Directory -Force $dir | Out-Null
        $dest = Join-Path $dir (Split-Path -Leaf $Action.Comparison)
        if (-not (Test-Path -LiteralPath $dest)) { Move-Item -LiteralPath $Action.Comparison -Destination $dest } else { $dest = $Action.Comparison }
        Set-NoteProperty -Path $dest -Values ([ordered]@{ chosen = $Action.Chosen; decided_on = $when.ToString('yyyy-MM-dd') })
    }
    Set-WorkItemProperty -Vault $vault -Name $name -Values ([ordered]@{
        status = 'active'; stage = 'build'; stage_state = 'pending'; chosen_option = "$($Action.Chosen): $(Get-PropertyValue $chosen.Properties 'option_text' '')" })
    $text = Read-NoteText $parent.Path
    $line = "**You chose option $($Action.Chosen)** on $($when.ToString('M/d/yyyy')) ([[$($Action.ChosenItem)]]): its code is now on ``$($parent.Branch)``, and the build carries on from there."
    Set-NoteSection -Path $parent.Path -Heading 'Options' -Lines @(Get-OptionsSectionLines -Text $text -Add $line) | Out-Null
    [void]$Events.Add((New-DispatchEvent -Kind other -Item $name -Text "${name}: you chose option $($Action.Chosen); it carries on."))
    "$name carries on with option $($Action.Chosen) ($($Action.ChosenItem)); $(@($Action.Others).Count) other option(s) deleted."
}

function Get-OptionsSectionLines {
    <# The note's ## Options lines, with -Add at the end. #>
    param([AllowEmptyString()][string]$Text, [string]$Add)
    $m = [regex]::Match($Text, '(?ms)^## Options\s*$\r?\n(.*?)(?=^## |\z)')
    $lines = @($(if ($m.Success) { $m.Groups[1].Value.TrimEnd() -split '\r?\n' } else { @() }))
    @($lines | Where-Object { $null -ne $_ }) + @('', $Add)
}

function Start-ActionStage {
    param($Action, $Snapshot, [scriptblock]$ClaudeRunner, [scriptblock]$Runner, [string]$StateDir, [int]$SlotCount)
    $vault = $Snapshot.Vault
    $name = $Action.Item
    $it = Get-ItemByName $Snapshot $name
    $repo = @($Snapshot.Repos | Where-Object { $_.Name -eq $it.Repo })
    if (-not $repo.Count) { throw "$name's repo '$($it.Repo)' has no repo note." }
    $repo = $repo[0]
    if (@($Snapshot.Problems | Where-Object { $_ -like "$($repo.Name):*" }).Count) { throw "$($repo.Name)'s repo note has problems (see Queue.md)." }
    $project = @($Snapshot.Projects | Where-Object { $_.Name -eq $it.Project })
    $project = $(if ($project.Count) { $project[0] } else { $null })

    if ($Action.Kind -eq 'Resume') {
        $short = Resume-StageSession -SessionId $Action.SessionId -RepoFolder $repo.Folder -Runner $ClaudeRunner
        Set-WorkItemProperty -Vault $vault -Name $name -Values ([ordered]@{
            session_started = $Snapshot.Now.ToString('s'); resumes = ([int](Get-PropertyValue $it.Properties 'resumes' 0) + 1); status = 'active' })
        return "$name's $($Action.Stage) resumed ($short)."
    }

    $slot = $Action.Slot
    if (-not $it.Slot) {
        Enter-SlotItem -Item $name -Slot $slot -Vault $vault -SlotCount $SlotCount -Runner $Runner | Out-Null
        $it = Get-ItemByName $Snapshot $name
    }
    if ($it.State -ne 'Active') { Move-WorkItem -Vault $vault -Name $name -To Active -Status active | Out-Null; $it = Get-ItemByName $Snapshot $name }
    $folder = (Get-SlotAllocation -Repo $repo -Slot $it.Slot).Folder
    $moved = $(if ($Snapshot.BaseMoved.ContainsKey($name)) { $Snapshot.BaseMoved[$name] } else { $null })
    if ($Action.Stage -eq 'restack' -and $moved -and $moved.Base -ne $it.Base) {
        Set-WorkItemProperty -Vault $vault -Name $name -Values ([ordered]@{ base = $moved.Base }); $it = Get-ItemByName $Snapshot $name
    }
    $conflicts = 0
    if ($Action.Stage -eq 'merge') { $conflicts = @(Start-ItemMerge -Item $name -Vault $vault).Count }
    $model = Get-StageModel -Stage $Action.Stage -Project $project -Conflicts:($conflicts -gt 0)
    $text = Get-StagePrompt -Stage $Action.Stage -Item $it -Repo $repo -Folder $folder -Vault $vault -Moved $moved -Conflicts $conflicts
    $prompt = Write-StagePrompt -Text $text -Item $name -Stage $Action.Stage -StateDir $StateDir
    $session = Start-StageSession -RepoFolder $repo.Folder -SlotFolder $folder -Slot $it.Slot -RepoShortName $repo.ShortName `
        -Model $model.Model -Effort $model.Effort -Name "$name · $($Action.Stage)" -Prompt $prompt -StateDir $StateDir -Runner $ClaudeRunner
    Set-WorkItemProperty -Vault $vault -Name $name -Values ([ordered]@{
        stage = $Action.Stage; stage_state = 'running'; session = $session; session_started = $Snapshot.Now.ToString('s')
        resumes = 0; status = 'active'; blocked_reason = $null; code_changed = $null })
    $notice = Get-StackNotice -Item (Get-ItemByName $Snapshot $name) -MainBranch $repo.MainBranch -Moved $(if ($Action.Stage -eq 'restack') { $moved } else { $null })
    Set-StackNotice -Path $it.Path -Lines $notice
    "$name's $($Action.Stage) started in slot $($it.Slot) ($($model.Model), $($model.Effort); session $session)."
}

function Get-SlotFolderMap {
    <# Each slotted item's worktree folder -> the item, so a guard refusal can name its item. #>
    param([Parameter(Mandatory = $true)]$Snapshot)
    $map = @{}
    foreach ($i in @($Snapshot.Items | Where-Object { $_.Slot })) {
        $repo = @($Snapshot.Repos | Where-Object { $_.Name -eq $i.Repo })
        if (-not $repo.Count) { continue }
        try { $map[(Get-SlotAllocation -Repo $repo[0] -Slot $i.Slot).Folder] = $i.Name } catch { }
    }
    $map
}

# ---------------------------------------------------------------- Queue.md

function Get-QueueText {
    <# What Queue.md lists (D4): what's waiting for you, oldest first, then decisions, blocked
       items, a usage-limit hold, repo-note problems, and why the rest are waiting. #>
    param([Parameter(Mandatory = $true)]$Snapshot, [Parameter(Mandatory = $true)]$Plan, [AllowEmptyCollection()]$Held = @())
    $lines = @()
    # Review notes and open comparisons (D10), oldest first.
    $mine = @()
    foreach ($i in @($Snapshot.Items | Where-Object { $_.State -eq 'For you' -and $_.Status -eq 'for-you' })) {
        $what = $(if ($i.SignedOff) { 'signed off; merging' } elseif ($i.OpenTweaks) { "your $($i.OpenTweaks) tweaks are being made" } else { 'ready to review' })
        $since = [string](Get-PropertyValue $i.Properties 'for_you_since' '')
        $mine += [pscustomobject]@{ Since = $since; Line = "- [[$($i.Name)]]: $what (since $(if ($since) { $since } else { '?' }))" }
    }
    $comparisons = $(if ($Snapshot.PSObject.Properties.Name -contains 'Comparisons') { @($Snapshot.Comparisons) } else { @() })
    foreach ($c in @($comparisons | Where-Object { -not $_.Chosen })) {
        $mine += [pscustomobject]@{ Since = $c.Created; Line = "- [[$($c.Name)]]: choose between $(@($c.Options).Count) options (since $(if ($c.Created) { $c.Created } else { '?' }))" }
    }
    foreach ($m in @($mine | Sort-Object { if ($_.Since) { $_.Since } else { '9999' } })) { $lines += $m.Line }
    foreach ($i in @($Snapshot.Items | Where-Object { $_.Status -eq 'waiting-decision' })) { $lines += "- [[$($i.Name)]]: a decision is waiting (see its note's Decision needed)" }
    foreach ($i in @($Snapshot.Items | Where-Object { $_.Status -eq 'blocked' })) { $lines += "- [[$($i.Name)]]: blocked: $(Get-PropertyValue $i.Properties 'blocked_reason' 'see its note')" }
    foreach ($a in @($Plan.Actions | Where-Object { $_.Kind -eq 'Hold' })) { $lines += "- Nothing new starts: $($a.Reason)." }
    foreach ($p in $Snapshot.Problems) { $lines += "- A repo note needs fixing: $(ConvertTo-SafeMarkdown $p)" }
    if (-not $lines.Count) { $lines += 'Nothing waiting.' }
    $lines += @(Get-HeldQueueLines -Held $Held)
    if ($Plan.Waiting.Count) {
        $lines += ''
        $lines += '**Not started yet, and why:**'
        foreach ($w in $Plan.Waiting) { $lines += "- $(ConvertTo-SafeMarkdown $w)" }
    }
    $lines += ''
    $lines += "*Updated $($Snapshot.Now.ToString('M/d h:mm tt')) by the dispatcher.*"
    $lines -join "`n"
}

function Write-QueueNote {
    param([Parameter(Mandatory = $true)][string]$Vault, [Parameter(Mandatory = $true)][string]$Text)
    $path = Join-Path $Vault 'Queue.md'
    $old = $(if (Test-Path $path) { Read-NoteText $path } else { "# Queue`n`n<!-- queue:start -->`n<!-- queue:end -->`n" })
    if ($old -notmatch '<!-- queue:start -->') { $old = $old.TrimEnd() + "`n`n<!-- queue:start -->`n<!-- queue:end -->`n" }
    $new = [regex]::Replace($old, '(?s)<!-- queue:start -->.*?<!-- queue:end -->', { param($m) "<!-- queue:start -->`n$Text`n<!-- queue:end -->" })
    if ($new -ne $old) { Write-NoteText $path $new }
}

# ---------------------------------------------------------------- restarts, sleep (notifications: Notify.psm1)

function Get-BackNotice {
    <# The one notification after a gap (D11): the machine restarted since the last run, or no
       run for 30 minutes while there was work. $null otherwise. #>
    param($LastRun, [datetime]$BootTime, [datetime]$Now, [int]$Resumed, [bool]$WorkPending)
    if ($null -eq $LastRun) { return $null }
    $last = [datetime]$LastRun
    $restarted = $BootTime -gt $last
    $gap = ($Now - $last) -gt [TimeSpan]::FromMinutes(30)
    if (-not $restarted -and -not ($gap -and $WorkPending)) { return $null }
    $what = $(if ($Resumed -eq 1) { 'resumed 1 stage' } else { "resumed $Resumed stages" })
    $(if ($restarted) { "Back after a restart: $what." } else { "Back after a gap of $([int]($Now - $last).TotalMinutes) minutes: $what." })
}

function Update-KeepAwake {
    <# While work is active, keeps the machine from sleeping (keep_awake.ps1, which stops by
       itself 15 minutes after the last run that asked); lets it sleep when everything is
       waiting on you (D11). #>
    param([Parameter(Mandatory = $true)][bool]$Active, [string]$StateDir = (Get-DispatchStateDir), [datetime]$Now = (Get-Date),
          [switch]$NoStart)
    $flag = Join-Path $StateDir 'keep_awake.json'
    if (-not $Active) { if (Test-Path $flag) { Remove-Item -LiteralPath $flag -Force }; return 'sleep allowed' }
    $pidFile = Join-Path $StateDir 'keep_awake.pid'
    [IO.File]::WriteAllText($flag, ([ordered]@{ until = $Now.AddMinutes(15).ToString('s') } | ConvertTo-Json), $script:Utf8NoBom)
    $alive = $false
    if (Test-Path $pidFile) {
        $p = Get-Process -Id ([int]([IO.File]::ReadAllText($pidFile).Trim())) -ErrorAction SilentlyContinue
        $alive = [bool]$p
    }
    if (-not $alive -and -not $NoStart) {
        $proc = Start-Process -FilePath 'powershell.exe' -WindowStyle Hidden -PassThru -ArgumentList @(
            '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', "`"$(Join-Path $PSScriptRoot 'keep_awake.ps1')`"", '-StateDir', "`"$StateDir`"")
        [IO.File]::WriteAllText($pidFile, [string]$proc.Id, $script:Utf8NoBom)
    }
    'kept awake'
}

# ---------------------------------------------------------------- the scheduled task

function Get-DispatcherTask {
    <# What Task Scheduler runs (D11): dispatch.ps1, hidden, when you log on and every five
       minutes; one run at a time; never on a timer before log-on (Docker and your sign-in
       aren't there yet). #>
    param([string]$ToolsRoot = $script:ToolsRoot)
    $vbs = Join-Path $ToolsRoot 'dispatch\run_hidden.vbs'
    [pscustomobject]@{
        Name        = 'Workstation tools dispatcher'
        Execute     = 'wscript.exe'
        Argument    = "`"$vbs`" `"$(Join-Path $ToolsRoot 'dispatch\dispatch.ps1')`""
        Interval    = [TimeSpan]::FromMinutes(5)
        AtLogOn     = $true
        TimeLimit   = [TimeSpan]::FromMinutes(30)
        Multiple    = 'IgnoreNew'
    }
}

Export-ModuleMember -Function Get-DispatchSnapshot, Get-SnapshotPlan, Get-StagePrompt, Write-StagePrompt, Invoke-DispatchAction, Get-SlotFolderMap,
    Get-QueueText, Write-QueueNote, Get-BackNotice, Update-KeepAwake, Get-DispatcherTask
