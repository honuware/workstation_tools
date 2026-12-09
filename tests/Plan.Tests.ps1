# The dispatcher's decisions (plan 2.7's and 2.8's test lists), on plain objects.
$root = Split-Path -Parent $PSScriptRoot
Import-Module (Join-Path $root 'dispatch\Plan.psm1') -Force

function New-TestItem {
    param([string]$Name, [string]$Project = 'Knotty Yoga', [string]$Repo = 'knottyyoga', [string]$State = 'Queued',
          [string]$Status = '', $Priority = $null, [string[]]$DependsOn = @(), [string]$Stage = '', [string]$StageState = '',
          [string]$Branch = '', [string]$Base = '', [string]$BaseCommit = '', [string]$Slot = '', [string]$Session = '',
          [string]$SessionAt = '', [string[]]$HotFiles = @(), [string[]]$AppendOnly = @(), [switch]$SignedOff,
          [int]$OpenTweaks = 0, [hashtable]$Props = @{}, [string]$Queued = '2026-12-08T09:00:00', [string]$PacketBase = '')
    $p = [ordered]@{}
    foreach ($k in $Props.Keys) { $p[$k] = $Props[$k] }
    [pscustomobject]@{
        Name = $Name; Project = $Project; Repo = $Repo; State = $State
        Status = $(if ($Status) { $Status } else { $State.ToLower() -replace ' ', '-' })
        Priority = $Priority; DependsOn = $DependsOn; Stage = $Stage; StageState = $StageState; Branch = $Branch
        Base = $Base; BaseCommit = $BaseCommit; Slot = $Slot; Session = $Session; SessionAt = $SessionAt
        HotFiles = $HotFiles; AppendOnly = $AppendOnly; SignedOff = [bool]$SignedOff; OpenTweaks = $OpenTweaks
        Migration = ''; Queued = $Queued; PacketBase = $PacketBase; Doc = 'C:\plans\Beta feedback.md'; Phase = '13.2'
        Path = "C:\vault\$State\$Name.md"; Properties = $p
    }
}
function New-TestProject([string]$Name, [int]$Priority, [int]$Rank, [string]$State = 'active', [string]$Model = '', [string]$Effort = '') {
    [pscustomobject]@{ Name = $Name; Priority = $Priority; Rank = $Rank; State = $State; Model = $Model; Effort = $Effort }
}
$projects = @(
    (New-TestProject 'Knotty Yoga' 2 1), (New-TestProject 'Video platform' 3 2),
    (New-TestProject 'CommunityFinder' 3 3), (New-TestProject 'honuware' 3 4)
)
$now = [datetime]'2026-12-09T14:00:00'
function Get-Starts($Plan) { @($Plan.Actions | Where-Object { $_.Kind -eq 'Start' }) }
function Get-Kinds($Plan) { @($Plan.Actions | ForEach-Object { "$($_.Kind) $($_.Item)" }) }

