# The subagents a stage can call on (plan D12): their definitions in agents\, read and
# installed into ~/.claude/agents/ so every repo's sessions see them.
Set-StrictMode -Version 2.0

$script:Marker = 'Installed from `workstation_tools\agents\`'
$script:Utf8NoBom = New-Object System.Text.UTF8Encoding($false)

function Get-AgentDefinition {
    <# Each agents\*.md: Name, Description, Tools, Model, Effort (from its frontmatter), Path. #>
    param([Parameter(Mandatory = $true)][string]$Source)
    foreach ($f in @(Get-ChildItem $Source -Filter *.md -File | Sort-Object Name)) {
        $text = [IO.File]::ReadAllText($f.FullName)
        $m = [regex]::Match($text, '(?s)\A---\r?\n(.*?)\r?\n---\r?\n')
        if (-not $m.Success) { throw "$($f.Name) has no frontmatter." }
        $values = @{}
        foreach ($line in ($m.Groups[1].Value -split "`r?`n")) {
            if ($line -match '^([a-z_]+):\s*(.*)$') { $values[$Matches[1]] = $Matches[2].Trim() }
        }
        [pscustomobject]@{
            Name        = [string]$values['name']
            Description = [string]$values['description']
            Tools       = @(([string]$values['tools']) -split ',\s*' | Where-Object { $_ })
            Model       = [string]$values['model']
            Effort      = [string]$values['effort']
            File        = $f.Name
            Path        = $f.FullName
            Text        = $text
        }
    }
}

function Install-AgentDefinition {
    <# Copies each definition that's new or changed into -Target; leaves alone (and reports) a
       file of the same name that didn't come from here. Returns a line per definition. #>
    param([Parameter(Mandatory = $true)][string]$Source, [Parameter(Mandatory = $true)][string]$Target)
    New-Item -ItemType Directory -Force $Target | Out-Null
    foreach ($a in @(Get-AgentDefinition -Source $Source)) {
        $dest = Join-Path $Target $a.File
        if (Test-Path $dest) {
            $old = [IO.File]::ReadAllText($dest)
            if ($old -eq $a.Text) { "$($a.Name): up to date"; continue }
            if (-not $old.Contains($script:Marker)) { "$($a.Name): left alone: $dest isn't from workstation_tools"; continue }
            [IO.File]::WriteAllText($dest, $a.Text, $script:Utf8NoBom)
            "$($a.Name): updated ($($a.Model), $($a.Effort))"
            continue
        }
        [IO.File]::WriteAllText($dest, $a.Text, $script:Utf8NoBom)
        "$($a.Name): installed ($($a.Model), $($a.Effort))"
    }
}

Export-ModuleMember -Function Get-AgentDefinition, Install-AgentDefinition
