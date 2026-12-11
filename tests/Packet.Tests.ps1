# The review packet (plan Phase 3): the walkthrough kit's own tests (node --test), the
# note's Walkthrough and Gates sections, tweaks' before and after, the comparison note,
# and packet.ps1 end to end on a scratch vault and slot.
$root = Split-Path -Parent $PSScriptRoot
Import-Module (Join-Path $root 'streams\Notes.psm1') -Force
Import-Module (Join-Path $root 'streams\WorkVault.psm1') -Force
Import-Module (Join-Path $root 'streams\Packet.psm1') -Force

function New-Run([string]$MediaDir, [int]$Number, [object[]]$Steps, [hashtable]$Extra = @{}) {
    $folder = Join-Path $MediaDir "run-$Number"
    New-Item -ItemType Directory -Force $folder | Out-Null
    $data = [ordered]@{
        started = '2026-12-08T19:45:00.000Z'; parts = @(@{ label = 'A'; title = 'Signed out'; window = 'you'; start = 0; end = 5 })
        steps = $Steps; expectCount = @($Steps | ForEach-Object { @($_.expects).Count } | Measure-Object -Sum).Sum
        failed = @($Steps | ForEach-Object { @($_.expects | Where-Object { -not $_.ok }).Count } | Measure-Object -Sum).Sum
        recording = 'walkthrough.mp4'; recordingSeconds = 125
    }
    foreach ($k in $Extra.Keys) { $data[$k] = $Extra[$k] }
    [IO.File]::WriteAllText((Join-Path $folder 'walkthrough.json'), ($data | ConvertTo-Json -Depth 6))
    $folder
}
function New-Step([string]$Id, [string]$Text, [string[]]$Shots, [object[]]$Expects = @(), [string]$Part = 'A') {
    @{ id = $Id; text = $Text; part = $Part; shots = @($Shots); expects = @($Expects) }
}
function New-Expect([string]$Text, [bool]$Ok = $true, [string]$Detail = '') { @{ text = $Text; ok = $Ok; detail = $Detail } }

Describe 'The walkthrough kit' {
    It 'passes its own tests (node --test packet\tests): the clock, Parts, steps, and a real recording' {
        $saved = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
        $out = & node --test (Join-Path $root 'packet\tests\kit.test.mjs') 2>&1 | ForEach-Object { "$_" }
        $code = $LASTEXITCODE
        $ErrorActionPreference = $saved
        if ($code -ne 0) { $out | Where-Object { $_ -match '^not ok|error' } | Write-Host }
        $code | Should Be 0
        ($out | Where-Object { $_ -match '^# fail (\d+)' } | ForEach-Object { [int]$Matches[1] }) | Should Be 0
    }
    It 'passes the per-step checks'' tests (TypeScript, node --experimental-strip-types): sizes, errors, baselines, email, spelling, Mailpit per slot, and the self-test site in both engines' {
        $saved = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
        $tests = 'checks', 'slot-mail', 'self-test' | ForEach-Object { Join-Path $root "packet\tests\$_.test.mts" }
        $out = & node --no-warnings --experimental-strip-types --test @tests 2>&1 | ForEach-Object { "$_" }
        $code = $LASTEXITCODE
        $ErrorActionPreference = $saved
        if ($code -ne 0) { $out | Where-Object { $_ -match '^not ok|error' } | Write-Host }
        $code | Should Be 0
        ($out | Where-Object { $_ -match '^# fail (\d+)' } | ForEach-Object { [int]$Matches[1] }) | Should Be 0
    }
}

Describe 'Walkthrough runs' {
    $media = Join-Path $TestDrive 'media\Beta 13.2'
    It 'numbers each run''s folder after the last' {
        (Split-Path (New-WalkthroughRun -MediaDir $media) -Leaf) | Should Be 'run-1'
        (Split-Path (New-WalkthroughRun -MediaDir $media) -Leaf) | Should Be 'run-2'
    }
    It 'reads the latest finished run, the one before it, or none' {
        Get-WalkthroughRun -MediaDir $media | Should Be $null
        New-Run $media 1 @(New-Step 'A1' 'Open.' @('01-a1.png')) | Out-Null
        (Get-WalkthroughRun -MediaDir $media).Number | Should Be 1
        Get-WalkthroughRun -MediaDir $media -Previous | Should Be $null
        New-Run $media 3 @(New-Step 'A1' 'Open.' @('01-a1.png')) | Out-Null
        $latest = Get-WalkthroughRun -MediaDir $media
        $latest.Number | Should Be 3
        $latest.Embed | Should Be 'media/Beta 13.2/run-3'
        (Get-WalkthroughRun -MediaDir $media -Previous).Number | Should Be 1
    }
}

