# The review packet (plan Phase 3, D3): a work item's walkthrough runs, and the sections of
# its note made from them and from the gate results.
#
#   <vault>\media\<item>\walkthrough.mjs    the phase's walkthrough script (packet\walkthrough-kit.mjs)
#   <vault>\media\<item>\run-<n>\           one run: a screenshot per step, walkthrough.json,
#                                           walkthrough.mp4, contact-sheet.jpg
#
# media\ is kept out of git by the vault's .gitignore, and deleted a month after sign-off (4.3).
# Each run has its own folder, so a tweak can show the screen before and after it (3.3).
Set-StrictMode -Version 2.0
Import-Module (Join-Path $PSScriptRoot 'Notes.psm1')
Import-Module (Join-Path $PSScriptRoot 'WorkVault.psm1')
Import-Module (Join-Path $PSScriptRoot 'Stacks.psm1')

function Get-ItemMediaDir {
    param([Parameter(Mandatory = $true)][string]$Vault, [Parameter(Mandatory = $true)][string]$Item)
    Join-Path (Join-Path $Vault 'media') $Item
}

function Get-RunNumbers([string]$MediaDir) {
    if (-not (Test-Path $MediaDir)) { return @() }
    @(Get-ChildItem $MediaDir -Directory | Where-Object { $_.Name -match '^run-(\d+)$' } | ForEach-Object { [int]($_.Name.Substring(4)) } | Sort-Object)
}

function New-WalkthroughRun {
    <# The next run's folder, media\<item>\run-<n>. #>
    param([Parameter(Mandatory = $true)][string]$MediaDir)
    $numbers = @(Get-RunNumbers $MediaDir)
    $next = $(if ($numbers.Count) { $numbers[-1] + 1 } else { 1 })
    $folder = Join-Path $MediaDir "run-$next"
    New-Item -ItemType Directory -Force $folder | Out-Null
    $folder
}

function Get-WalkthroughRun {
    <# A finished run (it has walkthrough.json): the latest, or -Number, or the one before the
       latest with -Previous. $null when there's none. #>
    param([Parameter(Mandatory = $true)][string]$MediaDir, [int]$Number = 0, [switch]$Previous)
    $done = @(Get-RunNumbers $MediaDir | Where-Object { Test-Path (Join-Path (Join-Path $MediaDir "run-$_") 'walkthrough.json') })
    if (-not $done.Count) { return $null }
    $n = $(if ($Number) { $Number } elseif ($Previous) { if ($done.Count -lt 2) { return $null }; $done[-2] } else { $done[-1] })
    if ($done -notcontains $n) { return $null }
    $folder = Join-Path $MediaDir "run-$n"
    $item = Split-Path $MediaDir -Leaf
    [pscustomobject]@{
        Number   = $n
        Folder   = $folder
        Embed    = "media/$item/run-$n"
        Data     = [IO.File]::ReadAllText((Join-Path $folder 'walkthrough.json')) | ConvertFrom-Json
    }
}

function Get-JsonValue($Object, [string]$Name, $Default = $null) {
    if ($null -ne $Object -and $Object.PSObject.Properties.Name -contains $Name -and $null -ne $Object.$Name) { return $Object.$Name }
    $Default
}

