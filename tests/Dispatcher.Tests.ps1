# The dispatcher's run (plan 2.7): carrying out a plan on a scratch world, with Claude Code
# replaced by a recorder; Queue.md; the notice after a restart; keeping awake; the task.
$root = Split-Path -Parent $PSScriptRoot
Import-Module (Join-Path $root 'streams\Notes.psm1') -Force
Import-Module (Join-Path $root 'streams\WorkVault.psm1') -Force
Import-Module (Join-Path $root 'queue\GateJobs.psm1') -Force
Import-Module (Join-Path $root 'streams\Slots.psm1') -Force
Import-Module (Join-Path $root 'streams\Stacks.psm1') -Force
Import-Module (Join-Path $root 'dispatch\Plan.psm1') -Force
Import-Module (Join-Path $root 'dispatch\Sessions.psm1') -Force
Import-Module (Join-Path $root 'dispatch\Dispatcher.psm1') -Force
. (Join-Path $PSScriptRoot 'helpers\ScratchWorld.ps1')

# Claude Code, recorded: --bg answers with a new short id; agents lists what $script:Agents holds.
$script:ClaudeCalls = New-Object System.Collections.ArrayList
$script:Agents = '[]'
$script:NextId = 0
$fakeClaude = {
    param([string[]]$ArgList, [string]$Directory)
    [void]$script:ClaudeCalls.Add([pscustomobject]@{ Args = $ArgList; Dir = $Directory })
    if ($ArgList[0] -eq 'agents') { return $script:Agents }
    $script:NextId++
    "backgrounded · 5e5510$($script:NextId)"
}