Describe 'Picking work by priority (D14)' {
    It 'gives a free slot to the highest-priority ready item' {
        $items = @((New-TestItem 'Low one' -Priority 4), (New-TestItem 'High one' -Priority 2 -Queued '2026-12-09T09:00:00'))
        $plan = Get-DispatchPlan -Items $items -Projects $projects -Now $now -SlotCount 1
        (Get-Starts $plan).Item | Should Be 'High one'
        (Get-Starts $plan).Stage | Should Be 'build'
        (Get-Starts $plan).Slot | Should Be 'a'
        ($plan.Waiting -join "`n") | Should Match 'Low one: build waits for a slot'
    }
    It 'gives an item with no priority of its own its project''s' {
        $items = @((New-TestItem 'cf item' -Project CommunityFinder -Repo communityfinder -Priority 3), (New-TestItem 'ky item'))
        (Get-EffectivePriority -Items $items -Projects $projects)['ky item'] | Should Be 2
        (Get-Starts (Get-DispatchPlan -Items $items -Projects $projects -Now $now -SlotCount 1)).Item | Should Be 'ky item'
    }
    It 'breaks a tie between equal item priorities by the project''s priority, then its rank' {
        $items = @((New-TestItem 'cf item' -Project CommunityFinder -Repo communityfinder -Priority 3), (New-TestItem 'ky item' -Priority 3))
        (Get-Starts (Get-DispatchPlan -Items $items -Projects $projects -Now $now -SlotCount 1)).Item | Should Be 'ky item'
        $items = @((New-TestItem 'cf item' -Project CommunityFinder -Repo communityfinder), (New-TestItem 'video item' -Project 'Video platform' -Repo creator_studio))
        (Get-Starts (Get-DispatchPlan -Items $items -Projects $projects -Now $now -SlotCount 1)).Item | Should Be 'video item'
    }
    It 'then by the master list''s order, then by age' {
        $items = @((New-TestItem 'A'), (New-TestItem 'B'))
        (Get-Starts (Get-DispatchPlan -Items $items -Projects $projects -Now $now -SlotCount 1 -MasterOrder @('B', 'A'))).Item | Should Be 'B'
        $items = @((New-TestItem 'A' -Queued '2026-12-08T10:00:00'), (New-TestItem 'B' -Queued '2026-12-08T08:00:00'))
        (Get-Starts (Get-DispatchPlan -Items $items -Projects $projects -Now $now -SlotCount 1)).Item | Should Be 'B'
    }
    It 'gives a library item the priority of what needs it' {
        $items = @(
            (New-TestItem 'cf item' -Project CommunityFinder -Repo communityfinder -Queued '2026-12-07T09:00:00'),
            (New-TestItem 'hw item' -Project honuware -Repo server_components),
            (New-TestItem 'ky item' -Priority 1 -DependsOn @('hw item'))
        )
        (Get-EffectivePriority -Items $items -Projects $projects)['hw item'] | Should Be 1
        (Get-Starts (Get-DispatchPlan -Items $items -Projects $projects -Now $now -SlotCount 1)).Item | Should Be 'hw item'
    }
    It 'skips a Knotty Yoga item that clashes with a running one, for the next project''s item' {
        $items = @(
            (New-TestItem 'Running' -State Active -Stage build -StageState running -Session s1 -SessionAt '2026-12-09T13:00:00' -Branch 'claude/ky/running' -HotFiles @('create_database.cpp')),
            (New-TestItem 'Clashes' -HotFiles @('create_database.cpp')),
            (New-TestItem 'cf item' -Project CommunityFinder -Repo communityfinder -HotFiles @('create_database.cpp'))
        )
        $sessions = @([pscustomobject]@{ Id = 's1'; SessionId = 's1-full'; State = 'working'; Status = 'busy'; Name = ''; Cwd = '' })
        $plan = Get-DispatchPlan -Items $items -Projects $projects -Slots ([ordered]@{ a = @{ item = 'Running' } }) -Sessions $sessions -Now $now
        (Get-Starts $plan).Item | Should Be 'cf item'
        (Get-Starts $plan).Slot | Should Be 'b'
        ($plan.Waiting -join "`n") | Should Match 'Clashes: clashes with Running: both change create_database.cpp \(D7\)'
    }
    It 'runs two Knotty Yoga items side by side when both only add to a shared hot file' {
        $items = @(
            (New-TestItem 'Running' -State Active -Stage build -StageState running -Session s1 -SessionAt '2026-12-09T13:00:00' -HotFiles @('app.routes.ts') -AppendOnly @('app.routes.ts')),
            (New-TestItem 'Also adds' -HotFiles @('app.routes.ts') -AppendOnly @('app.routes.ts'))
        )
        $sessions = @([pscustomobject]@{ Id = 's1'; SessionId = 's1'; State = 'working'; Status = 'busy'; Name = ''; Cwd = '' })
        (Get-Starts (Get-DispatchPlan -Items $items -Projects $projects -Slots ([ordered]@{ a = @{ item = 'Running' } }) -Sessions $sessions -Now $now)).Item | Should Be 'Also adds'
    }
    It 'makes a lower-priority item give up its slot at a stage boundary, and never stops a running one' {
        $sessions = @([pscustomobject]@{ Id = 's1'; SessionId = 's1'; State = 'working'; Status = 'busy'; Name = ''; Cwd = '' })
        $items = @(
            (New-TestItem 'Running' -State Active -Stage build -StageState running -Session s1 -SessionAt '2026-12-09T13:00:00'),
            (New-TestItem 'cf between' -Project CommunityFinder -Repo communityfinder -State Active -Stage build -StageState done -Branch 'claude/cf/x'),
            (New-TestItem 'Urgent' -Priority 1)
        )
        $slots = [ordered]@{ a = @{ item = 'Running' }; b = @{ item = 'cf between' } }
        $plan = Get-DispatchPlan -Items $items -Projects $projects -Slots $slots -Sessions $sessions -Now $now
        (Get-Kinds $plan) -contains 'Yield cf between' | Should Be $true
        ($plan.Actions | Where-Object { $_.Kind -eq 'Yield' }).Stage | Should Be 'review'
        (Get-Starts $plan).Item | Should Be 'Urgent'
        (Get-Starts $plan).Slot | Should Be 'b'
        # The same item mid-stage keeps its slot.
        $items[1] = New-TestItem 'cf between' -Project CommunityFinder -Repo communityfinder -State Active -Stage build -StageState running -Session s2 -SessionAt '2026-12-09T13:00:00'
        $sessions += [pscustomobject]@{ Id = 's2'; SessionId = 's2'; State = 'working'; Status = 'busy'; Name = ''; Cwd = '' }
        $plan = Get-DispatchPlan -Items $items -Projects $projects -Slots $slots -Sessions $sessions -Now $now
        @(Get-Starts $plan).Count | Should Be 0
        @($plan.Actions | Where-Object { $_.Kind -eq 'Yield' }).Count | Should Be 0
    }
    It 'keeps an item in its slot at a boundary when what''s waiting is no higher' {
        $items = @(
            (New-TestItem 'Between' -State Active -Stage build -StageState done -Branch 'claude/ky/b' -Queued '2026-12-09T12:00:00'),
            (New-TestItem 'Same level, older' -Queued '2026-12-01T09:00:00')
        )
        $plan = Get-DispatchPlan -Items $items -Projects $projects -Slots ([ordered]@{ a = @{ item = 'Between' } }) -Now $now -SlotCount 1
        (Get-Starts $plan).Item | Should Be 'Between'
        (Get-Starts $plan).Stage | Should Be 'review'
        (Get-Starts $plan).Continuing | Should Be $true
    }
    It 'holds no slot for an item waiting on you, and hands a finished walkthrough to you' {
        $items = @(
            (New-TestItem 'Walked' -State Active -Stage walkthrough -StageState done -Branch 'claude/ky/w'),
            (New-TestItem 'Waiting on you' -State 'For you' -Stage walkthrough -StageState done -Branch 'claude/ky/y')
        )
        $plan = Get-DispatchPlan -Items $items -Projects $projects -Slots ([ordered]@{ a = @{ item = 'Walked' } }) -Now $now
        (Get-Kinds $plan) | Should Be @('HandToYou Walked')
        ($plan.Actions[0]).Slot | Should Be 'a'
    }
    It 'picks a For you item back up for your tweaks, and for its merge once signed off' {
        $items = @(
            (New-TestItem 'Tweaked' -State 'For you' -Stage walkthrough -StageState done -Branch 'claude/ky/t' -OpenTweaks 2),
            (New-TestItem 'Signed' -State 'For you' -Stage walkthrough -StageState done -Branch 'claude/ky/s' -SignedOff)
        )
        $plan = Get-DispatchPlan -Items $items -Projects $projects -Now $now
        (@(Get-Starts $plan) | ForEach-Object { "$($_.Item) $($_.Stage)" } | Sort-Object) -join ', ' | Should Be 'Signed merge, Tweaked tweaks'
    }
    It 'counts only unticked, written lines under the tweaks heading' {
        $text = "# X`n## Anything you'd like different?`n- [ ] Make the button blue`n- [x] Done already`n- [ ] `n## Sign-off`n- [ ] not a tweak`n"
        Get-OpenTweakCount $text | Should Be 1
    }
    It 'waits on what an item depends on until it has built, then stacks on it (D15)' {
        $items = @((New-TestItem 'A' -State Active -Stage build -StageState running -Session s1 -SessionAt '2026-12-09T13:00:00' -Branch 'claude/ky/a'), (New-TestItem 'B' -DependsOn @('A')))
        $sessions = @([pscustomobject]@{ Id = 's1'; SessionId = 's1'; State = 'working'; Status = 'busy'; Name = ''; Cwd = '' })
        $plan = Get-DispatchPlan -Items $items -Projects $projects -Slots ([ordered]@{ a = @{ item = 'A' } }) -Sessions $sessions -Now $now
        @(Get-Starts $plan).Count | Should Be 0
        ($plan.Waiting -join "`n") | Should Match 'B: waits for A to build'
        $items[0] = New-TestItem 'A' -State Active -Stage review -StageState running -Session s1 -SessionAt '2026-12-09T13:00:00' -Branch 'claude/ky/a'
        (Get-Starts (Get-DispatchPlan -Items $items -Projects $projects -Slots ([ordered]@{ a = @{ item = 'A' } }) -Sessions $sessions -Now $now)).Item | Should Be 'B'
    }
    It 'starts nothing new for a paused project' {
        $items = @((New-TestItem 'cf item' -Project CommunityFinder -Repo communityfinder))
        $paused = @((New-TestProject 'CommunityFinder' 3 3 'paused'))
        @(Get-Starts (Get-DispatchPlan -Items $items -Projects $paused -Now $now)).Count | Should Be 0
    }
}

