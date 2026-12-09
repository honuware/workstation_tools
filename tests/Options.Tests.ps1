# D10's options, end to end on a scratch world (Phase 5): a build asks for options; each is
# built on the item's branch and walked through; the comparison note asks you; the one you tick
# carries on in the item, and the others are deleted. Claude Code is replaced by a recorder.
$root = Split-Path -Parent $PSScriptRoot
Import-Module (Join-Path $root 'streams\Notes.psm1') -Force
Import-Module (Join-Path $root 'streams\WorkVault.psm1') -Force
Import-Module (Join-Path $root 'queue\GateJobs.psm1') -Force
Import-Module (Join-Path $root 'streams\Slots.psm1') -Force
Import-Module (Join-Path $root 'streams\Stacks.psm1') -Force
Import-Module (Join-Path $root 'streams\Packet.psm1') -Force
Import-Module (Join-Path $root 'streams\Options.psm1') -Force
Import-Module (Join-Path $root 'dispatch\Plan.psm1') -Force
Import-Module (Join-Path $root 'dispatch\Sessions.psm1') -Force
Import-Module (Join-Path $root 'dispatch\Notify.psm1') -Force
Import-Module (Join-Path $root 'dispatch\Dispatcher.psm1') -Force
. (Join-Path $PSScriptRoot 'helpers\ScratchWorld.ps1')

$script:ClaudeCalls = New-Object System.Collections.ArrayList
$script:NextId = 0
$fakeClaude = {
    param([string[]]$ArgList, [string]$Directory)
    [void]$script:ClaudeCalls.Add([pscustomobject]@{ Args = $ArgList; Dir = $Directory })
    if ($ArgList[0] -eq 'agents') { return '[]' }
    $script:NextId++
    "backgrounded · 0b7100$($script:NextId)"
}
function Invoke-Run([datetime]$At, [string]$State, [System.Collections.ArrayList]$Events = (New-Object System.Collections.ArrayList)) {
    $snap = Get-DispatchSnapshot -Now $At -ClaudeRunner $fakeClaude -StateDir $State
    $plan = Get-SnapshotPlan $snap
    $log = foreach ($a in $plan.Actions) { Invoke-DispatchAction -Action $a -Snapshot $snap -Events $Events -ClaudeRunner $fakeClaude -Runner $script:RecordingRunner -StateDir $State }
    [pscustomobject]@{ Plan = $plan; Log = @($log) }
}
function New-FakeRun([string]$Vault, [string]$Item) {
    $dir = Join-Path $Vault "media\$Item\run-1"
    New-Item -ItemType Directory -Force $dir | Out-Null
    [IO.File]::WriteAllText((Join-Path $dir 'walkthrough.json'), (@{ recording = 'walkthrough.mp4'; steps = @(@{ id = 'A1'; text = 'Open Classes.'; part = 'A'; shots = @('01-a1.png') }) } | ConvertTo-Json -Depth 5))
}
function Get-Kinds2($Plan) { @($Plan.Actions | ForEach-Object { "$($_.Kind) $($_.Item)" }) }
function Get-Head([string]$Folder, [string]$Ref) { @(Invoke-ScratchGit $Folder rev-parse $Ref)[0] }

Describe 'Asking for options (options.ps1)' {
    $w = New-ScratchWorld (Join-Path $TestDrive 'o1')
    New-ScratchItem -World $w.Root -Name 'No branch' -State Active
    New-ScratchItem -World $w.Root -Name 'Has branch' -State Active -Extra @{ branch = 'claude/ky/has-branch'; priority = '1 Urgent' }
    It 'refuses one option or four, letters out of order, a default that isn''t an option, and an item with nothing built' {
        { New-DecisionOption -Item 'Has branch' -Question 'Q' -Option 'A=x' } | Should Throw 'two or three options'
        { New-DecisionOption -Item 'Has branch' -Question 'Q' -Option 'A=1', 'B=2', 'C=3', 'D=4' } | Should Throw 'two or three options'
        { New-DecisionOption -Item 'Has branch' -Question 'Q' -Option 'A=1', 'C=2' } | Should Throw 'should be B'
        { New-DecisionOption -Item 'Has branch' -Question 'Q' -Option 'A=1', 'B=2' -Default 'C: no' } | Should Throw 'isn''t one of the options'
        { New-DecisionOption -Item 'No branch' -Question 'Q' -Option 'A=1', 'B=2' } | Should Throw 'has no branch yet'
    }
    It 'queues an option each, built on the item, with its project, repo, phase and priority' {
        Add-Content -LiteralPath (Join-Path $w.Vault 'Active\Has branch.md') "`n## What I did and why`n"
        $out = & powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $root 'options.ps1') -Item 'Has branch' -Question 'Where Book goes' `
            -A 'On the class card' -B 'On its own page' -Default 'A: one tap from the list' -Vault $w.Vault
        $LASTEXITCODE | Should Be 0
        ($out -join "`n") | Should Match 'its options are queued: Has branch option A, Has branch option B'
        $a = @(Get-WorkItem -Vault $w.Vault -Name 'Has branch option A')[0]
        $a.State | Should Be 'Queued'
        $a.DependsOn | Should Be @('Has branch')
        $a.Repo | Should Be 'knottyyoga'
        $a.Project | Should Be 'Knotty Yoga'
        $a.Phase | Should Be '13.2'
        $a.Priority | Should Be 1
        Get-OptionOf $a | Should Be 'Has branch'
        $a.Properties['option_text'] | Should Be 'On the class card'
        (Read-NoteText (Join-Path $w.Vault 'Work items.md')) | Should Match '\[\[Queued/Has branch option B\|Has branch option B\]\] · Queued'
    }
    It 'puts the item in waiting-options, with the decision near the top of its note' {
        $it = @(Get-WorkItem -Vault $w.Vault -Name 'Has branch')[0]
        $it.Status | Should Be 'waiting-options'
        $it.Properties['options_question'] | Should Be 'Where Book goes'
        $text = Read-NoteText $it.Path
        $text | Should Match '(?s)## Options\r?\n\*\*Decision \(D10\):\*\* Where Book goes\r?\n\r?\n- \*\*Option A:\*\* On the class card \(\[\[Has branch option A\]\]\).*\*\*My default:\*\* A: one tap from the list'
        $text.IndexOf('## Options') | Should BeLessThan $text.IndexOf('## What I did and why')
        { New-DecisionOption -Item 'Has branch' -Question 'Q' -Option 'A=1', 'B=2' -Vault $w.Vault } | Should Throw 'already waiting on options'
    }
    Remove-ScratchWorld
}

