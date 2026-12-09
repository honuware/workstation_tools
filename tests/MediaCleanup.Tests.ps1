# The media clean-up (plan 4.3): a signed-off work item's screenshots and recordings go a
# month after it merged; its note's embeds become one "removed on" line; nothing else changes.
$root = Split-Path -Parent $PSScriptRoot
Import-Module (Join-Path $root 'streams\Notes.psm1') -Force
Import-Module (Join-Path $root 'streams\WorkVault.psm1') -Force
Import-Module (Join-Path $root 'streams\Packet.psm1') -Force

$script:Body = @'
# {name}

## What I did and why
Kept the button where it was.

## Walkthrough

*Run 2, 12/1/2026 3:00 PM: 2 steps, 2 Expects, recording about 40 s.*

![[media/{name}/run-2/walkthrough.mp4]]

### Part A: Signed out

**A1.** Open the site.
![[media/{name}/run-2/01-a1-home.png]]
- Expect: The tab reads "Studio"

**A2.** Click Get Started.
- Expect: The page names itself

## Anything you'd like different?
- [x] Make the button red.
  - A1, before (run 1) and after (run 2):
    ![[media/{name}/run-1/01-a1-home.png|360]] ![[media/{name}/run-2/01-a1-home.png|360]]
  - Done: red. See ![[media/Other item/run-1/x.png]] for the other item's.

## Sign-off
Tick it.
'@

function New-CleanupItem([string]$Vault, [string]$Name, [string]$Folder, [bool]$SignedOff, [string]$CompletedOn) {
    $dir = Join-Path $Vault $Folder
    New-Item -ItemType Directory -Force $dir | Out-Null
    $front = "---`nfileClass: Work item`nstatus: $(if ($Folder -like 'Completed*') { 'completed' } else { 'for-you' })`nsigned_off: $($SignedOff.ToString().ToLower())`n"
    if ($CompletedOn) { $front += "completed_on: $CompletedOn`n" }
    $front += "---`n"
    $path = Join-Path $dir "$Name.md"
    [IO.File]::WriteAllText($path, $front + $script:Body.Replace("`r`n", "`n").Replace('{name}', $Name), (New-Object System.Text.UTF8Encoding($false)))
    foreach ($run in 'run-1', 'run-2') {
        $media = Join-Path $Vault "media\$Name\$run"
        New-Item -ItemType Directory -Force $media | Out-Null
        foreach ($f in '01-a1-home.png', 'walkthrough.mp4') { Set-Content (Join-Path $media $f) 'x' }
    }
    Set-Content (Join-Path $Vault "media\$Name\walkthrough.mjs") '// the script'
    $path
}

Describe 'Which notes lose their media' {
    $vault = Join-Path $TestDrive 'v'
    $now = [datetime]'2026-12-09T03:00:00'
    New-CleanupItem $vault 'Merged 31 days ago' 'Completed\2026\11' $true '2026-11-08' | Out-Null
    New-CleanupItem $vault 'Merged 30 days ago' 'Completed\2026\11' $true '2026-11-09' | Out-Null
    New-CleanupItem $vault 'Merged 29 days ago' 'Completed\2026\11' $true '2026-11-10' | Out-Null
    New-CleanupItem $vault 'Waiting a year' 'For you' $false '' | Out-Null
    New-CleanupItem $vault 'Signed off, not merged' 'For you' $true '' | Out-Null
    New-CleanupItem $vault 'Completed unsigned' 'Completed\2025\01' $false '2025-01-02' | Out-Null
    It 'picks the signed-off notes merged a month (30 days) ago or more, and no other' {
        @(Get-MediaCleanupItem -Vault $vault -Now $now | ForEach-Object Name | Sort-Object) | Should Be @('Merged 30 days ago', 'Merged 31 days ago')
    }
    It 'cleans a note signed off 31 days ago' {
        @(Invoke-MediaCleanup -Vault $vault -Now $now) | Should Be @('removed 2 runs of Merged 31 days ago', 'removed 2 runs of Merged 30 days ago')
        Test-Path (Join-Path $vault 'media\Merged 31 days ago\run-1') | Should Be $false
        Test-Path (Join-Path $vault 'media\Merged 31 days ago\run-2') | Should Be $false
        Test-Path (Join-Path $vault 'media\Merged 31 days ago\walkthrough.mjs') | Should Be $true
    }
    It 'leaves one 29 days ago, and an unsigned note of any age, alone' {
        foreach ($n in 'Merged 29 days ago', 'Waiting a year', 'Signed off, not merged', 'Completed unsigned') {
            Test-Path (Join-Path $vault "media\$n\run-2\walkthrough.mp4") | Should Be $true
            (Read-NoteText @(Get-WorkItem -Vault $vault -Name $n)[0].Path) | Should Match ([regex]::Escape("![[media/$n/run-2/walkthrough.mp4]]"))
        }
    }
    It 'records when, and doesn''t clean the same note twice' {
        Get-PropertyValue @(Get-WorkItem -Vault $vault -Name 'Merged 31 days ago')[0].Properties 'media_removed_on' '' | Should Be '2026-12-09'
        @(Invoke-MediaCleanup -Vault $vault -Now $now).Count | Should Be 0
    }
    It 'says what it would do with -DryRun, and does nothing (the next day, the 29-day note turns 30)' {
        $later = $now.AddDays(1)
        @(Invoke-MediaCleanup -Vault $vault -Now $later -DryRun) | Should Be @('would remove 2 runs of Merged 29 days ago (merged 2026-11-10)')
        Test-Path (Join-Path $vault 'media\Merged 29 days ago\run-1') | Should Be $true
    }
}