Describe 'Interrupted stages and the usage limit (D11)' {
    function New-Running([string]$At) { New-TestItem 'Mid' -State Active -Stage review -StageState running -Session 'abc1234' -SessionAt $At -Branch 'claude/ky/mid' }
    $slots = [ordered]@{ a = @{ item = 'Mid' } }
    It 'resumes a stage interrupted in the last 48 hours, by its full session id' {
        $sessions = @([pscustomobject]@{ Id = 'abc1234'; SessionId = 'abc12345-1111-2222-3333-444455556666'; State = 'failed'; Status = 'idle'; Name = ''; Cwd = '' })
        $plan = Get-DispatchPlan -Items @(New-Running '2026-12-09T08:00:00') -Projects $projects -Slots $slots -Sessions $sessions -Now $now
        $resume = @($plan.Actions | Where-Object { $_.Kind -eq 'Resume' })
        $resume.Count | Should Be 1
        $resume[0].SessionId | Should Be 'abc12345-1111-2222-3333-444455556666'
        (Get-Kinds $plan) -contains 'RecordSession Mid' | Should Be $true
    }
    It 'restarts a stage whose session is older than 48 hours' {
        $sessions = @([pscustomobject]@{ Id = 'abc1234'; SessionId = 'abc12345-1111-2222-3333-444455556666'; State = 'stopped'; Status = 'idle'; Name = ''; Cwd = '' })
        $plan = Get-DispatchPlan -Items @(New-Running '2026-12-06T08:00:00') -Projects $projects -Slots $slots -Sessions $sessions -Now $now
        $restart = @($plan.Actions | Where-Object { $_.Kind -eq 'Restart' })
        $restart.Count | Should Be 1
        $restart[0].Stage | Should Be 'review'
        $restart[0].Slot | Should Be 'a'
    }
    It 'leaves a working session alone, and reports one waiting for an answer' {
        $working = @([pscustomobject]@{ Id = 'abc1234'; SessionId = 'abc1234'; State = 'working'; Status = 'busy'; Name = ''; Cwd = '' })
        @((Get-DispatchPlan -Items @(New-Running '2026-12-09T13:00:00') -Projects $projects -Slots $slots -Sessions $working -Now $now).Actions).Count | Should Be 0
        $blocked = @([pscustomobject]@{ Id = 'abc1234'; SessionId = 'abc1234'; State = 'blocked'; Status = 'waiting'; Name = ''; Cwd = '' })
        (Get-Kinds (Get-DispatchPlan -Items @(New-Running '2026-12-09T13:00:00') -Projects $projects -Slots $slots -Sessions $blocked -Now $now)) | Should Be @('Blocked Mid')
    }
    It 'reports a stage whose session ended without finishing it, and one that keeps stopping' {
        $done = @([pscustomobject]@{ Id = 'abc1234'; SessionId = 'abc1234'; State = 'done'; Status = 'idle'; Name = ''; Cwd = '' })
        $plan = Get-DispatchPlan -Items @(New-Running '2026-12-09T13:00:00') -Projects $projects -Slots $slots -Sessions $done -Now $now
        $plan.Actions[0].Reason | Should Match 'ended without finishing'
        $failed = @([pscustomobject]@{ Id = 'abc1234'; SessionId = 'abc12345-1111-2222-3333-444455556666'; State = 'failed'; Status = 'idle'; Name = ''; Cwd = '' })
        $item = New-Running '2026-12-09T13:00:00'
        $item.Properties['resumes'] = 3
        (Get-DispatchPlan -Items @($item) -Projects $projects -Slots $slots -Sessions $failed -Now $now).Actions[-1].Reason | Should Match 'stopped 3 times'
    }
    It 'starts and resumes nothing while at the usage limit, and says so' {
        $failed = @([pscustomobject]@{ Id = 'abc1234'; SessionId = 'abc12345-1111-2222-3333-444455556666'; State = 'failed'; Status = 'idle'; Name = ''; Cwd = '' })
        $items = @((New-Running '2026-12-09T13:00:00'), (New-TestItem 'Queued one'))
        $plan = Get-DispatchPlan -Items $items -Projects $projects -Slots $slots -Sessions $failed -Now $now -LimitUntil ([datetime]'2026-12-09T15:00:00')
        (Get-Kinds $plan | Where-Object { $_ -notlike 'RecordSession*' }) | Should Be @('Hold ')
        $plan.Actions[0].Reason | Should Match 'usage limit, until 3:00 PM'
        ($plan.Waiting -join "`n") | Should Match 'Mid: review resumes after the usage limit'
        ($plan.Waiting -join "`n") | Should Match 'Queued one: build waits for the usage limit'
        # After the reset, it resumes.
        (Get-Kinds (Get-DispatchPlan -Items $items -Projects $projects -Slots $slots -Sessions $failed -Now ([datetime]'2026-12-09T15:01:00') -LimitUntil ([datetime]'2026-12-09T15:00:00'))) -contains 'Resume Mid' | Should Be $true
    }
}