Describe 'A run on a scratch world' {
    $w = New-ScratchWorld (Join-Path $TestDrive 'w')
    $state = Join-Path $w.Root 'state\dispatch'
    New-Item -ItemType Directory -Force $state | Out-Null
    New-ScratchItem -World $w.Root -Name 'Beta 13.2'
    $now = [datetime]'2026-12-09T14:00:00'
    It 'starts the top item''s build in a slot, from its repo''s own folder, with the build''s model and effort' {
        $snap = Get-DispatchSnapshot -Now $now -ClaudeRunner $fakeClaude -StateDir $state
        $plan = Get-SnapshotPlan $snap
        (@($plan.Actions) | ForEach-Object { "$($_.Kind) $($_.Item) $($_.Stage)" }) | Should Be @('Start Beta 13.2 build')
        $script:Ran.Clear()
        Invoke-DispatchAction -Action $plan.Actions[0] -Snapshot $snap -ClaudeRunner $fakeClaude -Runner $script:RecordingRunner -StateDir $state | Should Match 'build started in slot a \(sonnet, high; session 5e55101\)'
        $start = @($script:ClaudeCalls | Where-Object { $_.Args[0] -eq '--bg' })[0]
        $start.Dir | Should Be $w.Ky
        ($start.Args -join ' ') | Should Match '--model sonnet --effort high --settings .*ky-a\.json --worktree slot-ky-a -n Beta 13.2 · build'
        $settings = Get-Content (Join-Path $state 'settings\ky-a.json') -Raw | ConvertFrom-Json
        $settings.hooks.WorktreeCreate[0].hooks[0].command | Should Match ([regex]::Escape(((Join-Path $w.Worktrees 'ky\a') -replace '\\', '/')))
    }
    It 'moves the note to Active and records the stage, its session and the slot' {
        $it = @(Get-WorkItem -Name 'Beta 13.2')[0]
        $it.State | Should Be 'Active'
        $it.Stage | Should Be 'build'
        $it.StageState | Should Be 'running'
        $it.Session | Should Be '5e55101'
        $it.Slot | Should Be 'a'
        $it.Branch | Should Be 'claude/ky/beta-13.2'
        (Read-NoteText (Join-Path $w.Vault 'Work items.md')) | Should Match '\[\[Active/Beta 13.2\|Beta 13.2\]\] · Active'
    }
    It 'gives the session its instructions in a file: the build prompt and the rules for every stage' {
        $prompt = @($script:ClaudeCalls | Where-Object { $_.Args[0] -eq '--bg' })[0].Args[-1]
        $prompt | Should Match 'Your instructions are in (.*Beta-13\.2-build\.md) :'
        $file = [regex]::Match($prompt, 'instructions are in (.*?) :').Groups[1].Value
        $text = Get-Content $file -Raw
        $text | Should Match '# Stage 1: build Beta 13.2'
        $text | Should Match 'Never push, never force-push'
        $text | Should Match ([regex]::Escape((Join-Path $w.Worktrees 'ky\a')))
        $text | Should Not Match '\{[a-z_]+\}'
    }
    It 'leaves a working session alone, and records its full id' {
        $script:Agents = '[{"id":"5e55101","sessionId":"5e55101a-0000-1111-2222-333344445555","state":"working","status":"busy"}]'
        $snap = Get-DispatchSnapshot -Now $now -ClaudeRunner $fakeClaude -StateDir $state
        $plan = Get-SnapshotPlan $snap
        (@($plan.Actions) | ForEach-Object Kind) | Should Be @('RecordSession')
        Invoke-DispatchAction -Action $plan.Actions[0] -Snapshot $snap -ClaudeRunner $fakeClaude -StateDir $state | Out-Null
        @(Get-WorkItem -Name 'Beta 13.2')[0].Session | Should Be '5e55101a-0000-1111-2222-333344445555'
    }
    It 'resumes it after a restart' {
        $script:Agents = '[{"id":"5e55101","sessionId":"5e55101a-0000-1111-2222-333344445555","state":"failed","status":"idle"}]'
        $snap = Get-DispatchSnapshot -Now $now.AddHours(2) -ClaudeRunner $fakeClaude -StateDir $state
        $plan = Get-SnapshotPlan $snap
        $plan.Actions[0].Kind | Should Be 'Resume'
        Invoke-DispatchAction -Action $plan.Actions[0] -Snapshot $snap -ClaudeRunner $fakeClaude -StateDir $state | Should Match 'build resumed'
        ($script:ClaudeCalls[-1].Args[0..2]) -join ' ' | Should Be '--resume 5e55101a-0000-1111-2222-333344445555 --bg'
        @(Get-WorkItem -Name 'Beta 13.2')[0].Properties['resumes'] | Should Be '1'
    }
    It 'goes on to the review with Opus, in the same slot, when the build marks itself done' {
        Set-WorkItemProperty -Name 'Beta 13.2' -Values ([ordered]@{ stage_state = 'done' })
        $script:Agents = '[]'
        $snap = Get-DispatchSnapshot -Now $now.AddHours(3) -ClaudeRunner $fakeClaude -StateDir $state
        $plan = Get-SnapshotPlan $snap
        $plan.Actions[0].Stage | Should Be 'review'
        $plan.Actions[0].Continuing | Should Be $true
        Invoke-DispatchAction -Action $plan.Actions[0] -Snapshot $snap -ClaudeRunner $fakeClaude -StateDir $state | Should Match 'review started in slot a \(opus, high'
    }
    It 'gives the review the diff against its base, and none of the build''s hand-over (D13)' {
        $it = @(Get-WorkItem -Name 'Beta 13.2')[0]
        Add-Content $it.Path "`n## Hand-over`nSECRET-HANDOVER-TEXT: I did it this way because`n"
        $repo = @(Get-RepoConfig | Where-Object { $_.Name -eq 'knottyyoga' })[0]
        $text = Get-StagePrompt -Stage review -Item $it -Repo $repo -Folder 'C:\wt\ky\a'
        $text | Should Match ([regex]::Escape("git diff $($it.BaseCommit)...HEAD"))
        $text | Should Not Match 'SECRET-HANDOVER-TEXT'
        $text | Should Match 'Read nothing else in the work-item note'
    }
    It 'hands a finished walkthrough to you, freeing the slot, and lists it in Queue.md' {
        Set-WorkItemProperty -Name 'Beta 13.2' -Values ([ordered]@{ stage = 'walkthrough'; stage_state = 'done' })
        $snap = Get-DispatchSnapshot -Now $now.AddHours(4) -ClaudeRunner $fakeClaude -StateDir $state
        $plan = Get-SnapshotPlan $snap
        $events = New-Object System.Collections.ArrayList
        Invoke-DispatchAction -Action $plan.Actions[0] -Snapshot $snap -Events $events -StateDir $state | Should Be 'Beta 13.2 is ready for you.'
        $events[0].Text | Should Be 'Beta 13.2 is ready for you.'
        $events[0].Kind | Should Be 'ready'
        $events[0].Item | Should Be 'Beta 13.2'
        $it = @(Get-WorkItem -Name 'Beta 13.2')[0]
        $it.State | Should Be 'For you'
        $it.Slot | Should BeNullOrEmpty
        (Get-SlotState)['a'] | Should BeNullOrEmpty
        $after = Get-DispatchSnapshot -Now $now.AddHours(4) -ClaudeRunner $fakeClaude -StateDir $state
        Write-QueueNote -Vault $w.Vault -Text (Get-QueueText -Snapshot $after -Plan (Get-SnapshotPlan $after))
        (Read-NoteText (Join-Path $w.Vault 'Queue.md')) | Should Match '- \[\[Beta 13.2\]\]: ready to review \(since 2026-12-09T18:00:00\)'
    }
    It 'takes your tweaks back into a slot' {
        $it = @(Get-WorkItem -Name 'Beta 13.2')[0]
        Add-Content $it.Path "`n## Anything you'd like different?`n- [ ] Make the heading smaller`n"
        $snap = Get-DispatchSnapshot -Now $now.AddHours(5) -ClaudeRunner $fakeClaude -StateDir $state
        $plan = Get-SnapshotPlan $snap
        "$($plan.Actions[0].Kind) $($plan.Actions[0].Stage)" | Should Be 'Start tweaks'
        Invoke-DispatchAction -Action $plan.Actions[0] -Snapshot $snap -ClaudeRunner $fakeClaude -Runner $script:RecordingRunner -StateDir $state | Should Match 'tweaks started in slot a \(sonnet, medium'
        @(Get-WorkItem -Name 'Beta 13.2')[0].State | Should Be 'Active'
    }
    It 'restarts a stage whose session is gone, days later' {
        Set-WorkItemProperty -Name 'Beta 13.2' -Values ([ordered]@{ stage_state = 'running'; session = 'gone' })
        $snap = Get-DispatchSnapshot -Now $now.AddDays(5) -ClaudeRunner $fakeClaude -StateDir $state
        $plan = Get-SnapshotPlan $snap
        $plan.Actions[0].Kind | Should Be 'Restart'
    }
    Remove-ScratchWorld
}

