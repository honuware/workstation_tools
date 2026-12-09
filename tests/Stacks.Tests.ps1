# Stacked work items (plan 2.8), on scratch git repos: a moved base, the "built on" notice,
# the merge, and the completion summary in the plan doc.
$root = Split-Path -Parent $PSScriptRoot
Import-Module (Join-Path $root 'streams\Notes.psm1') -Force
Import-Module (Join-Path $root 'streams\WorkVault.psm1') -Force
Import-Module (Join-Path $root 'queue\GateJobs.psm1') -Force
Import-Module (Join-Path $root 'streams\Slots.psm1') -Force
Import-Module (Join-Path $root 'streams\Stacks.psm1') -Force
Import-Module (Join-Path $root 'dispatch\Plan.psm1') -Force
. (Join-Path $PSScriptRoot 'helpers\ScratchWorld.ps1')

Describe 'Spotting a moved base' {
    $w = New-ScratchWorld (Join-Path $TestDrive 'w')
    New-ScratchItem -World $w.Root -Name 'A'
    New-ScratchItem -World $w.Root -Name 'B' -DependsOn @('A')
    New-ScratchItem -World $w.Root -Name 'C' -DependsOn @('B')
    It 'finds B''s base moved when A gets a new commit, then C''s once B is restacked' {
        Enter-SlotItem -Item 'A' -Runner $script:RecordingRunner | Out-Null
        $a = Join-Path $w.Worktrees 'ky\a'
        Add-ScratchCommit $a 'a.txt' 'A1' | Out-Null
        Set-WorkItemProperty -Name 'A' -Values ([ordered]@{ stage = 'build'; stage_state = 'done' })
        Enter-SlotItem -Item 'B' -Runner $script:RecordingRunner | Out-Null
        $b = Join-Path $w.Worktrees 'ky\b'
        Add-ScratchCommit $b 'b.txt' 'B1' | Out-Null
        Set-WorkItemProperty -Name 'B' -Values ([ordered]@{ stage = 'build'; stage_state = 'done' })
        @(Get-WorkItem -Name 'B')[0].Base | Should Be 'claude/ky/a'
        Exit-SlotItem -Item 'B' | Out-Null
        Enter-SlotItem -Item 'C' -Slot b -Runner $script:RecordingRunner | Out-Null
        @(Get-WorkItem -Name 'C')[0].Base | Should Be 'claude/ky/b'
        $moved = Get-BaseMoved -Items @(Get-WorkItem) -Repos @(Get-RepoConfig)
        $moved.Count | Should Be 0

        $tip = Add-ScratchCommit $a 'a.txt' 'A2, after your tweaks' 'tweak'
        $moved = Get-BaseMoved -Items @(Get-WorkItem) -Repos @(Get-RepoConfig)
        @($moved.Keys) -join ',' | Should Be 'B'
        $moved['B'].Commit | Should Be $tip
        $moved['B'].Base | Should Be 'claude/ky/a'
        # The planner restacks B first; C waits (bottom up).
        $plan = Get-DispatchPlan -Items @(Get-WorkItem | ForEach-Object { $_ | Add-Member -NotePropertyName OpenTweaks -NotePropertyValue 0 -PassThru }) -Projects @(Get-ProjectConfig) -BaseMoved $moved -Slots (Get-SlotState)
        ($plan.Waiting -join "`n") | Should Match 'C: waits for B to restack'
    }
    It 'restacks onto the main branch once the base has merged and its branch is gone' {
        Exit-SlotItem -Item 'A' | Out-Null
        Invoke-ScratchGit $w.Ky merge -q --no-ff -m 'Merge A' 'claude/ky/a' | Out-Null
        Invoke-ScratchGit $w.Ky branch -D 'claude/ky/a' | Out-Null
        $moved = Get-BaseMoved -Items @(Get-WorkItem) -Repos @(Get-RepoConfig)
        $moved['B'].Base | Should Be 'master'
        $moved['B'].Commit | Should Be @(Invoke-ScratchGit $w.Ky rev-parse master)[0]
    }
    Remove-ScratchWorld
}