Describe 'Stages (D12, D13)' {
    It 'goes build, review, fix (only with findings), walkthrough, then to you' {
        Get-NextStage (New-TestItem 'x' -Stage build) | Should Be 'review'
        Get-NextStage (New-TestItem 'x' -Stage review -Props @{ findings = 2 }) | Should Be 'fix'
        Get-NextStage (New-TestItem 'x' -Stage review -Props @{ findings = 0 }) | Should Be 'walkthrough'
        Get-NextStage (New-TestItem 'x' -Stage fix) | Should Be 'walkthrough'
        Get-NextStage (New-TestItem 'x' -Stage walkthrough) | Should Be 'for-you'
        Get-NextStage (New-TestItem 'x' -Stage tweaks) | Should Be 'for-you'
        Get-NextStage (New-TestItem 'x' -Stage merge) | Should Be 'completed'
    }
    It 'starts each stage with D12''s model and effort, and a project''s override for code stages only' {
        (Get-StageModel build).Model | Should Be 'sonnet'
        (Get-StageModel review).Model | Should Be 'opus'
        (Get-StageModel review).Effort | Should Be 'high'
        (Get-StageModel walkthrough).Effort | Should Be 'medium'
        (Get-StageModel merge).Effort | Should Be 'medium'
        (Get-StageModel merge -Conflicts).Effort | Should Be 'high'
        $p = New-TestProject 'X' 3 9 -Model opus -Effort xhigh
        (Get-StageModel build -Project $p).Model | Should Be 'opus'
        (Get-StageModel build -Project $p).Effort | Should Be 'xhigh'
        (Get-StageModel review -Project $p).Model | Should Be 'opus'
        (Get-StageModel walkthrough -Project $p).Model | Should Be 'sonnet'
        { Get-StageModel planning } | Should Throw "No stage called 'planning'"
    }
}