Describe 'The note after its media goes' {
    $vault = Join-Path $TestDrive 'n'
    $path = New-CleanupItem $vault 'Beta 13.2' 'Completed\2026\11' $true '2026-11-01'
    $before = Read-NoteText $path
    Invoke-MediaCleanup -Vault $vault -Now ([datetime]'2026-12-09') | Out-Null
    $after = Read-NoteText $path
    It 'replaces the embeds with one "removed on" line, where the first was' {
        ([regex]::Matches($after, 'Screenshots and recording removed on 12/9/2026\.')).Count | Should Be 1
        $after | Should Match ([regex]::Escape("recording about 40 s.*`n`n*Screenshots and recording removed on 12/9/2026.*`n`n### Part A"))
        $after | Should Not Match '!\[\[media/Beta 13\.2/'
    }
    It 'changes nothing else: take the embeds out of both, and the text is the same' {
        $strip = {
            param($t)
            $t = $t -replace '(?m)^\*Screenshots and recording removed on [^*]+\*\r?\n', ''
            $t = $t -replace '(?m)^media_removed_on: .*\r?\n', ''
            $lines = foreach ($l in ($t -split '\n')) {
                $left = ($l -replace '!\[\[media/Beta 13\.2/[^\]]*\]\]', '').TrimEnd()
                if ($l -match '!\[\[media/Beta 13\.2/' -and -not $left.Trim()) { continue }
                $(if ($l -match '!\[\[media/Beta 13\.2/') { $left } else { $l })
            }
            $lines -join "`n"
        }
        (& $strip $after) | Should Be (& $strip $before)
    }
    It 'keeps another item''s embed, and the text around an embed on the same line' {
        $after | Should Match ([regex]::Escape('  - Done: red. See ![[media/Other item/run-1/x.png]] for the other item''s.'))
        $after | Should Match ([regex]::Escape("**A1.** Open the site.`n- Expect: The tab reads `"Studio`""))
    }
}

Describe 'Remove-MediaEmbed' {
    It 'returns the text unchanged when it has no embeds of the item' {
        Remove-MediaEmbed -Text "a`r`n![[media/B/run-1/x.png]]`r`n" -Item 'A' -When ([datetime]'2026-12-09') | Should Be "a`r`n![[media/B/run-1/x.png]]`r`n"
    }
    It 'keeps Windows line endings, and treats a name''s regex characters as text' {
        Remove-MediaEmbed -Text "a`r`n![[media/C++ (1)/run-1/x.png]]`r`nb" -Item 'C++ (1)' -When ([datetime]'2026-12-09') |
            Should Be "a`r`n*Screenshots and recording removed on 12/9/2026.*`r`nb"
    }
}

Describe 'clean_media.ps1' {
    It 'cleans the work vault it''s pointed at, and says so' {
        $vault = Join-Path $TestDrive 's'
        New-CleanupItem $vault 'Old one' 'Completed\2026\01' $true '2026-01-05' | Out-Null
        $out = & powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $root 'clean_media.ps1') -Vault $vault -DryRun 2>&1 | ForEach-Object { "$_" }
        $out | Should Be 'would remove 2 runs of Old one (merged 2026-01-05)'
        $out = & powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $root 'clean_media.ps1') -Vault $vault 2>&1 | ForEach-Object { "$_" }
        $out | Should Be 'removed 2 runs of Old one'
        $out = & powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $root 'clean_media.ps1') -Vault $vault 2>&1 | ForEach-Object { "$_" }
        $out | Should Be 'Nothing to clean.'
    }
}