Describe 'Queue.md' {
    $snap = [pscustomobject]@{
        Now = [datetime]'2026-12-09T09:00:00'
        Items = @(
            [pscustomobject]@{ Name = 'Newer'; State = 'For you'; Status = 'for-you'; SignedOff = $false; OpenTweaks = 0; Properties = [ordered]@{ for_you_since = '2026-12-09T08:00:00' } },
            [pscustomobject]@{ Name = 'Older'; State = 'For you'; Status = 'for-you'; SignedOff = $false; OpenTweaks = 0; Properties = [ordered]@{ for_you_since = '2026-12-08T22:00:00' } },
            [pscustomobject]@{ Name = 'Stuck'; State = 'Active'; Status = 'blocked'; SignedOff = $false; OpenTweaks = 0; Properties = [ordered]@{ blocked_reason = 'the build session is waiting for an answer' } }
        )
        Problems = @('creator_studio: C:\x isn''t a git repository.')
        Comparisons = @(
            [pscustomobject]@{ Name = 'Beta 11.4: where Book goes'; Created = '2026-12-08T23:00:00'; Options = @('A', 'B'); Chosen = '' },
            [pscustomobject]@{ Name = 'Already chosen'; Created = '2026-12-08T01:00:00'; Options = @('A', 'B', 'C'); Chosen = 'B' }
        )
    }
    $plan = [pscustomobject]@{ Actions = @([pscustomobject]@{ Kind = 'Hold'; Reason = 'the usage limit, until 3:00 PM' }); Waiting = @('B: waits for <A> to build') }
    $text = Get-QueueText -Snapshot $snap -Plan $plan
    It 'lists what''s waiting for you (review notes and open comparisons) oldest first, then what''s blocked, the hold and the repo-note problems' {
        $lines = $text -split "`n"
        $lines[0] | Should Match '^\- \[\[Older\]\]'
        $lines[1] | Should Match '^\- \[\[Beta 11.4: where Book goes\]\]: choose between 2 options \(since 2026-12-08T23:00:00\)$'
        $lines[2] | Should Match '^\- \[\[Newer\]\]'
        $text | Should Not Match 'Already chosen'
        $text | Should Match '\[\[Stuck\]\]: blocked: the build session is waiting for an answer'
        $text | Should Match 'Nothing new starts: the usage limit, until 3:00 PM'
        $text | Should Match 'A repo note needs fixing: creator_studio'
    }
    It 'says why the rest wait, with any < escaped' {
        $text | Should Match '- B: waits for \\<A> to build'
    }
    It 'lists what''s held overnight after what''s waiting, and before why the rest wait (D4)' {
        $held = @([pscustomobject]@{ At = '2026-12-09T03:20:00'; Kind = 'ready'; Item = 'Newer'; Text = 'Newer is ready for you.' })
        $withHeld = Get-QueueText -Snapshot $snap -Plan $plan -Held $held
        $withHeld | Should Match ([regex]::Escape("A repo note needs fixing: creator_studio: C:\x isn't a git repository.`n`n**Overnight, for the 9 AM summary:**`n- 3:20 AM: Newer is ready for you.`n`n**Not started yet, and why:**"))
        $text | Should Not Match 'Overnight'
    }
    It 'replaces only its own part of Queue.md' {
        $vault = Join-Path $TestDrive 'q'
        New-Item -ItemType Directory -Force $vault | Out-Null
        Set-Content (Join-Path $vault 'Queue.md') "# Queue`n`nMy own note.`n`n<!-- queue:start -->`nold`n<!-- queue:end -->`n`nAfter." -NoNewline
        Write-QueueNote -Vault $vault -Text 'new'
        Get-Content (Join-Path $vault 'Queue.md') -Raw | Should Be "# Queue`n`nMy own note.`n`n<!-- queue:start -->`nnew`n<!-- queue:end -->`n`nAfter."
    }
}