Describe 'Stacked work items (D15)' {
    It 'restacks B when A moves, and holds C (built on B) until B has restacked' {
        $items = @(
            (New-TestItem 'A' -State 'For you' -Stage tweaks -StageState done -Branch 'claude/ky/a'),
            (New-TestItem 'B' -State Active -DependsOn @('A') -Stage build -StageState done -Branch 'claude/ky/b' -Base 'claude/ky/a' -BaseCommit 'a1'),
            (New-TestItem 'C' -State Active -DependsOn @('B') -Stage build -StageState done -Branch 'claude/ky/c' -Base 'claude/ky/b' -BaseCommit 'b1')
        )
        $slots = [ordered]@{ a = @{ item = 'B' }; b = @{ item = 'C' } }
        $plan = Get-DispatchPlan -Items $items -Projects $projects -Slots $slots -Now $now -BaseMoved @{ B = [pscustomobject]@{ Base = 'claude/ky/a'; Commit = 'a2' } }
        $starts = @(Get-Starts $plan)
        $starts.Count | Should Be 1
        $starts[0].Item | Should Be 'B'
        $starts[0].Stage | Should Be 'restack'
        ($plan.Actions | Where-Object { $_.Kind -eq 'SetResumeStage' }).Stage | Should Be 'review'
        ($plan.Waiting -join "`n") | Should Match 'C: waits for B to restack'
        # Next run: B's restack moved B's branch, so C restacks.
        $items[1] = New-TestItem 'B' -State Active -DependsOn @('A') -Stage restack -StageState running -Session s1 -SessionAt '2026-12-09T14:00:00' -Branch 'claude/ky/b' -Base 'claude/ky/a' -BaseCommit 'a2'
        $sessions = @([pscustomobject]@{ Id = 's1'; SessionId = 's1'; State = 'working'; Status = 'busy'; Name = ''; Cwd = '' })
        $plan = Get-DispatchPlan -Items $items -Projects $projects -Slots $slots -Sessions $sessions -Now $now -BaseMoved @{ C = [pscustomobject]@{ Base = 'claude/ky/b'; Commit = 'b2' } }
        ($plan.Waiting -join "`n") | Should Match 'C: waits for B to restack'
        $items[1] = New-TestItem 'B' -State Active -DependsOn @('A') -Stage restack -StageState done -Branch 'claude/ky/b' -Base 'claude/ky/a' -BaseCommit 'a2' -Props @{ code_changed = 'false'; resume_stage = 'review' }
        $plan = Get-DispatchPlan -Items $items -Projects $projects -Slots $slots -Now $now -BaseMoved @{ C = [pscustomobject]@{ Base = 'claude/ky/b'; Commit = 'b2' } }
        (@(Get-Starts $plan) | ForEach-Object { "$($_.Item) $($_.Stage)" } | Sort-Object) -join ', ' | Should Be 'B review, C restack'
    }
    It 'sends a restack that changed the item''s code back to review, and clears a sign-off it invalidated' {
        $changed = New-TestItem 'B' -State Active -Stage restack -StageState done -Branch 'claude/ky/b' -SignedOff -Props @{ code_changed = 'true'; resume_stage = 'merge' }
        Get-NextStage $changed | Should Be 'review'
        $plan = Get-DispatchPlan -Items @($changed) -Projects $projects -Slots ([ordered]@{ a = @{ item = 'B' } }) -Now $now
        (Get-Kinds $plan) -contains 'ClearSignOff B' | Should Be $true
        (Get-Starts $plan).Stage | Should Be 'review'
        $same = New-TestItem 'B' -State Active -Stage restack -StageState done -Branch 'claude/ky/b' -Props @{ code_changed = 'false'; resume_stage = 'for-you' }
        Get-NextStage $same | Should Be 'for-you'
        (Get-Kinds (Get-DispatchPlan -Items @($same) -Projects $projects -Slots ([ordered]@{ a = @{ item = 'B' } }) -Now $now)) | Should Be @('HandToYou B')
    }
    It 'restacks an item waiting for you when its base moves, then hands it back' {
        $waiting = New-TestItem 'B' -State 'For you' -DependsOn @('A') -Stage walkthrough -StageState done -Branch 'claude/ky/b' -Base 'claude/ky/a' -BaseCommit 'a1'
        $items = @((New-TestItem 'A' -State 'For you' -Stage tweaks -StageState done -Branch 'claude/ky/a'), $waiting)
        $plan = Get-DispatchPlan -Items $items -Projects $projects -Now $now -BaseMoved @{ B = [pscustomobject]@{ Base = 'claude/ky/a'; Commit = 'a2' } }
        (Get-Starts $plan).Stage | Should Be 'restack'
        ($plan.Actions | Where-Object { $_.Kind -eq 'SetResumeStage' }).Stage | Should Be 'for-you'
    }
    It 'merges B only after A has merged, even with B signed off first' {
        $items = @(
            (New-TestItem 'A' -State 'For you' -Stage walkthrough -StageState done -Branch 'claude/ky/a'),
            (New-TestItem 'B' -State 'For you' -DependsOn @('A') -Stage walkthrough -StageState done -Branch 'claude/ky/b' -Base 'claude/ky/a' -SignedOff)
        )
        $plan = Get-DispatchPlan -Items $items -Projects $projects -Now $now
        @(Get-Starts $plan).Count | Should Be 0
        ($plan.Waiting -join "`n") | Should Match 'B: signed off; merges after A \(D15\)'
        $items[0] = New-TestItem 'A' -State Completed -Status completed -Branch 'claude/ky/a'
        (Get-Starts (Get-DispatchPlan -Items $items -Projects $projects -Now $now)).Stage | Should Be 'merge'
    }
    It 'sends everything above a rejected base back to Queued, and frees its slot' {
        $items = @(
            (New-TestItem 'A' -State 'For you' -Status rejected -Branch 'claude/ky/a'),
            (New-TestItem 'B' -State 'For you' -DependsOn @('A') -Stage walkthrough -StageState done -Branch 'claude/ky/b'),
            (New-TestItem 'C' -State Active -DependsOn @('B') -Stage build -StageState done -Branch 'claude/ky/c'),
            (New-TestItem 'D' -State Active -DependsOn @('C') -Stage build -StageState running -Session s1 -SessionAt '2026-12-09T13:00:00' -Branch 'claude/ky/d')
        )
        $sessions = @([pscustomobject]@{ Id = 's1'; SessionId = 's1'; State = 'working'; Status = 'busy'; Name = ''; Cwd = '' })
        $plan = Get-DispatchPlan -Items $items -Projects $projects -Slots ([ordered]@{ a = @{ item = 'C' }; b = @{ item = 'D' } }) -Sessions $sessions -Now $now
        (Get-Kinds $plan | Where-Object { $_ -like 'Requeue*' }) -join ', ' | Should Be 'Requeue B, Requeue C'
        ($plan.Actions | Where-Object { $_.Item -eq 'C' }).Slot | Should Be 'a'
        ($plan.Waiting -join "`n") | Should Match 'D: goes back to Queued after this stage'
    }
    It 'frees a dropped item''s migration number' {
        $dropped = New-TestItem 'Gone' -Status dropped
        $dropped.Migration = '0023'
        (Get-Kinds (Get-DispatchPlan -Items @($dropped) -Projects $projects -Now $now)) | Should Be @('FreeMigration Gone')
    }
    It 'never counts items in one stack as clashing' {
        $byName = @{}
        $a = New-TestItem 'A' -HotFiles @('main.cpp')
        $b = New-TestItem 'B' -DependsOn @('A') -HotFiles @('main.cpp')
        $byName['A'] = $a; $byName['B'] = $b
        Get-Clash $a $b $byName | Should BeNullOrEmpty
        $c = New-TestItem 'C' -HotFiles @('main.cpp'); $byName['C'] = $c
        Get-Clash $a $c $byName | Should Be 'both change main.cpp'
    }
    It 'runs a sweep ("hot files: everything") alone in its repo, but beside another repo''s work' {
        $byName = @{}
        $sweep = New-TestItem 'Sweep' -HotFiles @('everything'); $byName['Sweep'] = $sweep
        $small = New-TestItem 'Small'; $byName['Small'] = $small
        $other = New-TestItem 'Other' -Repo server_components; $byName['Other'] = $other
        Get-Clash $small $sweep $byName | Should Be 'Sweep changes files all over knottyyoga'
        Get-Clash $sweep $other $byName | Should BeNullOrEmpty
    }
}