Describe 'The Walkthrough section' {
    $media = Join-Path $TestDrive 'media\Beta 13.2'
    It 'puts the recording first, then each Part''s steps with their screenshots and Expect lines' {
        New-Run $media 1 @(
            (New-Step 'A1' 'Open the site.' @('01-a1-home.png') @((New-Expect 'The tab reads "Knotty Yoga".')))
            (New-Step 'A2' 'Click <Get Started>.' @('02-a2-start.png', '03-a2-menu.png') @((New-Expect 'Two buttons.'), (New-Expect 'A heading.')))
            (New-Step 'B1' 'Sign in.' @() @((New-Expect 'Your name in the header.')) 'B')
        ) | Out-Null
        $lines = Get-WalkthroughLines -Run (Get-WalkthroughRun -MediaDir $media)
        $lines[0] | Should Match '^\*Run 1, .*: 3 steps, 4 Expects, recording about 2 min 5 s\.\*$'
        $lines | Should Not Match '\[!warning\]'
        $text = $lines -join "`n"
        $text | Should Match ([regex]::Escape("![[media/Beta 13.2/run-1/walkthrough.mp4]]`n`n### Part A: Signed out`n`n**A1.** Open the site.`n![[media/Beta 13.2/run-1/01-a1-home.png]]`n- Expect: The tab reads `"Knotty Yoga`"."))
        $text | Should Match ([regex]::Escape("**A2.** Click \<Get Started>.`n![[media/Beta 13.2/run-1/02-a2-start.png]]`n![[media/Beta 13.2/run-1/03-a2-menu.png]]`n- Expect: Two buttons.`n- Expect: A heading."))
        $text | Should Match ([regex]::Escape("### Part B`n`n**B1.** Sign in.`n- Expect: Your name in the header."))
        $lines[-1] | Should Be '- Expect: Your name in the header.'
    }
    It 'counts the Expects that didn''t hold at the top, and says what was seen under each' {
        New-Run $media 2 @(New-Step 'A1' 'Open the site.' @('01-a1.png') @((New-Expect 'The tab reads "Knotty Yoga".' $false 'Knotty Yoga Fitness'))) | Out-Null
        $lines = Get-WalkthroughLines -Run (Get-WalkthroughRun -MediaDir $media)
        $lines -contains '> [!warning] 1 of 1 Expects didn''t hold in this run (marked below).' | Should Be $true
        $lines -contains '- **Didn''t hold:** The tab reads "Knotty Yoga". (saw: Knotty Yoga Fitness)' | Should Be $true
    }
    It 'flags a run that crossed midnight' {
        New-Run $media 3 @(New-Step 'A1' 'Open.' @()) @{ crossedMidnight = $true } | Out-Null
        (Get-WalkthroughLines -Run (Get-WalkthroughRun -MediaDir $media)) -join "`n" | Should Match 'crossed midnight'
    }
}

Describe 'The Gates section' {
    $results = Join-Path $TestDrive 'results.log'
    $row = { param($when, $gate, $line, $item, $commit) "$when`ta`t$gate`t0`t5`t$line`tC:\log`t$item`tclaude/ky/x`t$commit" }
    Set-Content $results -Encoding UTF8 -Value @(
        "2026-12-07 10:00`tmaster`tky-win`t0`t5`tknottyyoga Windows: 6300 passed`tC:\log"
        (& $row '2026-12-08 10:00' 'ky-win' 'knottyyoga Windows: 6360 passed' 'Beta 13.2' 'aaa1111')
        (& $row '2026-12-08 10:10' 'ky-linux' 'knottyyoga Linux: 6360 passed' 'Beta 13.2' 'aaa1111')
        (& $row '2026-12-08 11:00' 'ky-win' 'knottyyoga Windows: FAILED: 1 of 6361 failed (X.Y)' 'Other item' 'ccc3333')
        (& $row '2026-12-08 12:00' 'ky-win' 'knottyyoga Windows: 6362 passed' 'Beta 13.2' 'bbb2222')
    )
    It 'takes each gate''s latest result for this item only' {
        $rows = @(Get-GateResultRow -ResultsFile $results -Item 'Beta 13.2')
        ($rows | ForEach-Object { "$($_.Gate)=$($_.Commit)" }) -join ',' | Should Be 'ky-linux=aaa1111,ky-win=bbb2222'
    }
    It 'says which commit each ran on, and which need a rerun since the branch moved on' {
        $lines = Get-GateLines -ResultsFile $results -Item 'Beta 13.2' -Commit 'bbb2222'
        $lines | Should Be @(
            '- knottyyoga Linux: 6360 passed (on `aaa1111`; the branch has moved on since, so this needs a rerun)'
            '- knottyyoga Windows: 6362 passed (on `bbb2222`)')
    }
    It 'says so when no gate has run on the branch' {
        Get-GateLines -ResultsFile $results -Item 'Nothing yet' | Should Be 'No gate has run on this item''s branch yet.'
        Get-GateLines -ResultsFile (Join-Path $TestDrive 'none.log') -Item 'Beta 13.2' | Should Be 'No gate has run on this item''s branch yet.'
    }
}

Describe 'Writing a section of the note' {
    $note = Join-Path $TestDrive 'Item.md'
    $original = "---`nstatus: active`n---`n# Item`n`n## What I did and why`nBuilt it.`n`n## Walkthrough`n*placeholder*`n`n## Anything you'd like different?`n- [ ] `n`n## Sign-off`nTick it.`n"
    It 'replaces only that section''s text, and leaves the rest of the note as it was' {
        Set-Content $note -Value $original -NoNewline
        Set-NoteSection -Path $note -Heading 'Walkthrough' -Lines @('line one', 'line two')
        [IO.File]::ReadAllText($note) | Should Be $original.Replace("*placeholder*`n", "`nline one`nline two`n")
        Set-NoteSection -Path $note -Heading 'Walkthrough' -Lines @('again')
        [IO.File]::ReadAllText($note) | Should Be $original.Replace("*placeholder*`n", "`nagain`n")
    }
    It 'adds a missing section before Sign-off, and replaces the last section without a trailing gap' {
        Set-Content $note -Value $original -NoNewline
        Set-NoteSection -Path $note -Heading 'Gates' -Lines @('- ky: 1 passed')
        [IO.File]::ReadAllText($note) | Should Match ([regex]::Escape("- [ ] `n`n## Gates`n`n- ky: 1 passed`n`n## Sign-off`nTick it.`n"))
        Set-NoteSection -Path $note -Heading 'Sign-off' -Lines @('Ticked.')
        [IO.File]::ReadAllText($note) | Should Match ([regex]::Escape("## Sign-off`n`nTicked.`n")+'$')
    }
}

Describe 'A tweak''s before and after' {
    $media = Join-Path $TestDrive 'media\Beta 13.2'
    It 'shows only the after when there''s no earlier run' {
        New-Run $media 1 @(New-Step 'A2' 'Click.' @('02-a2.png')) | Out-Null
        Get-TweakScreenshotLines -MediaDir $media -Steps 'A2' | Should Be @('  - A2, after (run 1):', '    ![[media/Beta 13.2/run-1/02-a2.png|360]]')
    }
    It 'shows each step''s screenshots from the run before and the latest, side by side' {
        New-Run $media 2 @((New-Step 'A2' 'Click.' @('02-a2.png')), (New-Step 'B1' 'Sign in.' @('05-b1.png') -Part 'B')) | Out-Null
        Get-TweakScreenshotLines -MediaDir $media -Steps 'A2', 'B1' | Should Be @(
            '  - A2, before (run 1) and after (run 2):'
            '    ![[media/Beta 13.2/run-1/02-a2.png|360]] ![[media/Beta 13.2/run-2/02-a2.png|360]]'
            '  - B1, after (run 2):'
            '    ![[media/Beta 13.2/run-2/05-b1.png|360]]')
    }
    It 'refuses a step the latest run doesn''t have' {
        { Get-TweakScreenshotLines -MediaDir $media -Steps 'Z9' } | Should Throw "Step Z9 isn't in run 2"
    }
}

Describe 'Comparing a decision''s options (D10)' {
    $vault = Join-Path $TestDrive 'vault'
    New-Item -ItemType Directory -Force (Join-Path $vault 'For you') | Out-Null
    New-Run (Join-Path $vault 'media\Beta 11.4 a') 1 @((New-Step 'A1' 'Open | Book.' @('01-a1.png')), (New-Step 'A2' 'Click Book.' @('02-a2.png'))) | Out-Null
    New-Run (Join-Path $vault 'media\Beta 11.4 b') 2 @((New-Step 'A1' 'Open | Book.' @('01-a1.png')), (New-Step 'B1' 'Book from the card.' @('03-b1.png') -Part 'B')) | Out-Null
    It 'lays the options side by side: their recordings, then a row per step and a column per option' {
        $path = New-ComparisonNote -Vault $vault -Title 'Beta 11.4: where Book goes' -Options @(@{ Name = 'A'; Item = 'Beta 11.4 a' }, @{ Name = 'B'; Item = 'Beta 11.4 b' })
        $path | Should Be (Join-Path $vault 'For you\Beta 11.4- where Book goes.md')
        $text = [IO.File]::ReadAllText($path)
        $text | Should Match ([regex]::Escape("options:`n  - `"[[Beta 11.4 a]]`"`n  - `"[[Beta 11.4 b]]`""))
        $text | Should Match ([regex]::Escape("- [ ] Option A: [[Beta 11.4 a]]`n- [ ] Option B: [[Beta 11.4 b]]"))
        $text | Should Match ([regex]::Escape("### Option B`n![[media/Beta 11.4 b/run-2/walkthrough.mp4]]"))
        $text | Should Match ([regex]::Escape("| Step | Option A | Option B |`n|---|---|---|`n| **A1** Open \| Book. | ![[media/Beta 11.4 a/run-1/01-a1.png\|360]] | ![[media/Beta 11.4 b/run-2/01-a1.png\|360]] |`n| **A2** Click Book. | ![[media/Beta 11.4 a/run-1/02-a2.png\|360]] | - |"))
        $text | Should Match ([regex]::Escape("### Part B`n`n| Step | Option A | Option B |`n|---|---|---|`n| **B1** Book from the card. | - | ![[media/Beta 11.4 b/run-2/03-b1.png\|360]] |"))
    }
    It 'reads the comparison back for Queue.md: its options, when it was made, and the one you ticked' {
        $c = @(Get-ComparisonNote -Vault $vault)
        $c.Count | Should Be 1
        $c[0].Name | Should Be 'Beta 11.4- where Book goes'
        ($c[0].Options -join ',') | Should Be 'A,B'
        $c[0].Created | Should Match '^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d$'
        $c[0].Chosen | Should Be ''
        $path = $c[0].Path
        [IO.File]::WriteAllText($path, [IO.File]::ReadAllText($path).Replace('- [ ] Option B:', '- [x] Option B:'))
        (@(Get-ComparisonNote -Vault $vault))[0].Chosen | Should Be 'B'
        [IO.File]::WriteAllText($path, [IO.File]::ReadAllText($path).Replace('- [x] Option B:', '- [ ] Option B:'))
    }
    It 'refuses one option, four, an option with no run, and a note that''s already there' {
        { New-ComparisonNote -Vault $vault -Title 'T' -Options @(@{ Name = 'A'; Item = 'Beta 11.4 a' }) } | Should Throw 'two or three options'
        { New-ComparisonNote -Vault $vault -Title 'T' -Options @(@{ Name = 'A'; Item = 'Beta 11.4 a' }, @{ Name = 'B'; Item = 'Nope' }) } | Should Throw 'has no walkthrough run'
        { New-ComparisonNote -Vault $vault -Title 'Beta 11.4: where Book goes' -Options @(@{ Name = 'A'; Item = 'Beta 11.4 a' }, @{ Name = 'B'; Item = 'Beta 11.4 b' }) } | Should Throw 'already a note'
    }
}

Describe 'packet.ps1, end to end' {
    $playwright = 'C:\Users\mason\source\repos\knottyyoga\ui\node_modules\playwright'
    $haveTools = (Test-Path (Join-Path $playwright 'index.mjs'))
    $source = Join-Path $TestDrive 'Knotty Yoga'
    $vault = Join-Path $TestDrive 'Agent Work'
    $wt = Join-Path $TestDrive 'wt'
    $saved = @{ v = $env:WORKSTATION_WORK_VAULT; w = $env:WORKSTATION_WORKTREE_ROOT }
    It 'runs the item''s walkthrough in its slot, records it, and writes the Walkthrough and Gates sections' -Skip:(-not $haveTools) {
        foreach ($p in 'dataview', 'metadata-menu', 'obsidian-git') { New-Item -ItemType Directory -Force (Join-Path $source ".obsidian\plugins\$p") | Out-Null }
        & (Join-Path $root 'vault\setup_work_vault.ps1') -Vault $vault -SourceVault $source | Out-Null
        $env:WORKSTATION_WORK_VAULT = $vault
        $env:WORKSTATION_WORKTREE_ROOT = $wt
        try {
            # The slot: its UI's Playwright (a junction to your checkout's) and a git repo for the commit.
            $slot = Join-Path $wt 'ky\a'
            New-Item -ItemType Directory -Force (Join-Path $slot 'ui\node_modules') | Out-Null
            cmd /c mklink /J (Join-Path $slot 'ui\node_modules\playwright') $playwright | Out-Null
            $saveEap = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
            & git -C $slot init -q 2>&1 | Out-Null; & git -C $slot -c user.name=t -c user.email=t@example.invalid commit -q --allow-empty -m x 2>&1 | Out-Null
            $head = [string](& git -C $slot rev-parse --short HEAD)
            $ErrorActionPreference = $saveEap
            # The item, in slot a, with its walkthrough script beside its media.
            $template = [IO.File]::ReadAllText((Join-Path $vault 'Templates\Work item.md')).Replace('{{title}}', 'Kit item')
            $note = Join-Path $vault 'Active\Kit item.md'
            [IO.File]::WriteAllText($note, $template)
            Set-NoteProperty -Path $note -Values ([ordered]@{ project = '[[Knotty Yoga]]'; repo = '[[knottyyoga]]'; slot = 'a'; status = 'active'; branch = 'claude/ky/kit-item' })
            $media = Join-Path $vault 'media\Kit item'
            New-Item -ItemType Directory -Force $media | Out-Null
            Set-Content (Join-Path $media 'walkthrough.mjs') -Encoding ASCII -Value @'
const { startWalkthrough } = await import(process.env.WALK_KIT);
const { chromium } = await import(process.env.WALK_PLAYWRIGHT);
const walk = await startWalkthrough({ chromium, out: process.env.WALK_OUT, pause: 200, slowMo: 0 });
const page = await walk.newWindow('you');
walk.part(page, 'A', 'The environment');
await page.goto('data:text/html,<h1>Hello</h1>');
await walk.step(page, 'A1', 'Open the page.');
walk.expect('The base is the slot\'s ng serve', process.env.WALK_BASE === 'http://localhost:4210', process.env.WALK_BASE);
walk.expect('The server is the slot\'s', process.env.WALK_SERVER === 'http://127.0.0.1:18180', process.env.WALK_SERVER);
walk.expect('The database is the slot\'s', process.env.WALK_DATABASE === 'stream_ky_a', process.env.WALK_DATABASE);
await walk.shot(page, 'hello');
process.exit(await walk.finish());
'@
            $results = Join-Path $TestDrive 'results.log'
            Set-Content $results -Encoding UTF8 -Value "2026-12-08 12:00`ta`tky-win`t0`t5`tknottyyoga Windows: 6362 passed`tC:\log`tKit item`tclaude/ky/kit-item`t$head"

            $out = & powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $root 'packet.ps1') -Item 'Kit item' -Run -Write -ResultsFile $results 2>&1 | ForEach-Object { "$_" }
            $LASTEXITCODE | Should Be 0
            ($out -join "`n") | Should Match '3/3 Expects held'
            foreach ($f in '01-a1-hello.png', 'walkthrough.mp4', 'contact-sheet.jpg', 'walkthrough.json') { Test-Path (Join-Path $media "run-1\$f") | Should Be $true }
            Test-Path (Join-Path $media 'run-1\raw') | Should Be $false
            $text = [IO.File]::ReadAllText($note)
            $text | Should Match ([regex]::Escape("![[media/Kit item/run-1/walkthrough.mp4]]"))
            $text | Should Match ([regex]::Escape("**A1.** Open the page.`n![[media/Kit item/run-1/01-a1-hello.png]]"))
            $text | Should Match ([regex]::Escape("- knottyyoga Windows: 6362 passed (on ``$head``)"))
        } finally {
            $env:WORKSTATION_WORK_VAULT = $saved.v
            $env:WORKSTATION_WORKTREE_ROOT = $saved.w
            $junction = Join-Path $wt 'ky\a\ui\node_modules\playwright'
            if (Test-Path $junction) { cmd /c rmdir $junction | Out-Null }
        }
    }
}