function Get-WalkthroughLines {
    <# The note's Walkthrough section from a run: the recording first, then each Part's steps,
       each with its screenshots and its Expect lines (D3). An Expect that didn't hold says
       what was seen instead, and a callout at the top counts them. #>
    param([Parameter(Mandatory = $true)]$Run)
    $d = $Run.Data
    $steps = @(Get-JsonValue $d 'steps' @())
    $failed = [int](Get-JsonValue $d 'failed' 0)
    $expects = [int](Get-JsonValue $d 'expectCount' 0)
    $when = [datetime]::Parse([string](Get-JsonValue $d 'started' (Get-Date).ToString('o'))).ToLocalTime()
    $seconds = [int](Get-JsonValue $d 'recordingSeconds' 0)
    $length = $(if ($seconds) { ', recording about ' + $(if ($seconds -ge 60) { "$([math]::Floor($seconds / 60)) min $($seconds % 60) s" } else { "$seconds s" }) } else { '' })
    $lines = @("*Run $($Run.Number), $($when.ToString('M/d/yyyy h:mm tt')): $($steps.Count) steps, $expects Expects$length.*", '')
    if ($failed) {
        $lines += "> [!warning] $failed of $expects Expects didn't hold in this run (marked below)."
        $lines += ''
    }
    if ([bool](Get-JsonValue $d 'crossedMidnight' $false)) {
        $lines += '> [!warning] This run crossed midnight, so the day''s figures changed partway through: run it again.'
        $lines += ''
    }
    $recording = Get-JsonValue $d 'recording' ''
    if ($recording) { $lines += "![[$($Run.Embed)/$recording]]"; $lines += '' }
    $titles = @{}
    foreach ($p in @(Get-JsonValue $d 'parts' @())) { if (-not $titles.ContainsKey([string]$p.label)) { $titles[[string]$p.label] = [string](Get-JsonValue $p 'title' '') } }
    $part = $null
    foreach ($s in $steps) {
        $label = [string](Get-JsonValue $s 'part' '')
        if ($label -and $label -ne $part) {
            $part = $label
            $title = $(if ($titles.ContainsKey($label) -and $titles[$label]) { ": $(ConvertTo-SafeMarkdown $titles[$label])" } else { '' })
            $lines += "### Part $label$title"
            $lines += ''
        }
        $lines += "**$($s.id).** $(ConvertTo-SafeMarkdown ([string]$s.text))"
        foreach ($shot in @(Get-JsonValue $s 'shots' @())) { $lines += "![[$($Run.Embed)/$shot]]" }
        foreach ($e in @(Get-JsonValue $s 'expects' @())) {
            $text = ConvertTo-SafeMarkdown ([string]$e.text)
            if ($e.ok) { $lines += "- Expect: $text" }
            else {
                $seen = [string](Get-JsonValue $e 'detail' '')
                $lines += "- **Didn't hold:** $text" + $(if ($seen) { " (saw: $(ConvertTo-SafeMarkdown $seen))" } else { '' })
            }
        }
        $lines += ''
    }
    $last = $lines.Count - 1
    while ($last -ge 0 -and -not $lines[$last]) { $last-- }
    @($lines[0..$last])
}

function Get-GateResultRow {
    <# The results log's rows for -Item: the latest per gate, oldest gate first. Columns: started,
       stream, gate, exit code, minutes, result line, log, item, branch, commit. #>
    param([Parameter(Mandatory = $true)][string]$ResultsFile, [Parameter(Mandatory = $true)][string]$Item)
    if (-not (Test-Path $ResultsFile)) { return @() }
    $latest = [ordered]@{}
    foreach ($line in [IO.File]::ReadAllLines($ResultsFile)) {
        $f = $line -split "`t"
        if ($f.Count -lt 10 -or $f[7] -ne $Item) { continue }
        $row = [pscustomobject]@{ Started = $f[0]; Gate = $f[2]; ExitCode = $f[3]; Line = $f[5]; Branch = $f[8]; Commit = $f[9] }
        if ($latest.Contains($row.Gate)) { $latest.Remove($row.Gate) }
        $latest[$row.Gate] = $row
    }
    @($latest.Values)
}

function Get-GateLines {
    <# The note's Gates section (D3): each gate's latest count on the item's branch, and
       whether it ran on the branch's latest commit. #>
    param([Parameter(Mandatory = $true)][string]$ResultsFile, [Parameter(Mandatory = $true)][string]$Item, [string]$Commit)
    $rows = @(Get-GateResultRow -ResultsFile $ResultsFile -Item $Item)
    if (-not $rows.Count) { return @('No gate has run on this item''s branch yet.') }
    $lines = @()
    foreach ($r in $rows) {
        $where = $(if (-not $r.Commit) { '' }
                   elseif ($Commit -and -not $Commit.StartsWith($r.Commit) -and -not $r.Commit.StartsWith($Commit)) { " (on ``$($r.Commit)``; the branch has moved on since, so this needs a rerun)" }
                   else { " (on ``$($r.Commit)``)" })
        $lines += "- $(ConvertTo-SafeMarkdown $r.Line)$where"
    }
    $lines
}