Describe 'Deciding by looking: options side by side (D10)' {
    $optionProps = { param([string]$Letter) @{ option_of = '[[Beta 11.4]]'; option = $Letter; option_text = "Option $Letter" } }
    function New-Parent([string]$Status = 'waiting-options', [string]$Slot = '') {
        New-TestItem 'Beta 11.4' -State Active -Status $Status -Stage build -StageState done -Branch 'claude/ky/beta-11.4' -Slot $Slot `
            -Props @{ options_question = 'Where Book goes' }
    }
    It 'builds an option with the option stage (Sonnet, high), once its item has built something' {
        $a = New-TestItem 'Beta 11.4 option A' -DependsOn @('Beta 11.4') -Props (& $optionProps 'A')
        Get-NextStage $a | Should Be 'option'
        (Get-StageModel -Stage option) | ForEach-Object { "$($_.Model) $($_.Effort)" } | Should Be 'sonnet high'
        $plan = Get-DispatchPlan -Items @((New-Parent), $a) -Projects $projects -Now $now
        "$((Get-Starts $plan).Item) $((Get-Starts $plan).Stage)" | Should Be 'Beta 11.4 option A option'
        $building = New-TestItem 'Beta 11.4' -State Active -Stage build -StageState running -Branch 'claude/ky/beta-11.4' -Session 'x'
        @(Get-Starts (Get-DispatchPlan -Items @($building, $a) -Projects $projects -Now $now -Sessions @([pscustomobject]@{ Id = 'x'; SessionId = ''; State = 'working' }))).Count | Should Be 0
    }
    It 'walks an option through after it''s built, with no review, then frees its slot for the comparison' {
        $a = New-TestItem 'Beta 11.4 option A' -State Active -Stage option -StageState done -Slot a -DependsOn @('Beta 11.4') -Props (& $optionProps 'A')
        Get-NextStage $a | Should Be 'walkthrough'
        $a.Stage = 'walkthrough'
        Get-NextStage $a | Should Be 'option-ready'
        $plan = Get-DispatchPlan -Items @((New-Parent), $a) -Projects $projects -Now $now -Slots @{ a = @{ item = 'Beta 11.4 option A' } }
        (Get-Kinds $plan) | Should Be @('OptionReady Beta 11.4 option A')
        $plan.Actions[0].Slot | Should Be 'a'
        $a.Status = 'option-ready'
        (Get-Kinds (Get-DispatchPlan -Items @((New-Parent), $a) -Projects $projects -Now $now)).Count | Should Be 0
    }
    It 'takes the waiting item out of its slot, and says how its options are getting on' {
        $a = New-TestItem 'Beta 11.4 option A' -State Active -Status option-ready -Stage walkthrough -StageState done -DependsOn @('Beta 11.4') -Props (& $optionProps 'A')
        $b = New-TestItem 'Beta 11.4 option B' -State Active -Stage option -StageState running -Session 's' -Slot b -DependsOn @('Beta 11.4') -Props (& $optionProps 'B')
        $plan = Get-DispatchPlan -Items @((New-Parent -Slot a), $a, $b) -Projects $projects -Now $now -Slots @{ a = @{ item = 'Beta 11.4' }; b = @{ item = 'Beta 11.4 option B' } } `
            -Sessions @([pscustomobject]@{ Id = 's'; SessionId = ''; State = 'working' })
        (Get-Kinds $plan) | Should Be @('Release Beta 11.4')
        ($plan.Waiting -join "`n") | Should Match 'Beta 11\.4: its options are being built \(A ready, B building\) \(D10\)'
    }
    It 'asks for the comparison once every option is ready, in letter order, with the question' {
        $b = New-TestItem 'Beta 11.4 option B' -State Active -Status option-ready -Stage walkthrough -StageState done -DependsOn @('Beta 11.4') -Props (& $optionProps 'B')
        $a = New-TestItem 'Beta 11.4 option A' -State Active -Status option-ready -Stage walkthrough -StageState done -DependsOn @('Beta 11.4') -Props (& $optionProps 'A')
        $plan = Get-DispatchPlan -Items @((New-Parent), $b, $a) -Projects $projects -Now $now
        (Get-Kinds $plan) | Should Be @('Compare Beta 11.4')
        (@($plan.Actions[0].Options) | ForEach-Object { "$($_.Name)=$($_.Item)" }) -join '|' | Should Be 'A=Beta 11.4 option A|B=Beta 11.4 option B'
        $plan.Actions[0].Question | Should Be 'Where Book goes'
    }
    It 'waits for you while the comparison is open, and carries on with the one you tick' {
        $a = New-TestItem 'Beta 11.4 option A' -State Active -Status option-ready -Stage walkthrough -StageState done -DependsOn @('Beta 11.4') -Props (& $optionProps 'A')
        $b = New-TestItem 'Beta 11.4 option B' -State Active -Status option-ready -Stage walkthrough -StageState done -DependsOn @('Beta 11.4') -Props (& $optionProps 'B')
        $open = [pscustomobject]@{ Name = 'Beta 11.4- Where Book goes'; Path = 'C:\v\For you\c.md'; Item = 'Beta 11.4'; Chosen = ''
            OptionItems = [ordered]@{ A = 'Beta 11.4 option A'; B = 'Beta 11.4 option B' } }
        $plan = Get-DispatchPlan -Items @((New-Parent), $a, $b) -Projects $projects -Now $now -Comparisons @($open)
        (Get-Kinds $plan).Count | Should Be 0
        ($plan.Waiting -join "`n") | Should Match 'Beta 11\.4: waits for you to choose in Beta 11\.4- Where Book goes \(D10\)'
        $open.Chosen = 'B'
        $plan = Get-DispatchPlan -Items @((New-Parent), $a, $b) -Projects $projects -Now $now -Comparisons @($open)
        (Get-Kinds $plan) | Should Be @('Choose Beta 11.4')
        $plan.Actions[0].ChosenItem | Should Be 'Beta 11.4 option B'
        @($plan.Actions[0].Others) | Should Be @('Beta 11.4 option A')
        $plan.Actions[0].Comparison | Should Be 'C:\v\For you\c.md'
    }
    It 'counts a decided option as finished' {
        $done = New-TestItem 'Beta 11.4 option A' -State Completed -Status not-chosen -Props (& $optionProps 'A')
        (Get-Kinds (Get-DispatchPlan -Items @($done) -Projects $projects -Now $now)).Count | Should Be 0
    }
}
