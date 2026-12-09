# D10's third kind of decision: a choice only Mason can make, that he'd want to see. The build
# stage asks for options (options.ps1); each becomes a work item built on the item's branch, as
# far as the difference shows, and walked through; the dispatcher then writes the comparison
# note, and when Mason ticks one, the item carries on with it (Dispatcher.psm1).
Set-StrictMode -Version 2.0
Import-Module (Join-Path $PSScriptRoot 'Notes.psm1')
Import-Module (Join-Path $PSScriptRoot 'WorkVault.psm1')
Import-Module (Join-Path $PSScriptRoot 'Stacks.psm1')

$script:Letters = @('A', 'B', 'C')

function ConvertFrom-OptionArgument {
    <# 'A=On the class card' -> Letter A, Text. Letters in order from A; two or three of them. #>
    param([Parameter(Mandatory = $true)][string[]]$Option)
    if ($Option.Count -lt 2 -or $Option.Count -gt 3) { throw 'A decision has two or three options (D10).' }
    $out = @()
    for ($n = 0; $n -lt $Option.Count; $n++) {
        if ($Option[$n] -notmatch '^\s*([A-Ca-c])\s*=\s*(\S.*)$') { throw "An option is 'A=what it is', not '$($Option[$n])'." }
        $letter = $Matches[1].ToUpper()
        if ($letter -ne $script:Letters[$n]) { throw "Options are lettered A, B, C in order; '$($Option[$n])' should be $($script:Letters[$n])." }
        $out += [pscustomobject]@{ Letter = $letter; Text = $Matches[2].Trim() }
    }
    $out
}

function Get-OptionItemName([string]$Item, [string]$Letter) { "$Item option $Letter" }

function New-DecisionOption {
    <# Makes -Item's options: a work item each in Queued\ ("<item> option A"), built on the item's
       branch (depends_on it), with the item's project, repo, plan phase and priority; and puts the
       item in waiting-options, with the question, the options and the default in its note.
       Returns the option items' names. #>
    param([Parameter(Mandatory = $true)][string]$Item, [Parameter(Mandatory = $true)][string]$Question,
          [Parameter(Mandatory = $true)][string[]]$Option, [string]$Default, [string]$Vault = (Get-WorkVaultPath),
          [datetime]$Now = (Get-Date))
    $options = @(ConvertFrom-OptionArgument -Option $Option)
    $it = @(Get-WorkItem -Vault $Vault -Name $Item)[0]
    if (-not $it.Branch) { throw "$Item has no branch yet: options are built on what its build has committed." }
    if ($it.Status -eq 'waiting-options') { throw "$Item is already waiting on options." }
    if ($Default -and $Default.Trim().Substring(0, 1).ToUpper() -notin @($options | ForEach-Object Letter)) { throw "The default '$Default' isn't one of the options." }
    $names = @()
    foreach ($o in $options) {
        $name = Get-OptionItemName $Item $o.Letter
        $path = Join-Path (Join-Path $Vault 'Queued') "$name.md"
        if (Test-Path $path) { throw "There's already a work item called $name." }
        $props = [ordered]@{
            fileClass = 'Work item'; project = "[[$($it.Project)]]"; repo = "[[$($it.Repo)]]"; doc = $it.Doc; phase = $it.Phase
            depends_on = @("[[$Item]]"); option_of = "[[$Item]]"; option = $o.Letter; option_text = $o.Text
            priority = [string](Get-PropertyValue $it.Properties 'priority' ''); status = 'queued'; signed_off = $false
            queued = $Now.ToString('yyyy-MM-ddTHH:mm:ss')
        }
        $body = @(
            "# $name", '',
            "**Option $($o.Letter) of** [[$Item]]'s decision (D10): $(ConvertTo-SafeMarkdown $Question)", '',
            "**This option:** $(ConvertTo-SafeMarkdown $o.Text)", '',
            '*Built on the item''s branch, only as far as the difference shows (enough for the walkthrough and its screenshots), with no code review and no full gates: those come if Mason picks it.*', '',
            '## What I did and why', '', '## Walkthrough', '', '## Hand-over', ''
        )
        Write-NoteText $path ((New-FrontmatterText $props) + "`n" + ($body -join "`n"))
        $list = Join-Path $Vault 'Work items.md'
        $text = $(if (Test-Path $list) { Read-NoteText $list } else { "# Work items`n" })
        Write-NoteText $list (Update-MasterListLine -Text $text -Name $name -Folder 'Queued' -State 'Queued' -Project $it.Project)
        $names += $name
    }
    $default = $(if ($Default) { $Default.Trim() } else { '' })
    Set-NoteProperty -Path $it.Path -Values ([ordered]@{ status = 'waiting-options'; options_question = $Question; options_default = $default })
    $lines = @("**Decision (D10):** $(ConvertTo-SafeMarkdown $Question)", '')
    foreach ($o in $options) { $lines += "- **Option $($o.Letter):** $(ConvertTo-SafeMarkdown $o.Text) ([[$(Get-OptionItemName $Item $o.Letter)]])" }
    if ($default) { $lines += @('', "**My default:** $(ConvertTo-SafeMarkdown $default)") }
    $lines += @('', '*Each option is built and walked through; a comparison note in For you then asks you to pick one.*')
    Set-NoteSectionText -Path $it.Path -Heading 'Options' -Lines $lines
    $names
}

function New-FrontmatterText([System.Collections.IDictionary]$Values) {
    $lines = @('---')
    foreach ($k in $Values.Keys) {
        $v = $Values[$k]
        if ($v -is [array]) { $lines += "${k}:"; foreach ($x in $v) { $lines += "  - $(ConvertTo-YamlScalar $x)" } }
        elseif ($v -is [bool]) { $lines += "${k}: $(([string]$v).ToLower())" }
        else { $lines += "${k}: $(ConvertTo-YamlScalar ([string]$v))" }
    }
    $lines += '---'
    $lines -join "`n"
}

function Set-NoteSectionText {
    <# Puts -Lines under "## <Heading>", replacing what was there; a new section goes before
       the note's first "## " section (so it's near the top), else at the end. #>
    param([string]$Path, [string]$Heading, [string[]]$Lines)
    $text = Read-NoteText $Path
    $nl = $(if ($text.Contains("`r`n")) { "`r`n" } else { "`n" })
    $block = "## $Heading$nl" + ($Lines -join $nl) + $nl + $nl
    $m = [regex]::Match($text, "(?ms)^## $([regex]::Escape($Heading))\s*$.*?(?=^## |\z)")
    if ($m.Success) { $new = $text.Substring(0, $m.Index) + $block + $text.Substring($m.Index + $m.Length) }
    else {
        $at = [regex]::Match($text, '(?m)^## \S')
        $new = $(if ($at.Success) { $text.Substring(0, $at.Index) + $block + $text.Substring($at.Index) } else { $text.TrimEnd() + $nl + $nl + $block })
    }
    Write-NoteText $Path $new
}

Export-ModuleMember -Function ConvertFrom-OptionArgument, Get-OptionItemName, New-DecisionOption