Describe 'The "built on" notice (D15: nothing stale without a flag)' {
    $item = [pscustomobject]@{ Base = 'claude/ky/a'; BaseCommit = 'a2a2a2a2a2'; PacketBase = 'a1a1a1a1a1'; Properties = [ordered]@{ code_changed = 'false' } }
    It 'says what the item is built on' {
        (Get-StackNotice -Item $item)[0] | Should Be '> [!info] Built on `claude/ky/a` at `a2a2a2a`.'
    }
    It 'flags a packet recorded before its base changed' {
        (Get-StackNotice -Item $item)[1] | Should Match 'changed after this packet was recorded; restacked, code unchanged'
        $item.Properties['code_changed'] = 'true'
        (Get-StackNotice -Item $item)[1] | Should Match 'this item''s code changed: new recording below'
        $item.PacketBase = $item.BaseCommit
        @(Get-StackNotice -Item $item).Count | Should Be 1
    }
    It 'says when a restack is under way, and nothing for an item built on master' {
        (Get-StackNotice -Item $item -Moved ([pscustomobject]@{ Base = 'claude/ky/a'; Commit = 'a3' }))[1] | Should Match 'has changed since; restacking'
        @(Get-StackNotice -Item ([pscustomobject]@{ Base = 'master'; BaseCommit = 'x'; PacketBase = ''; Properties = [ordered]@{} })).Count | Should Be 0
    }
    It 'writes the notice under the note''s title, replaces it, and removes it' {
        $note = Join-Path $TestDrive 'B.md'
        Set-Content $note "---`nfileClass: Work item`n---`n# B`n`nBody text`n" -NoNewline
        Set-StackNotice -Path $note -Lines @('> one')
        (Read-NoteText $note) | Should Match "# B\n\n<!-- stack:start -->\n> one\n<!-- stack:end -->\n\nBody text"
        Set-StackNotice -Path $note -Lines @('> two', '> three')
        (Read-NoteText $note) | Should Match '> two\n> three\n<!-- stack:end -->'
        (Read-NoteText $note) | Should Not Match 'one'
        Set-StackNotice -Path $note -Lines @()
        (Read-NoteText $note) | Should Be "---`nfileClass: Work item`n---`n# B`n`nBody text`n"
    }
}

Describe 'The completion summary (OQ-19)' {
    $summary = [pscustomobject]@{
        built = @('Page titles from the studio''s name', 'robots.txt and sitemap.xml')
        choices = @('The sitemap lists only public pages (setting: none, an engineering choice)')
        review = @('Missing test for an empty studio name: fixed')
        tweaks = @()
        gates = @('Windows: 2140 passed. Linux: 5301 passed. Karma: 1890 passed.')
    }
    It 'has every part D11 lists, the merge commit and a link to the item note' {
        $lines = Get-CompletionSummary -Summary $summary -Item 'Beta 13.2' -MergeCommit 'abcdef1234567' -ItemLink 'obsidian://open?vault=Agent%20Work&file=Completed%2F2026%2F12%2FBeta%2013.2' -When ([datetime]'2026-12-09')
        $text = $lines -join "`n"
        $text | Should Match '^\*\*Completed 12/9/2026\*\* \(Beta 13.2, merged as `abcdef1`; \[the work item''s note\]\(obsidian://open\?vault=Agent%20Work'
        foreach ($part in 'Built:', 'Choices made without asking: The sitemap', 'Code review: Missing test', 'Your tweaks: none.', 'Gates on the merged tree: Windows: 2140') {
            $text | Should Match ([regex]::Escape($part))
        }
        $text | Should Match '  - robots.txt and sitemap.xml'
    }
    It 'refuses a summary with a part missing' {
        $partial = [pscustomobject]@{ built = @('x'); choices = @(); review = @(); gates = @('y') }
        { Get-CompletionSummary -Summary $partial -Item 'X' -MergeCommit 'abc1234' -ItemLink 'l' } | Should Throw 'has no tweaks'
    }
    It 'escapes a raw < outside code' {
        ConvertTo-SafeMarkdown 'a < b and `x < y`' | Should Be 'a \< b and `x < y`'
    }
    It 'goes at the end of the phase''s own section, and nothing else in the plan doc changes' {
        $doc = Join-Path $TestDrive 'Beta feedback.md'
        $before = "# Plan`r`n`r`n## Phase 13`r`n### 13.1 Search basics`r`n- [x] Titles`r`n`r`n### 13.2 Sitemaps`r`n- [x] robots.txt`r`n- [x] sitemap.xml`r`n`r`n### 13.3 Later`r`n- [ ] Not yet`r`n`r`n# Version history`r`n- v1`r`n"
        [IO.File]::WriteAllText($doc, $before)
        $lines = Get-CompletionSummary -Summary $summary -Item 'Beta 13.2' -MergeCommit 'abcdef1234567' -ItemLink 'l'
        Write-CompletionSummary -Doc $doc -Phase '13.2' -SummaryLines $lines
        $after = [IO.File]::ReadAllText($doc)
        $after | Should Match "- \[x\] sitemap.xml\r\n\r\n\*\*Completed .*\r\n(.*\r\n)*?- Gates on the merged tree: Windows: 2140 passed. Linux: 5301 passed. Karma: 1890 passed.\r\n\r\n### 13.3 Later"
        # Taking the summary out again gives back exactly the doc as it was.
        $removed = $after.Replace("`r`n`r`n" + ($lines -join "`r`n"), '')
        $removed | Should Be $before
    }
    It 'finds a phase by its number or by "Phase N", and refuses one that isn''t there' {
        $lines = @('# P', '## Phase 13 — Search', '### 13.1 x', '## Phase 14', 'y')
        (Get-PhaseSection -Lines $lines -Phase '13').Start | Should Be 1
        (Get-PhaseSection -Lines $lines -Phase '13').End | Should Be 3
        (Get-PhaseSection -Lines $lines -Phase '13.1').End | Should Be 3
        { Get-PhaseSection -Lines $lines -Phase '15' } | Should Throw "No heading for phase '15'"
    }
}

