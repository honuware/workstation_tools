# Touches lines (plan D7, Phase 5) and the work items made from them (OQ-14). Each planned
# phase has one line under its heading:
#   **Touches:** repos: knottyyoga, server_components · hot files: web_app.cpp (adds), main.cpp · migration: app · depends on: 12.4b
# new_item.ps1 reads it and makes the work item(s): one per repo, a library's first.
Set-StrictMode -Version 2.0
Import-Module (Join-Path $PSScriptRoot 'Notes.psm1')
Import-Module (Join-Path $PSScriptRoot 'WorkVault.psm1')
Import-Module (Join-Path $PSScriptRoot 'Stacks.psm1')

$script:Dot = [string][char]0x00B7

function ConvertFrom-TouchesLine {
    <# A Touches line as Repos, HotFiles, AppendOnly (the hot files it only adds to), Migration
       (none, app, honuware; a list) and DependsOn (phase ids). #>
    param([Parameter(Mandatory = $true)][string]$Line)
    $body = $Line -replace '^\s*\*\*Touches:\*\*\s*', ''
    $out = [ordered]@{ Repos = @(); HotFiles = @(); AppendOnly = @(); Migration = @(); DependsOn = @() }
    foreach ($segment in ($body -split [regex]::Escape($script:Dot))) {
        $s = $segment.Trim()
        if ($s -notmatch '^(repos|hot files|migration|depends on)\s*:\s*(.*)$') { continue }
        $key = $Matches[1]; $value = $Matches[2].Trim().TrimEnd('.')
        $list = @($value -split ',' | ForEach-Object { $_.Trim().Trim('`') } | Where-Object { $_ -and $_ -notin 'none', 'nothing' })
        switch ($key) {
            'repos' { $out.Repos = $list }
            'hot files' {
                foreach ($f in $list) {
                    $adds = $f -match '\(adds\)\s*$'
                    $name = ($f -replace '\s*\(adds\)\s*$', '').Trim('`', ' ')
                    $out.HotFiles += $name
                    if ($adds) { $out.AppendOnly += $name }
                }
            }
            'migration' { $out.Migration = $list }
            'depends on' { $out.DependsOn = $list }
        }
    }
    if (-not $out.Repos.Count) { throw "A Touches line names its repos ('repos: knottyyoga'): $Line" }
    [pscustomobject]$out
}

function Get-PhaseTouches {
    <# The Touches line directly under -Phase's heading in a plan doc (before any sub-heading),
       parsed, with the line itself. #>
    param([Parameter(Mandatory = $true)][string]$Doc, [Parameter(Mandatory = $true)][string]$Phase)
    $lines = @((Read-NoteText $Doc) -split '\r?\n')
    $section = Get-PhaseSection -Lines $lines -Phase $Phase
    for ($n = $section.Start + 1; $n -lt $section.End; $n++) {
        if ($lines[$n] -match '^#{1,6}\s') { break }
        if ($lines[$n] -match '^\s*\*\*Touches:\*\*') {
            $t = ConvertFrom-TouchesLine -Line $lines[$n]
            $t | Add-Member -NotePropertyName Line -NotePropertyValue $lines[$n].Trim()
            $t | Add-Member -NotePropertyName Heading -NotePropertyValue ($lines[$section.Start] -replace '^#+\s*', '')
            return $t
        }
    }
    throw "Phase '$Phase' has no Touches line under its heading (D7): write one first."
}

function Get-DocVault([string]$Doc) {
    # The Obsidian vault a plan doc is in: the nearest folder above it with .obsidian.
    $dir = Split-Path -Parent $Doc
    while ($dir) {
        if (Test-Path (Join-Path $dir '.obsidian')) { return $dir }
        $parent = Split-Path -Parent $dir
        if ($parent -eq $dir) { break }
        $dir = $parent
    }
    $null
}

function Get-TouchesItemPlan {
    <# The work items a Touches line makes (pure: from the parsed line and the repo and project
       notes): one per repo, a library's first (a repo whose project another listed repo's project
       uses), each app item depending on the libraries'. Name, Repo, Project, NeedsMigration, DependsOn. #>
    param([Parameter(Mandatory = $true)]$Touches, [Parameter(Mandatory = $true)][string]$Name,
          [Parameter(Mandatory = $true)][AllowEmptyCollection()]$Repos, [Parameter(Mandatory = $true)][AllowEmptyCollection()]$Projects)
    $chosen = foreach ($r in $Touches.Repos) {
        $hit = @($Repos | Where-Object { $_.Name -eq $r })
        if (-not $hit.Count) { throw "No repo note called '$r' (Repos\ in the work vault)." }
        $hit[0]
    }
    $chosen = @($chosen)
    $usedBy = @{}
    foreach ($r in $chosen) {
        $p = @($Projects | Where-Object { $_.Name -eq $r.Project })
        if ($p.Count) { foreach ($u in $p[0].Uses) { $usedBy[$u] = $true } }
    }
    $libraries = @($chosen | Where-Object { $usedBy.ContainsKey($_.Project) })
    $apps = @($chosen | Where-Object { -not $usedBy.ContainsKey($_.Project) })
    $single = ($chosen.Count -eq 1)
    $libNames = @()
    $out = @()
    foreach ($r in ($libraries + $apps)) {
        $isLibrary = $libraries -contains $r
        $itemName = $(if ($single -or (-not $isLibrary -and $apps.Count -eq 1)) { $Name } else { "$Name $($r.ShortName)" })
        $migration = $(if ($r.Name -eq 'server_components') { $Touches.Migration -contains 'honuware' } else { $Touches.Migration -contains 'app' })
        $out += [pscustomobject]@{
            Name = $itemName; Repo = $r.Name; Project = $r.Project; NeedsMigration = [bool]$migration
            DependsOn = $(if ($isLibrary) { @() } else { @($libNames) })
        }
        if ($isLibrary) { $libNames += $itemName }
    }
    $out
}

