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
        -BaseMoved $Snapshot.BaseMoved -Now $Snapshot.Now -LimitUntil $Snapshot.LimitUntil -MasterOrder $Snapshot.MasterOrder -SlotCount $SlotCount
}

# ---------------------------------------------------------------- stage prompts

function Get-StagePrompt {
    <# The instructions a stage's session reads (D13): its stage's prompt and the rules for
       every stage, filled in from the item. The review's never includes the item's hand-over. #>
    param([Parameter(Mandatory = $true)][string]$Stage, [Parameter(Mandatory = $true)]$Item, [Parameter(Mandatory = $true)]$Repo,
          [Parameter(Mandatory = $true)][string]$Folder, [string]$Vault = (Get-WorkVaultPath), $Moved = $null, [int]$Conflicts = 0)
    $file = Join-Path $script:PromptDir "$Stage.md"
    if (-not (Test-Path $file)) { throw "No prompt for the $Stage stage." }
    $values = [ordered]@{
        item = $Item.Name; note = $Item.Path; doc = $Item.Doc; phase = $Item.Phase; repo = $Repo.Name
        branch = $Item.Branch; base = $(if ($Item.Base) { $Item.Base } else { $Repo.MainBranch }); base_commit = $Item.BaseCommit
        folder = $Folder; vault = $Vault; main = $Repo.MainBranch
        gates = $(if ($Repo.Gates) { "``gate.ps1 $($Repo.Gates)``" } else { 'this repo has no gates: its own tests' })
        base_now = $(if ($Moved) { $Moved.Commit } else { '' })
        stack_line = $(if ($Item.Base -and $Item.Base -ne $Repo.MainBranch) { " (another work item's branch: build on it, and don't change its code)" } else { '' })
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
            [void]$Events.Add("${name}: its restack changed its code, so it goes back through review; your sign-off is cleared.")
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
            [void]$Events.Add("$name is blocked: $($Action.Reason).")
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
            [void]$Events.Add("$name went back to Queued: $($Action.Reason). Its branch is kept as $kept.")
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
            [void]$Events.Add("$name is ready for you.")
            return "$name is ready for you."
        }
        'Complete' {
            $it = Get-ItemByName $Snapshot $name
            if ($Action.Slot -and $it.Slot) { Exit-SlotItem -Item $name -Vault $vault | Out-Null }
            Move-WorkItem -Vault $vault -Name $name -To Completed -When $Snapshot.Now -Status completed | Out-Null
            [void]$Events.Add("$name merged.")
            return "$name completed."
        }
        { $_ -in 'Start', 'Restart', 'Resume' } {
            return Start-ActionStage -Action $Action -Snapshot $Snapshot -ClaudeRunner $ClaudeRunner -Runner $Runner -StateDir $StateDir -SlotCount $SlotCount
        }
    }
    throw "No such action: $($Action.Kind)."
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

# ---------------------------------------------------------------- Queue.md

function Get-QueueText {
    <# What Queue.md lists (D4): what's waiting for you, oldest first, then decisions, blocked
       items, a usage-limit hold, repo-note problems, and why the rest are waiting. #>
    param([Parameter(Mandatory = $true)]$Snapshot, [Parameter(Mandatory = $true)]$Plan)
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

# ---------------------------------------------------------------- notifications, restarts, sleep

function Send-Notification {
    <# A desktop notification, and a line in the dispatcher's notification log. (Your phone and
       the quiet hours come with Remote Control in Phase 4.) #>
    param([Parameter(Mandatory = $true)][string]$Text, [string]$StateDir = (Get-DispatchStateDir))
    Add-Content -Path (Join-Path $StateDir 'notifications.log') -Value "$((Get-Date).ToString('s')) $Text" -Encoding UTF8
    try {
        [void][Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime]
        $xml = [Windows.UI.Notifications.ToastNotificationManager]::GetTemplateContent([Windows.UI.Notifications.ToastTemplateType]::ToastText02)
        $texts = $xml.GetElementsByTagName('text')
        [void]$texts.Item(0).AppendChild($xml.CreateTextNode('Work streams'))
        [void]$texts.Item(1).AppendChild($xml.CreateTextNode($Text))
        $toast = New-Object Windows.UI.Notifications.ToastNotification $xml
        $app = '{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\WindowsPowerShell\v1.0\powershell.exe'
        [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($app).Show($toast)
    } catch { }
}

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

Export-ModuleMember -Function Get-DispatchSnapshot, Get-SnapshotPlan, Get-StagePrompt, Write-StagePrompt, Invoke-DispatchAction,
    Get-QueueText, Write-QueueNote, Send-Notification, Get-BackNotice, Update-KeepAwake, Get-DispatcherTask