Describe 'Options from the build to your choice, on a scratch world' {
    $w = New-ScratchWorld (Join-Path $TestDrive 'o2')
    $state = Join-Path $w.Root 'state\dispatch'
    New-Item -ItemType Directory -Force $state | Out-Null
    New-ScratchItem -World $w.Root -Name 'Beta 11.4'
    $t = [datetime]'2026-12-09T14:00:00'
    $slotA = Join-Path $w.Worktrees 'ky\a'
    $slotB = Join-Path $w.Worktrees 'ky\b'
    It 'starts the build, which commits and asks for options' {
        (Invoke-Run $t $state).Log[0] | Should Match 'Beta 11.4''s build started in slot a'
        Add-ScratchCommit $slotA 'ui/classes.ts' 'shared work' 'Shared work before the choice' | Out-Null
        New-DecisionOption -Item 'Beta 11.4' -Question 'Where Book goes' -Option 'A=On the class card', 'B=On its own page' -Default 'A' | Out-Null
        Set-WorkItemProperty -Name 'Beta 11.4' -Values ([ordered]@{ stage_state = 'done' })
    }
    It 'frees the item''s slot and builds both options side by side, each on the item''s branch' {
        $r = Invoke-Run $t.AddHours(1) $state
        (Get-Kinds2 $r.Plan) | Should Be @('Release Beta 11.4', 'Start Beta 11.4 option A', 'Start Beta 11.4 option B')
        $a = @(Get-WorkItem -Name 'Beta 11.4 option A')[0]
        $a.Stage | Should Be 'option'
        $a.Branch | Should Be 'claude/ky/beta-11.4-option-a'
        $a.Base | Should Be 'claude/ky/beta-11.4'
        Get-Head $w.Ky $a.Branch | Should Be (Get-Head $w.Ky 'claude/ky/beta-11.4')
        $prompt = @($script:ClaudeCalls | Where-Object { $_.Args[0] -eq '--bg' -and ($_.Args -join ' ') -match 'option A · option' })[0]
        ($prompt.Args -join ' ') | Should Match '--model sonnet --effort high'
        $file = [regex]::Match($prompt.Args[-1], 'instructions are in (.*?) :').Groups[1].Value
        $text = Get-Content $file -Raw
        $text | Should Match '# Build option A of Beta 11\.4''s decision'
        $text | Should Match '\*\*Where Book goes\*\*'
        $text | Should Match 'option A: On the class card'
        $text | Should Not Match '\{[a-z_]+\}'
    }
    It 'walks each through with no gates, then frees its slot' {
        Add-ScratchCommit $slotA 'ui/card.ts' 'book on the card' 'Option A' | Out-Null
        Add-ScratchCommit $slotB 'ui/page.ts' 'book on a page' 'Option B' | Out-Null
        foreach ($o in 'A', 'B') { Set-WorkItemProperty -Name "Beta 11.4 option $o" -Values ([ordered]@{ stage_state = 'done' }) }
        $r = Invoke-Run $t.AddHours(2) $state
        @($r.Log | Where-Object { $_ -match 'walkthrough started' }).Count | Should Be 2
        $file = [regex]::Match(@($script:ClaudeCalls | Where-Object { ($_.Args -join ' ') -match 'option B · walkthrough' })[0].Args[-1], 'instructions are in (.*?) :').Groups[1].Value
        Get-Content $file -Raw | Should Match '\*\*No gates\*\* for an option'
        foreach ($o in 'A', 'B') { Set-WorkItemProperty -Name "Beta 11.4 option $o" -Values ([ordered]@{ stage_state = 'done' }); New-FakeRun $w.Vault "Beta 11.4 option $o" }
        (Invoke-Run $t.AddHours(3) $state).Log -join "`n" | Should Match 'option B is built and walked through'
        @(Get-WorkItem -Name 'Beta 11.4 option A')[0].Status | Should Be 'option-ready'
        (Get-SlotState)['a'] | Should BeNullOrEmpty
    }
    It 'then writes the comparison note, which tells you once' {
        $events = New-Object System.Collections.ArrayList
        (Invoke-Run $t.AddHours(4) $state $events).Log | Should Match 'options compared in Beta 11\.4- Where Book goes\.md'
        $c = @(Get-ComparisonNote -Vault $w.Vault)
        $c.Count | Should Be 1
        $c[0].Item | Should Be 'Beta 11.4'
        ($c[0].OptionItems.Values -join '|') | Should Be 'Beta 11.4 option A|Beta 11.4 option B'
        $text = Read-NoteText $c[0].Path
        $text | Should Match '- \*\*Option A:\*\* On the class card'
        $text | Should Match '\*\*My default:\*\* A'
        $d = @(Get-DecisionEvent -Items @(Get-WorkItem) -Comparisons $c -StateDir $state)
        $d[0].Text | Should Be 'Beta 11.4- Where Book goes: choose between 2 options.'
        (Invoke-Run $t.AddHours(5) $state).Plan.Waiting -join "`n" | Should Match 'waits for you to choose in Beta 11\.4- Where Book goes'
    }
    It 'carries on with the option you tick: the item''s branch moves up to it, and the others are deleted' {
        $optionB = Get-Head $w.Ky 'claude/ky/beta-11.4-option-b'
        $c = @(Get-ComparisonNote -Vault $w.Vault)[0]
        [IO.File]::WriteAllText($c.Path, ([IO.File]::ReadAllText($c.Path) -replace '- \[ \] Option B:', '- [x] Option B:'))
        $events = New-Object System.Collections.ArrayList
        $r = Invoke-Run $t.AddHours(6) $state $events
        ($r.Log -join "`n") | Should Match 'Beta 11.4 carries on with option B \(Beta 11.4 option B\); 1 other option\(s\) deleted'
        Get-Head $w.Ky 'claude/ky/beta-11.4' | Should Be $optionB
        @(Invoke-ScratchGit $w.Ky branch --list 'claude/ky/beta-11.4-option-*').Count | Should Be 0
        $events[0].Text | Should Be 'Beta 11.4: you chose option B; it carries on.'
        $b = @(Get-WorkItem -Name 'Beta 11.4 option B')[0]
        $b.State | Should Be 'Completed'
        $b.Status | Should Be 'chosen'
        @(Get-WorkItem -Name 'Beta 11.4 option A')[0].Status | Should Be 'not-chosen'
        @(Get-ComparisonNote -Vault $w.Vault).Count | Should Be 0
        $filed = @(Get-ComparisonNote -Vault $w.Vault -Folder 'Completed')
        $filed[0].Chosen | Should Be 'B'
    }
    It 'starts the item''s build again on the chosen code, which it''s told about' {
        $it = @(Get-WorkItem -Name 'Beta 11.4')[0]
        $it.Status | Should Be 'active'
        $it.Properties['chosen_option'] | Should Be 'B: On its own page'
        (Read-NoteText $it.Path) | Should Match '\*\*You chose option B\*\* on 12/9/2026 \(\[\[Beta 11\.4 option B\]\]\): its code is now on `claude/ky/beta-11\.4`'
        $r = Invoke-Run $t.AddHours(7) $state
        ($r.Log -join "`n") | Should Match 'Beta 11.4''s build started in slot a'
        Get-Head $slotA 'HEAD' | Should Be (Get-Head $w.Ky 'claude/ky/beta-11.4')
        $file = [regex]::Match($script:ClaudeCalls[-1].Args[-1], 'instructions are in (.*?) :').Groups[1].Value
        Get-Content $file -Raw | Should Match 'saying Mason chose one, the branch already has that option''s code'
    }
    It 'cleans the options'' media a month after you chose, in their notes and the comparison' {
        $lines = @(Invoke-MediaCleanup -Vault $w.Vault -Now $t.AddDays(31))
        ($lines -join "`n") | Should Match 'removed 1 runs of Beta 11.4 option A'
        $filed = @(Get-ComparisonNote -Vault $w.Vault -Folder 'Completed')[0]
        (Read-NoteText $filed.Path) | Should Not Match '!\[\[media/Beta 11\.4 option'
        (Read-NoteText $filed.Path) | Should Match 'Screenshots and recording removed on'
    }
    Remove-ScratchWorld
}