Describe 'Merging a signed-off item' {
    $w = New-ScratchWorld (Join-Path $TestDrive 'm')
    New-ScratchItem -World $w.Root -Name 'A' -Extra @{ needs_migration = 'true' }
    New-ScratchItem -World $w.Root -Name 'B' -DependsOn @('A')
    Enter-SlotItem -Item 'A' -Runner $script:RecordingRunner | Out-Null
    $a = Join-Path $w.Worktrees 'ky\a'
    Add-ScratchCommit $a 'feature.txt' 'A' | Out-Null
    It 'refuses without your sign-off' {
        { Start-ItemMerge -Item 'A' } | Should Throw "isn't signed off"
    }
    It 'refuses B before A has merged' {
        Set-WorkItemProperty -Name 'B' -Values ([ordered]@{ signed_off = $true })
        { Start-ItemMerge -Item 'B' } | Should Throw 'B merges after A'
    }
    It 'merges in the slot, then fast-forwards your checkout, deletes the branch and frees the slot' {
        Set-WorkItemProperty -Name 'A' -Values ([ordered]@{ signed_off = $true })
        @(Start-ItemMerge -Item 'A').Count | Should Be 0
        $r = Complete-ItemMerge -Item 'A'
        $r.Merged | Should Be $true
        @(Invoke-ScratchGit $w.Ky rev-parse master)[0] | Should Be $r.Commit
        Test-Path (Join-Path $w.Ky 'feature.txt') | Should Be $true
        (& git -C $w.Ky branch --list 'claude/ky/a') | Should BeNullOrEmpty
        (Get-SlotState)['a'] | Should BeNullOrEmpty
        (Get-MigrationReservation)['knottyyoga']['0023'].state | Should Be 'merged'
        @(Invoke-ScratchGit $w.Ky log -1 --format=%s master)[0] | Should Be 'Merge claude/ky/a: A'
    }
    It 'keeps the merge on a branch and waits for you when your checkout can''t fast-forward' {
        Set-WorkItemProperty -Name 'B' -Values ([ordered]@{ signed_off = $true })
        Enter-SlotItem -Item 'B' -Runner $script:RecordingRunner | Out-Null
        $b = Join-Path $w.Worktrees 'ky\a'
        Add-ScratchCommit $b 'b.txt' 'B' | Out-Null
        Set-WorkItemProperty -Name 'A' -Values ([ordered]@{ status = 'completed' })
        Invoke-ScratchGit $w.Ky checkout -q -b mason-local | Out-Null
        @(Start-ItemMerge -Item 'B').Count | Should Be 0
        $r = Complete-ItemMerge -Item 'B'
        $r.Merged | Should Be $false
        $r.Kept | Should Be 'claude/ky/b-merged'
        @(Invoke-ScratchGit $w.Ky rev-parse 'claude/ky/b-merged')[0] | Should Be $r.Commit
        $it = @(Get-WorkItem -Name 'B')[0]
        $it.Status | Should Be 'blocked'
        $it.Properties['blocked_reason'] | Should Match "your checkout isn't on master"
        Invoke-ScratchGit $w.Ky checkout -q master | Out-Null
        (Complete-ItemMerge -Item 'B').Merged | Should Be $true
        (& git -C $w.Ky branch --list 'claude/ky/b-merged') | Should BeNullOrEmpty
    }
    It 'reports the files in conflict and leaves the merge to resolve' {
        New-ScratchItem -World $w.Root -Name 'C'
        Enter-SlotItem -Item 'C' -Runner $script:RecordingRunner | Out-Null
        $c = Join-Path $w.Worktrees 'ky\a'
        Add-ScratchCommit $c 'README.md' 'C''s readme' | Out-Null
        Add-ScratchCommit $w.Ky 'README.md' 'master''s readme' | Out-Null
        Set-WorkItemProperty -Name 'C' -Values ([ordered]@{ signed_off = $true })
        @(Start-ItemMerge -Item 'C') | Should Be @('README.md')
        @(Get-WorkItem -Name 'C')[0].Properties['merge_conflicts'] | Should Be '1'
        { Complete-ItemMerge -Item 'C' } | Should Throw "isn't finished"
        Invoke-ScratchGit $c merge --abort | Out-Null
    }
    Remove-ScratchWorld
}
