# Obsidian notes: their properties (YAML frontmatter) and body.
#
# The work vault's notes (projects, repos, work items) are read and written by scripts, and
# edited by hand and by Metadata Menu in Obsidian. So this reads the YAML that Obsidian and
# Metadata Menu write, and writes back only the properties it changes: every other line of
# the frontmatter, and the whole body, stay byte for byte as they were.
#
# The YAML read here is Obsidian's property subset:
#   key: value                 a text value ("quoted" or 'quoted' or bare); empty is $null
#   key: [a, b]                an inline list
#   key:                       a block list, one "  - item" per line
#     - item
# Values come back as strings (or arrays of strings); callers convert numbers themselves.
Set-StrictMode -Version 2.0

$script:Utf8NoBom = New-Object System.Text.UTF8Encoding($false)

function ConvertFrom-YamlScalar([string]$Text) {
    $t = $Text.Trim()
    if ($t -eq '' -or $t -eq '~' -or $t -eq 'null') { return $null }
    if ($t.Length -ge 2 -and $t.StartsWith('"') -and $t.EndsWith('"')) {
        $inner = $t.Substring(1, $t.Length - 2)
        return ($inner -replace '\\"', '"' -replace '\\\\', '\')
    }
    if ($t.Length -ge 2 -and $t.StartsWith("'") -and $t.EndsWith("'")) {
        return $t.Substring(1, $t.Length - 2) -replace "''", "'"
    }
    # A trailing comment on a bare value: "value # note".
    $hash = $t.IndexOf(' #')
    if ($hash -ge 0) { $t = $t.Substring(0, $hash).TrimEnd() }
    $t
}

function Split-InlineList([string]$Inner) {
    # Splits "a, "b, c", [[x]]" on top-level commas (not inside quotes or [[links]]).
    $items = @()
    $current = ''
    $quote = $null
    $depth = 0
    foreach ($ch in $Inner.ToCharArray()) {
        if ($quote) {
            if ($ch -eq $quote) { $quote = $null }
            $current += $ch
            continue
        }
        if ($ch -eq '"' -or $ch -eq "'") { $quote = $ch; $current += $ch; continue }
        if ($ch -eq '[') { $depth++ }
        if ($ch -eq ']') { $depth-- }
        if ($ch -eq ',' -and $depth -eq 0) { $items += $current; $current = ''; continue }
        $current += $ch
    }
    if ($current.Trim() -ne '') { $items += $current }
    , @($items | ForEach-Object { ConvertFrom-YamlScalar $_ })
}

function Split-Note {
    <# The frontmatter's lines (without the --- fences) and the body. A note without
       frontmatter has no lines and the whole text as its body. #>
    param([string]$Text)
    $nl = $(if ($Text -match "`r`n") { "`r`n" } else { "`n" })
    $lines = $Text -split "`r?`n", -1
    if ($lines.Count -lt 2 -or $lines[0].TrimEnd() -ne '---') {
        return [pscustomobject]@{ HasFrontmatter = $false; Lines = @(); Body = $Text; NewLine = $nl }
    }
    for ($i = 1; $i -lt $lines.Count; $i++) {
        if ($lines[$i].TrimEnd() -eq '---') {
            $fm = $(if ($i -gt 1) { @($lines[1..($i - 1)]) } else { @() })
            $bodyLines = $(if ($i + 1 -lt $lines.Count) { @($lines[($i + 1)..($lines.Count - 1)]) } else { @() })
            return [pscustomobject]@{ HasFrontmatter = $true; Lines = $fm; Body = ($bodyLines -join $nl); NewLine = $nl }
        }
    }
    [pscustomobject]@{ HasFrontmatter = $false; Lines = @(); Body = $Text; NewLine = $nl }
}

function ConvertFrom-Frontmatter {
    <# The properties of a note's text, in order, as an ordered dictionary. #>
    param([Parameter(Mandatory = $true)][AllowEmptyString()][string]$Text)
    $parts = Split-Note $Text
    $props = [ordered]@{}
    $key = $null
    foreach ($line in $parts.Lines) {
        if ($line -match '^\s*#' -or $line.Trim() -eq '') { continue }
        if ($line -match '^\s*-(\s+(.*))?$' -and $key) {
            $props[$key] = @($props[$key]) + @(ConvertFrom-YamlScalar $Matches[2])
            continue
        }
        if ($line -match '^([^\s:#][^:]*?):(\s+(.*))?$') {
            $key = $Matches[1].Trim()
            $raw = $(if ($Matches[3]) { $Matches[3].Trim() } else { '' })
            if ($raw -eq '') {
                $props[$key] = @()   # becomes a list if "- item" lines follow, else empty
            } elseif ($raw.StartsWith('[') -and $raw.EndsWith(']') -and -not $raw.StartsWith('[[')) {
                $props[$key] = Split-InlineList $raw.Substring(1, $raw.Length - 2)
            } else {
                $props[$key] = ConvertFrom-YamlScalar $raw
            }
        }
    }
    # A key with neither a value nor list items is empty, not an empty list.
    foreach ($k in @($props.Keys)) {
        if ($props[$k] -is [array] -and $props[$k].Count -eq 0) { $props[$k] = $null }
    }
    $props
}

function ConvertTo-YamlScalar($Value) {
    if ($null -eq $Value) { return '' }
    $s = [string]$Value
    if ($s -eq '') { return '""' }
    $needsQuotes = ($s -match '^[\s\[\]{}"''*&!|>%@`#,?:-]') -or ($s -match ':\s|\s#|:$') -or ($s -ne $s.Trim()) -or
        ($s -match '^(true|false|yes|no|null|~)$')
    if ($needsQuotes) { return '"' + ($s -replace '\\', '\\' -replace '"', '\"') + '"' }
    $s
}

function ConvertTo-YamlLines([string]$Key, $Value) {
    if ($Value -is [array] -or $Value -is [System.Collections.IList]) {
        $items = @($Value)
        if ($items.Count -eq 0) { return , @("${Key}: []") }
        $out = @("${Key}:")
        foreach ($v in $items) { $out += "  - $(ConvertTo-YamlScalar $v)" }
        return , $out
    }
    $scalar = ConvertTo-YamlScalar $Value
    , @($(if ($scalar -eq '') { "${Key}:" } else { "${Key}: $scalar" }))
}

function Set-FrontmatterValue {
    <# The note's text with -Values set: an existing key's lines are replaced where they are,
       a new key is added at the end of the frontmatter, a $null value empties the key
       (it stays, as Metadata Menu leaves it). Everything else is unchanged. #>
    param(
        [Parameter(Mandatory = $true)][AllowEmptyString()][string]$Text,
        [Parameter(Mandatory = $true)][System.Collections.IDictionary]$Values
    )
    $parts = Split-Note $Text
    $lines = New-Object System.Collections.ArrayList
    foreach ($l in $parts.Lines) { [void]$lines.Add($l) }
    foreach ($key in $Values.Keys) {
        $new = ConvertTo-YamlLines $key $Values[$key]
        $start = -1
        for ($i = 0; $i -lt $lines.Count; $i++) {
            if ($lines[$i] -match ('^' + [regex]::Escape($key) + ':(\s|$)')) { $start = $i; break }
        }
        if ($start -lt 0) {
            foreach ($n in $new) { [void]$lines.Add($n) }
            continue
        }
        $end = $start + 1
        # The key's own list items or continuation lines: indented, or "- item" at the margin.
        while ($end -lt $lines.Count -and ($lines[$end] -match '^\s+\S' -or $lines[$end] -match '^-(\s|$)')) { $end++ }
        $lines.RemoveRange($start, $end - $start)
        $lines.InsertRange($start, [string[]]$new)
    }
    $nl = $parts.NewLine
    $fm = '---' + $nl + $(if ($lines.Count) { ($lines -join $nl) + $nl } else { '' }) + '---'
    if ($parts.HasFrontmatter) { return $fm + $nl + $parts.Body }
    $fm + $nl + $Text
}

function Read-NoteText([string]$Path) {
    [IO.File]::ReadAllText($Path, $script:Utf8NoBom).TrimStart([char]0xFEFF)
}

function Write-NoteText([string]$Path, [string]$Text) {
    # UTF-8 without a byte-order mark, as Obsidian writes; written beside and then moved,
    # so Obsidian Git or a reader never sees half a note.
    $dir = Split-Path -Parent $Path
    if ($dir -and -not (Test-Path $dir)) { New-Item -ItemType Directory -Force $dir | Out-Null }
    $temp = "$Path.partial"
    [IO.File]::WriteAllText($temp, $Text, $script:Utf8NoBom)
    Move-Item -LiteralPath $temp -Destination $Path -Force
}

function Get-Note {
    <# A note: its path, name (file name without .md), properties and body. #>
    param([Parameter(Mandatory = $true)][string]$Path)
    $text = Read-NoteText $Path
    [pscustomobject]@{
        Path       = (Resolve-Path -LiteralPath $Path).Path
        Name       = [IO.Path]::GetFileNameWithoutExtension($Path)
        Properties = ConvertFrom-Frontmatter $text
        Body       = (Split-Note $text).Body
    }
}

function Set-NoteProperty {
    <# Sets properties in a note file, leaving every other line as it was. #>
    param([Parameter(Mandatory = $true)][string]$Path, [Parameter(Mandatory = $true)][System.Collections.IDictionary]$Values)
    Write-NoteText $Path (Set-FrontmatterValue -Text (Read-NoteText $Path) -Values $Values)
}

function Get-LinkTarget {
    <# "[[Knotty Yoga]]", "[[Projects/Knotty Yoga|KY]]" or "Knotty Yoga" -> "Knotty Yoga". #>
    param([AllowNull()][AllowEmptyString()][string]$Value)
    if (-not $Value) { return $null }
    $v = $Value.Trim()
    if ($v -match '^\[\[([^\]|#]+)(#[^\]|]*)?(\|[^\]]*)?\]\]$') { $v = $Matches[1] }
    $v = $v -replace '\.md$', ''
    ($v -split '/')[-1].Trim()
}

function Get-PropertyValue {
    <# A property's value, or -Default when the note doesn't have it or it's empty. #>
    param([System.Collections.IDictionary]$Properties, [string]$Name, $Default = $null)
    if ($Properties.Contains($Name) -and $null -ne $Properties[$Name] -and [string]$Properties[$Name] -ne '') { return $Properties[$Name] }
    $Default
}

Export-ModuleMember -Function ConvertFrom-Frontmatter, Set-FrontmatterValue, Split-Note, Get-Note, Set-NoteProperty,
    Read-NoteText, Write-NoteText, Get-LinkTarget, Get-PropertyValue, ConvertTo-YamlScalar