function New-TouchesWorkItem {
    <# new_item.ps1: makes the work item(s) for -Phase of the plan doc -Doc from its Touches line,
       in Queued\, from the vault's template, and lists them in Work items.md. A dependency on a
       phase that's a work item (same doc) becomes depends_on; one that isn't is reported, and
       written in the note, for you to check. Returns a line per item made (-DryRun: would make). #>
    param([Parameter(Mandatory = $true)][string]$Doc, [Parameter(Mandatory = $true)][string]$Phase,
          [Parameter(Mandatory = $true)][string]$Name, [string]$Priority, [string]$Vault = (Get-WorkVaultPath),
          [datetime]$Now = (Get-Date), [switch]$DryRun)
    if (-not (Test-Path -LiteralPath $Doc)) { throw "No plan doc at $Doc." }
    $touches = Get-PhaseTouches -Doc $Doc -Phase $Phase
    $existing = @(Get-WorkItem -Vault $Vault)
    $plan = @(Get-TouchesItemPlan -Touches $touches -Name $Name -Repos @(Get-RepoConfig -Vault $Vault) -Projects @(Get-ProjectConfig -Vault $Vault))
    foreach ($p in $plan) { if (@($existing | Where-Object { $_.Name -eq $p.Name }).Count) { throw "There's already a work item called $($p.Name)." } }
    # Phase ids -> work items for the same plan doc.
    $mapped = @(); $unmapped = @()
    foreach ($d in $touches.DependsOn) {
        $hit = @($existing | Where-Object { $_.Doc -eq $Doc -and $_.Phase -eq $d })
        if ($hit.Count) { $mapped += $hit | ForEach-Object Name } else { $unmapped += $d }
    }
    $template = Join-Path $Vault 'Templates\Work item.md'
    $docVault = Get-DocVault $Doc
    $planLine = $(if ($docVault) { "**Plan:** [$($touches.Heading)]($(Get-ObsidianLink -Vault $docVault -Path $Doc)), in ``$(Split-Path -Leaf $Doc)``." }
                  else { "**Plan:** $($touches.Heading), in ``$Doc``." })
    foreach ($p in $plan) {
        $deps = @($mapped) + @($p.DependsOn)
        $line = "$($p.Name) ($($p.Repo)$(if ($p.NeedsMigration) { ', reserves a migration' }); hot files: $(if ($touches.HotFiles.Count) { $touches.HotFiles -join ', ' } else { 'none' }); depends on: $(if ($deps.Count) { $deps -join ', ' } else { 'nothing' }))"
        if ($DryRun) { "would make $line"; continue }
        $text = $(if (Test-Path $template) { Read-NoteText $template } else { "---`nfileClass: Work item`n---`n# {{title}}`n`n**Plan:**`n`n**Touches:**`n" })
        $text = $text.Replace('{{title}}', $p.Name)
        $text = [regex]::Replace($text, '(?m)^\*\*Plan:\*\*.*$', { param($m) $planLine })
        $touchesText = $touches.Line + $(if ($unmapped.Count) { "`n`n*Also waits on $($unmapped -join ', '), which aren't work items: check they're done, or make them items and add them to depends_on.*" } else { '' })
        $text = [regex]::Replace($text, '(?m)^\*\*Touches:\*\*.*$', { param($m) $touchesText })
        $values = [ordered]@{
            fileClass = 'Work item'; project = "[[$($p.Project)]]"; repo = "[[$($p.Repo)]]"; doc = $Doc; phase = $Phase
            depends_on = @($deps | ForEach-Object { "[[$_]]" }); priority = $(if ($Priority) { $Priority } else { $null }); status = 'queued'
            needs_migration = $p.NeedsMigration; hot_files = @($touches.HotFiles); append_only = @($touches.AppendOnly)
            queued = $Now.ToString('yyyy-MM-ddTHH:mm:ss')
        }
        $text = Set-FrontmatterValue -Text $text -Values $values
        $path = Join-Path (Join-Path $Vault 'Queued') "$($p.Name).md"
        New-Item -ItemType Directory -Force (Split-Path $path) | Out-Null
        Write-NoteText $path $text
        $list = Join-Path $Vault 'Work items.md'
        $listText = $(if (Test-Path $list) { Read-NoteText $list } else { "# Work items`n" })
        Write-NoteText $list (Update-MasterListLine -Text $listText -Name $p.Name -Folder 'Queued' -State 'Queued' -Project $p.Project)
        "made $line"
    }
    if ($unmapped.Count) { "check: depends on $($unmapped -join ', '), which aren't work items (done already, or not yet made)" }
}

Export-ModuleMember -Function ConvertFrom-TouchesLine, Get-PhaseTouches, Get-TouchesItemPlan, New-TouchesWorkItem