function Set-NoteSection {
    <# Replaces what's under a note's "## <Heading>" up to the next "## " heading. A note with
       no such section gets one, before "## Sign-off" if it has that, else at the end. #>
    param([Parameter(Mandatory = $true)][string]$Path, [Parameter(Mandatory = $true)][string]$Heading,
          [Parameter(Mandatory = $true)][AllowEmptyCollection()][AllowEmptyString()][string[]]$Lines)
    $text = Read-NoteText $Path
    $nl = $(if ($text.Contains("`r`n")) { "`r`n" } else { "`n" })
    $all = [System.Collections.Generic.List[string]]($text -split '\r?\n')
    $start = -1
    for ($n = 0; $n -lt $all.Count; $n++) { if ($all[$n] -eq "## $Heading") { $start = $n; break } }
    $body = @('') + @($Lines) + @('')
    if ($start -ge 0) {
        $end = $all.Count
        for ($n = $start + 1; $n -lt $all.Count; $n++) { if ($all[$n].StartsWith('## ')) { $end = $n; break } }
        if ($end -eq $all.Count) { $body = @('') + @($Lines) }   # the last section: no blank line after it
        $all.RemoveRange($start + 1, $end - $start - 1)
        $all.InsertRange($start + 1, [string[]]$body)
    } else {
        $at = $all.IndexOf('## Sign-off')
        $block = @("## $Heading") + $body
        if ($at -ge 0) { $all.InsertRange($at, [string[]]$block) }
        else {
            while ($all.Count -and -not $all[$all.Count - 1]) { $all.RemoveAt($all.Count - 1) }
            $all.Add(''); $all.AddRange([string[]](@("## $Heading", '') + @($Lines)))
        }
    }
    Write-NoteText $Path (($all -join $nl).TrimEnd() + $nl)
}

function Write-ReviewPacket {
    <# Fills the item note's Walkthrough section from its latest run, and its Gates section
       from the results log (D3, 3.2). The stage writes the rest by hand: what it did and
       why, and how to try what a recording can't show. #>
    param([Parameter(Mandatory = $true)]$Item, [Parameter(Mandatory = $true)][string]$Vault,
          [Parameter(Mandatory = $true)][string]$ResultsFile, [string]$Commit)
    $run = Get-WalkthroughRun -MediaDir (Get-ItemMediaDir -Vault $Vault -Item $Item.Name)
    if (-not $run) { throw "$($Item.Name) has no finished walkthrough run (packet.ps1 -Run)." }
    Set-NoteSection -Path $Item.Path -Heading 'Walkthrough' -Lines (Get-WalkthroughLines -Run $run)
    Set-NoteSection -Path $Item.Path -Heading 'Gates' -Lines (Get-GateLines -ResultsFile $ResultsFile -Item $Item.Name -Commit $Commit)
    $run
}

function Get-TweakScreenshotLines {
    <# Before and after a tweak (3.3): the screenshots of -Steps in the run before the latest
       and in the latest, to go under the tweak's line in the note. #>
    param([Parameter(Mandatory = $true)][string]$MediaDir, [Parameter(Mandatory = $true)][string[]]$Steps, [int]$Width = 360)
    $after = Get-WalkthroughRun -MediaDir $MediaDir
    $before = Get-WalkthroughRun -MediaDir $MediaDir -Previous
    if (-not $after) { throw "No walkthrough run in $MediaDir." }
    $lines = @()
    foreach ($id in $Steps) {
        $a = @(@(Get-JsonValue $after.Data 'steps' @()) | Where-Object { $_.id -eq $id })
        if (-not $a.Count) { throw "Step $id isn't in run $($after.Number)." }
        $afterShots = @($a[0].shots | ForEach-Object { "![[$($after.Embed)/$_|$Width]]" })
        $beforeShots = @()
        if ($before) {
            $b = @(@(Get-JsonValue $before.Data 'steps' @()) | Where-Object { $_.id -eq $id })
            if ($b.Count) { $beforeShots = @($b[0].shots | ForEach-Object { "![[$($before.Embed)/$_|$Width]]" }) }
        }
        if ($beforeShots.Count) { $lines += "  - $id, before (run $($before.Number)) and after (run $($after.Number)):" ; $lines += "    $($beforeShots -join ' ') $($afterShots -join ' ')" }
        else { $lines += "  - $id, after (run $($after.Number)):"; $lines += "    $($afterShots -join ' ')" }
    }
    $lines
}

