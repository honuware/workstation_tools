<#
.SYNOPSIS
  Creates the work vault (plan D11, 2.6), or adds what's missing to it.

.DESCRIPTION
  Copies vault\template (the folders, Work items.md, Queue.md, Project Info.md, the
  completed dashboard, the Metadata Menu classes, the work-item template, and the project
  and repo notes) into -Vault, never overwriting a note that's already there. Sets up
  .obsidian with Dataview (JavaScript queries on, which Metadata Menu's File fields need,
  D16), Metadata Menu (classes in Class/) and Obsidian Git (the Knotty Yoga vault's
  settings), copying the plugins' files from -SourceVault. Makes the folder a git
  repository on branch main if it isn't one; adds 'origin' only when -Remote is given.
  Nothing is committed or pushed: Obsidian Git does that once the vault is open.

.EXAMPLE
  .\vault\setup_work_vault.ps1
  .\vault\setup_work_vault.ps1 -Remote https://github.com/masonbendixen/agent_work.git
#>
param(
    [string]$Vault = 'C:\Users\mason\Documents\Obsidian\Agent Work',
    [string]$SourceVault = 'C:\Users\mason\Documents\Obsidian\Knotty Yoga',
    [string]$Remote
)
$ErrorActionPreference = 'Stop'
$enc = New-Object System.Text.UTF8Encoding($false)
$template = Join-Path $PSScriptRoot 'template'
$added = @()

New-Item -ItemType Directory -Force $Vault | Out-Null
foreach ($f in Get-ChildItem $template -Recurse -File -Force) {
    $relative = $f.FullName.Substring($template.Length + 1)
    $target = Join-Path $Vault $relative
    if (Test-Path $target) { continue }
    New-Item -ItemType Directory -Force (Split-Path $target) | Out-Null
    Copy-Item -LiteralPath $f.FullName -Destination $target
    $added += $relative
}

$obsidian = Join-Path $Vault '.obsidian'
function Write-IfMissing([string]$Relative, [string]$Text) {
    $path = Join-Path $obsidian $Relative
    if (Test-Path $path) { return }
    New-Item -ItemType Directory -Force (Split-Path $path) | Out-Null
    [IO.File]::WriteAllText($path, $Text, $enc)
    $script:added += ".obsidian\$Relative"
}

$plugins = @('dataview', 'metadata-menu', 'obsidian-git')
Write-IfMissing 'community-plugins.json' ((ConvertTo-Json @($plugins)) -replace "`r`n", "`n")
Write-IfMissing 'templates.json' '{ "folder": "Templates" }'
$core = Join-Path $SourceVault '.obsidian\core-plugins.json'
if (Test-Path $core) { Write-IfMissing 'core-plugins.json' ([IO.File]::ReadAllText($core)) }

foreach ($p in $plugins) {
    $from = Join-Path $SourceVault ".obsidian\plugins\$p"
    if (-not (Test-Path $from)) { throw "The $p plugin isn't installed in $SourceVault, to copy from." }
    $to = Join-Path $obsidian "plugins\$p"
    New-Item -ItemType Directory -Force $to | Out-Null
    foreach ($f in Get-ChildItem $from -File | Where-Object { $_.Name -ne 'data.json' }) {
        if (-not (Test-Path (Join-Path $to $f.Name))) { Copy-Item $f.FullName $to; $added += ".obsidian\plugins\$p\$($f.Name)" }
    }
}
# Dataview: JavaScript queries on, for Metadata Menu's File and MultiFile fields (D16).
Write-IfMissing 'plugins\dataview\data.json' '{ "enableDataviewJs": true, "enableInlineDataviewJs": true }'
# Metadata Menu: the Knotty Yoga vault's settings, classes in Class/.
$mm = Join-Path $SourceVault '.obsidian\plugins\metadata-menu\data.json'
$mmSettings = $(if (Test-Path $mm) { [IO.File]::ReadAllText($mm) | ConvertFrom-Json } else { [pscustomobject]@{} })
$mmSettings | Add-Member -NotePropertyName classFilesPath -NotePropertyValue 'Class/' -Force
$mmSettings | Add-Member -NotePropertyName fileClassAlias -NotePropertyValue 'fileClass' -Force
Write-IfMissing 'plugins\metadata-menu\data.json' ($mmSettings | ConvertTo-Json -Depth 6)
# Obsidian Git: the Knotty Yoga vault's settings (commit every five minutes).
$git = Join-Path $SourceVault '.obsidian\plugins\obsidian-git\data.json'
if (Test-Path $git) { Write-IfMissing 'plugins\obsidian-git\data.json' ([IO.File]::ReadAllText($git)) }

if (-not (Test-Path (Join-Path $Vault '.git'))) {
    & git -C $Vault init -q -b main
    if ($LASTEXITCODE -ne 0) { throw "git init failed in $Vault." }
    $added += 'a git repository (branch main)'
}
if ($Remote) {
    # git writes "No such remote" to stderr, which throws under Stop even with 2>$null.
    $ErrorActionPreference = 'Continue'
    $existing = & git -C $Vault remote get-url origin 2>$null
    $hasOrigin = ($LASTEXITCODE -eq 0)
    $ErrorActionPreference = 'Stop'
    if (-not $hasOrigin) {
        & git -C $Vault remote add origin $Remote
        if ($LASTEXITCODE -ne 0) { throw "git remote add failed in $Vault." }
        $added += "remote origin $Remote"
    }
    elseif ($existing -ne $Remote) { throw "origin is already $existing, not $Remote." }
}

if ($added.Count) { "Added to ${Vault}:"; $added | ForEach-Object { "  $_" } } else { "$Vault already has everything." }