Describe 'After a restart, and sleep' {
    It 'sends one notice after a restart or a long gap with work waiting, and none otherwise' {
        $now = [datetime]'2026-12-09T07:00:00'
        Get-BackNotice -LastRun '2026-12-09T02:00:00' -BootTime ([datetime]'2026-12-09T06:55:00') -Now $now -Resumed 2 -WorkPending $true | Should Be 'Back after a restart: resumed 2 stages.'
        Get-BackNotice -LastRun '2026-12-09T06:15:00' -BootTime ([datetime]'2026-12-01') -Now $now -Resumed 1 -WorkPending $true | Should Be 'Back after a gap of 45 minutes: resumed 1 stage.'
        Get-BackNotice -LastRun '2026-12-09T06:15:00' -BootTime ([datetime]'2026-12-01') -Now $now -Resumed 0 -WorkPending $false | Should BeNullOrEmpty
        Get-BackNotice -LastRun '2026-12-09T06:55:00' -BootTime ([datetime]'2026-12-01') -Now $now -Resumed 0 -WorkPending $true | Should BeNullOrEmpty
        Get-BackNotice -LastRun $null -BootTime ([datetime]'2026-12-09') -Now $now -Resumed 0 -WorkPending $true | Should BeNullOrEmpty
    }
    It 'keeps the machine awake for 15 minutes past each run with work active, and lets it sleep otherwise' {
        $dir = Join-Path $TestDrive 'awake'
        New-Item -ItemType Directory -Force $dir | Out-Null
        Update-KeepAwake -Active $true -StateDir $dir -Now ([datetime]'2026-12-09T14:00:00') -NoStart | Should Be 'kept awake'
        (Get-Content (Join-Path $dir 'keep_awake.json') -Raw | ConvertFrom-Json).until | Should Be '2026-12-09T14:15:00'
        Update-KeepAwake -Active $false -StateDir $dir | Should Be 'sleep allowed'
        Test-Path (Join-Path $dir 'keep_awake.json') | Should Be $false
    }
    It 'runs from Task Scheduler at log-on and every five minutes, hidden, one at a time' {
        $t = Get-DispatcherTask -ToolsRoot 'C:\tools'
        $t.Execute | Should Be 'wscript.exe'
        $t.Argument | Should Be '"C:\tools\dispatch\run_hidden.vbs" "C:\tools\dispatch\dispatch.ps1"'
        $t.Interval.TotalMinutes | Should Be 5
        $t.AtLogOn | Should Be $true
        $t.Multiple | Should Be 'IgnoreNew'
    }
}