function Get-ComparisonLines {
    <# A note comparing a decision's options (D10, 3.2): their recordings, then each Part as a
       table, a row per step and a column per option, so you choose by looking. A step one
       option doesn't have shows a dash. -Options: objects with Name and Run. -Item is the work
       item the decision is for (the dispatcher carries the chosen option on in it), and
       -Decision the lines under The decision. #>
    param([Parameter(Mandatory = $true)][string]$Title, [Parameter(Mandatory = $true)][object[]]$Options, [int]$Width = 360, [datetime]$When = (Get-Date),
          [string]$Item, [AllowEmptyCollection()][string[]]$Decision = @())
    $lines = @('---', 'kind: comparison', "created: $($When.ToString('yyyy-MM-ddTHH:mm:ss'))")
    if ($Item) { $lines += "item: `"[[$Item]]`"" }
    $lines += 'options:'
    foreach ($o in $Options) { $lines += "  - `"[[$($o.Item)]]`"" }
    $lines += @('chosen:', '---', "# $Title", '', '## The decision')
    if ($Decision.Count) { $lines += $Decision } else { $lines += '*What has to be chosen, and what differs between the options: written by the stage that built them.*' }
    $lines += ''
    $lines += '## Which one?'
    $lines += '*Tick one. The other options'' branches are deleted, and the chosen one carries on.*'
    foreach ($o in $Options) { $lines += "- [ ] Option $($o.Name): [[$($o.Item)]]" }
    $lines += @('', '## Recordings')
    foreach ($o in $Options) {
        $lines += "### Option $($o.Name)"
        $rec = Get-JsonValue $o.Run.Data 'recording' ''
        $lines += $(if ($rec) { "![[$($o.Run.Embed)/$rec]]" } else { '*No recording.*' })
        $lines += ''
    }
    $lines += '## Step by step'
    $order = New-Object System.Collections.Generic.List[string]
    $byOption = @{}
    foreach ($o in $Options) {
        $byOption[$o.Name] = @{}
        foreach ($s in @(Get-JsonValue $o.Run.Data 'steps' @())) {
            $byOption[$o.Name][[string]$s.id] = $s
            if (-not $order.Contains([string]$s.id)) { $order.Add([string]$s.id) }
        }
    }
    $part = $null
    foreach ($id in $order) {
        $first = @($Options | ForEach-Object { $byOption[$_.Name][$id] } | Where-Object { $_ })[0]
        $label = [string](Get-JsonValue $first 'part' '')
        if ($label -ne $part) {
            $part = $label
            $lines += ''
            if ($label) { $lines += "### Part $label"; $lines += '' }
            $lines += '| Step | ' + (($Options | ForEach-Object { "Option $($_.Name)" }) -join ' | ') + ' |'
            $lines += '|---|' + (($Options | ForEach-Object { '---' }) -join '|') + '|'
        }
        $text = (ConvertTo-SafeMarkdown ([string]$first.text)) -replace '\|', '\|'
        $cells = foreach ($o in $Options) {
            $s = $byOption[$o.Name][$id]
            if (-not $s -or -not @($s.shots).Count) { '-' }
            else { (@($s.shots) | ForEach-Object { "![[$($o.Run.Embed)/$_\|$Width]]" }) -join ' ' }
        }
        $lines += "| **$id** $text | " + ($cells -join ' | ') + ' |'
    }
    $lines
}

function Get-ComparisonNote {
    <# The comparison notes in For you\ (kind: comparison), or in -Folder: their name, when they
       were made, the work item they decide (Item), their options (letters, and OptionItems:
       letter -> the option's work item), and the option ticked under Which one? (empty while
       none is). #>
    param([Parameter(Mandatory = $true)][string]$Vault, [string]$Folder = 'For you')
    $dir = Join-Path $Vault $Folder
    if (-not (Test-Path $dir)) { return @() }
    foreach ($f in Get-ChildItem $dir -Filter *.md -File -Recurse) {
        $n = Get-Note $f.FullName
        if ((Get-PropertyValue $n.Properties 'kind' '') -ne 'comparison') { continue }
        $ticked = [regex]::Match($n.Body, '(?m)^- \[[xX]\] Option ([A-Z])\b')
        $optionItems = [ordered]@{}
        foreach ($m in [regex]::Matches($n.Body, '(?m)^- \[[ xX]\] Option ([A-Z]):\s*\[\[([^\]|]+)')) { $optionItems[$m.Groups[1].Value] = $m.Groups[2].Value.Trim() }
        [pscustomobject]@{
            Name        = $n.Name
            Path        = $n.Path
            Created     = [string](Get-PropertyValue $n.Properties 'created' '')
            Item        = Get-LinkTarget ([string](Get-PropertyValue $n.Properties 'item' ''))
            Options     = @($optionItems.Keys)
            OptionItems = $optionItems
            Chosen      = $(if ($ticked.Success) { $ticked.Groups[1].Value } else { '' })
        }
    }
}

function New-ComparisonNote {
    <# Writes the comparison note into For you\ in the work vault, from each option's latest
       run. -Options: hashtables with Name (A, B, C) and Item (the option's work item). -Item
       and -Decision as Get-ComparisonLines. #>
    param([Parameter(Mandatory = $true)][string]$Vault, [Parameter(Mandatory = $true)][string]$Title,
          [Parameter(Mandatory = $true)][object[]]$Options, [string]$Item, [AllowEmptyCollection()][string[]]$Decision = @())
    if ($Options.Count -lt 2 -or $Options.Count -gt 3) { throw 'A decision has two or three options (D10).' }
    $resolved = foreach ($o in $Options) {
        $run = Get-WalkthroughRun -MediaDir (Get-ItemMediaDir -Vault $Vault -Item $o.Item)
        if (-not $run) { throw "Option $($o.Name) ($($o.Item)) has no walkthrough run yet." }
        [pscustomobject]@{ Name = $o.Name; Item = $o.Item; Run = $run }
    }
    $safe = ($Title -replace '[\\/:*?"<>|]', '-').Trim()
    $path = Join-Path (Join-Path $Vault 'For you') "$safe.md"
    if (Test-Path $path) { throw "There's already a note called $safe in For you." }
    Write-NoteText $path ((Get-ComparisonLines -Title $Title -Options @($resolved) -Item $Item -Decision $Decision) -join "`n")
    $path
}

function Test-DecidedOption($Item) {
    # An option of a decision you've made (D10): its own work is over, chosen or not.
    [string](Get-PropertyValue $Item.Properties 'status' '') -in 'chosen', 'not-chosen'
}

# ---------------------------------------------------------------- clean-up (4.3)

function Remove-MediaEmbed {
    <# The note's text with its embeds of media\<Item>\ taken out, and one line where the first
       was: "Screenshots and recording removed on <date>." A line left empty by it goes; the rest
       of the text is unchanged. The text itself when it has no such embeds. #>
    param([Parameter(Mandatory = $true)][AllowEmptyString()][string]$Text, [Parameter(Mandatory = $true)][string]$Item,
          [Parameter(Mandatory = $true)][datetime]$When)
    $pattern = '!\[\[media/' + [regex]::Escape($Item) + '/[^\]]*\]\]'
    if (-not [regex]::IsMatch($Text, $pattern)) { return $Text }
    $nl = $(if ($Text.Contains("`r`n")) { "`r`n" } else { "`n" })
    $marker = "*Screenshots and recording removed on $($When.ToString('M/d/yyyy')).*"
    $out = New-Object System.Collections.Generic.List[string]
    $placed = $false
    foreach ($line in ($Text -split '\r?\n')) {
        if (-not [regex]::IsMatch($line, $pattern)) { $out.Add($line); continue }
        $left = [regex]::Replace($line, $pattern, '').TrimEnd()
        if ($left.Trim()) { $out.Add($left) }
        if (-not $placed) { $out.Add($marker); $placed = $true }
    }
    $out -join $nl
}

function Get-MediaCleanupItem {
    <# Work items whose media goes (D3): in Completed\, signed off, merged at least -Days days
       ago (completed_on), and not cleaned yet. A note waiting for you never is, however old.
       A decided option (D10) counts from the day you chose. #>
    param([Parameter(Mandatory = $true)][string]$Vault, [Parameter(Mandatory = $true)][datetime]$Now, [int]$Days = 30)
    foreach ($i in @(Get-WorkItem -Vault $Vault)) {
        if ($i.State -ne 'Completed' -or -not ($i.SignedOff -or (Test-DecidedOption $i))) { continue }
        if ([string](Get-PropertyValue $i.Properties 'media_removed_on' '')) { continue }
        $on = [string](Get-PropertyValue $i.Properties 'completed_on' '')
        if (-not $on) { continue }
        if (($Now.Date - ([datetime]$on).Date).TotalDays -ge $Days) { $i }
    }
}

function Invoke-MediaCleanup {
    <# Deletes each such item's screenshots and recordings (its media\<item>\run-* folders; the
       walkthrough script stays), replaces the note's embeds with the "removed on" line, and
       records media_removed_on. -DryRun only says what it would do. Returns a line per item. #>
    param([Parameter(Mandatory = $true)][string]$Vault, [Parameter(Mandatory = $true)][datetime]$Now, [int]$Days = 30, [switch]$DryRun)
    foreach ($i in @(Get-MediaCleanupItem -Vault $Vault -Now $Now -Days $Days)) {
        $dir = Get-ItemMediaDir -Vault $Vault -Item $i.Name
        $runs = @($(if (Test-Path $dir) { Get-ChildItem $dir -Directory }))
        if ($DryRun) { "would remove $($runs.Count) runs of $($i.Name) (merged $(Get-PropertyValue $i.Properties 'completed_on' ''))"; continue }
        foreach ($r in $runs) { Remove-Item -LiteralPath $r.FullName -Recurse -Force }
        $text = Read-NoteText $i.Path
        $new = Remove-MediaEmbed -Text $text -Item $i.Name -When $Now
        if ($new -ne $text) { Write-NoteText $i.Path $new }
        # A decided option's recording and screenshots are also in its comparison note.
        if (Test-DecidedOption $i) {
            foreach ($c in @(Get-ComparisonNote -Vault $Vault -Folder 'Completed')) {
                $ct = Read-NoteText $c.Path
                $cn = Remove-MediaEmbed -Text $ct -Item $i.Name -When $Now
                if ($cn -ne $ct) { Write-NoteText $c.Path $cn }
            }
        }
        Set-NoteProperty -Path $i.Path -Values ([ordered]@{ media_removed_on = $Now.ToString('yyyy-MM-dd') })
        "removed $($runs.Count) runs of $($i.Name)"
    }
}

Export-ModuleMember -Function Remove-MediaEmbed, Get-MediaCleanupItem, Invoke-MediaCleanup, Get-ItemMediaDir, New-WalkthroughRun, Get-WalkthroughRun, Get-WalkthroughLines, Get-GateResultRow,
    Get-GateLines, Set-NoteSection, Write-ReviewPacket, Get-TweakScreenshotLines, Get-ComparisonLines, Get-ComparisonNote, New-ComparisonNote