Describe 'The stage prompts' {
    $repo = [pscustomobject]@{ Name = 'knottyyoga'; MainBranch = 'master'; Gates = 'ky' }
    $item = [pscustomobject]@{ Name = 'B'; Path = 'C:\v\Active\B.md'; Doc = 'C:\plans\Beta.md'; Phase = '13.2'; Branch = 'claude/ky/b'; Base = 'claude/ky/a'; BaseCommit = 'a1b2c3d' }
    It 'has a prompt for every stage, with nothing left unfilled' {
        foreach ($s in 'build', 'option', 'review', 'fix', 'walkthrough', 'tweaks', 'merge', 'restack') {
            $text = Get-StagePrompt -Stage $s -Item $item -Repo $repo -Folder 'C:\wt\ky\a' -Vault 'C:\v' -Moved ([pscustomobject]@{ Base = 'claude/ky/a'; Commit = 'a9' })
            $text | Should Not Match '\{[a-z_]+\}'
            $text | Should Match 'stage_state: done'
        }
    }
    It 'reviews B against A, its base, not master (D15)' {
        $text = Get-StagePrompt -Stage review -Item $item -Repo $repo -Folder 'C:\wt\ky\a'
        $text | Should Match 'against `claude/ky/a`'
        $text | Should Match 'git diff a1b2c3d\.\.\.HEAD'
    }
    It 'restacks with only the affected tests, and asks whether the item''s code changed' {
        $text = Get-StagePrompt -Stage restack -Item $item -Repo $repo -Folder 'C:\wt\ky\a' -Moved ([pscustomobject]@{ Base = 'claude/ky/a'; Commit = 'a9' })
        $text | Should Match 'git rebase --onto a9 a1b2c3d claude/ky/b'
        $text | Should Match 'only the tests for the code that changed'
        $text | Should Match 'code_changed: true'
    }
    It 'tells a conflicted merge to resolve first' {
        Get-StagePrompt -Stage merge -Item $item -Repo $repo -Folder 'C:\wt\ky\a' -Conflicts 2 | Should Match 'with 2 files in conflict: resolve them first'
        Get-StagePrompt -Stage merge -Item $item -Repo $repo -Folder 'C:\wt\ky\a' | Should Match '\(a detached HEAD\), cleanly'
    }
}
