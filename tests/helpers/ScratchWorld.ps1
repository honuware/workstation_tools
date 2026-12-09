# A scratch world for the streams and dispatcher tests: two git repos standing in for
# knottyyoga and server_components (each with an origin remote that's never contacted), a
# work vault with their project and repo notes, and private worktree, state and lock
# locations, so nothing touches the real ones. Dot-source it, then call New-ScratchWorld.

function Invoke-ScratchGit([string]$Folder) {
    $out = & git -C $Folder -c user.name=test -c user.email=test@example.invalid -c core.autocrlf=false @args 2>&1
    if ($LASTEXITCODE -ne 0) { throw "git $($args -join ' '): $out" }
    $out
}

function New-ScratchRepo([string]$Folder, [string]$Remote, [hashtable]$Files) {
    New-Item -ItemType Directory -Force $Folder | Out-Null
    Invoke-ScratchGit $Folder init -q -b master | Out-Null
    foreach ($k in $Files.Keys) {
        $path = Join-Path $Folder $k
        New-Item -ItemType Directory -Force (Split-Path $path) | Out-Null
        [IO.File]::WriteAllText($path, $Files[$k])
    }
    Invoke-ScratchGit $Folder add -A | Out-Null
    Invoke-ScratchGit $Folder commit -q -m init | Out-Null
    Invoke-ScratchGit $Folder remote add origin $Remote | Out-Null
}

function Add-ScratchCommit([string]$Folder, [string]$File, [string]$Text, [string]$Message = 'change') {
    $path = Join-Path $Folder $File
    New-Item -ItemType Directory -Force (Split-Path $path) | Out-Null
    [IO.File]::WriteAllText($path, $Text)
    Invoke-ScratchGit $Folder add -A | Out-Null
    Invoke-ScratchGit $Folder commit -q -m $Message | Out-Null
    @(Invoke-ScratchGit $Folder rev-parse HEAD)[0]
}

function New-ScratchNote([string]$Path, [string]$Text) {
    New-Item -ItemType Directory -Force (Split-Path $Path) | Out-Null
    [IO.File]::WriteAllText($Path, $Text, (New-Object System.Text.UTF8Encoding($false)))
}

function New-ScratchItem {
    param([string]$World, [string]$Name, [string]$State = 'Queued', [string]$Repo = 'knottyyoga',
          [string]$Project = 'Knotty Yoga', [string[]]$DependsOn = @(), [string]$Priority = '', [hashtable]$Extra = @{})
    $deps = $(if ($DependsOn.Count) { "depends_on:`n" + (($DependsOn | ForEach-Object { "  - `"[[$_]]`"" }) -join "`n") } else { 'depends_on:' })
    $extraLines = ($Extra.Keys | Sort-Object | ForEach-Object { "${_}: $($Extra[$_])" }) -join "`n"
    New-ScratchNote (Join-Path $World "vault\$State\$Name.md") @"
---
fileClass: Work item
project: "[[$Project]]"
repo: "[[$Repo]]"
doc: C:\plans\Beta feedback.md
phase: "13.2"
$deps
priority: $Priority
status: $($State.ToLower() -replace ' ', '-')
queued: 2026-12-08T09:00:00
$extraLines
---
# $Name

![[media/$Name/step-01.png]]
"@
}

function New-ScratchWorld {
    <# Makes the world under -Root and points the tools at it (environment variables). #>
    param([string]$Root)
    $ky = Join-Path $Root 'repos\knottyyoga'
    $hw = Join-Path $Root 'repos\server_components'
    New-ScratchRepo $ky 'https://gitlab.example.invalid/knotty-yoga/knottyyoga.git' @{
        'README.md' = 'knottyyoga'
        'server/migrations.cpp' = "{ `"0001_baseline`" },`n{ `"0022_photos`" },`n"
        'ui/package.json' = '{}'
        'ui/package-lock.json' = '{}'
    }
    New-ScratchRepo $hw 'https://github.example.invalid/honuware/server_components.git' @{ 'README.md' = 'honuware' }
    $vault = Join-Path $Root 'vault'
    New-ScratchNote (Join-Path $vault 'Projects\Knotty Yoga.md') @"
---
fileClass: Project
short_name: ky
priority: 2 High
rank: 1
state: active
uses:
  - "[[honuware]]"
---
"@
    New-ScratchNote (Join-Path $vault 'Projects\honuware.md') @"
---
fileClass: Project
short_name: hw
priority: 3 Normal
rank: 4
state: active
---
"@
    New-ScratchNote (Join-Path $vault 'Projects\CommunityFinder.md') @"
---
fileClass: Project
short_name: cf
priority: 3 Normal
rank: 3
state: active
---
"@
    New-ScratchNote (Join-Path $vault 'Repos\knottyyoga.md') @"
---
fileClass: Repo
project: "[[Knotty Yoga]]"
short_name: ky
folder: $ky
remote: https://gitlab.example.invalid/knotty-yoga/knottyyoga.git
main_branch: master
git_access: commit
gates: ky
slots: 2
server_port: 18080
ng_serve_port: 4200
walkthrough_port: 4300
database: knottyyoga
database_prefix: stream_ky
linux_volumes:
  - knottyyoga-pinned
  - knottyyoga-codev
ui_folder: ui
migrations: server/migrations.cpp
---
"@
    New-ScratchNote (Join-Path $vault 'Repos\server_components.md') @"
---
fileClass: Repo
project: "[[honuware]]"
short_name: hw
folder: $hw
remote: git@github.example.invalid:honuware/server_components.git
main_branch: master
git_access: commit-and-push
gates: hw
slots: 2
linux_volumes:
  - honuware
---
"@
    New-ScratchNote (Join-Path $vault 'Work items.md') "# Work items`n`n## Knotty Yoga`n"
    $env:WORKSTATION_WORK_VAULT = $vault
    $env:WORKSTATION_WORKTREE_ROOT = Join-Path $Root 'wt'
    $env:WORKSTATION_TOOLS_STATE = Join-Path $Root 'state'
    $env:WORKSTATION_STREAM_LOCK = 'Local\WorkstationToolsStreamsTest_' + [guid]::NewGuid().ToString('N')
    [pscustomobject]@{ Root = $Root; Vault = $vault; Ky = $ky; Hw = $hw; Worktrees = (Join-Path $Root 'wt') }
}

function Remove-ScratchWorld {
    foreach ($v in 'WORKSTATION_WORK_VAULT', 'WORKSTATION_WORKTREE_ROOT', 'WORKSTATION_TOOLS_STATE', 'WORKSTATION_STREAM_LOCK') {
        Remove-Item "env:$v" -ErrorAction SilentlyContinue
    }
}

# A runner for docker and npm that records instead of running. $script:Ran holds the calls;
# psql's "does the database exist" answers from $script:Databases.
$script:Ran = New-Object System.Collections.ArrayList
$script:Databases = @{}
$script:RecordingRunner = {
    param([string]$Exe, [string[]]$ArgList, [string]$WorkingDirectory)
    [void]$script:Ran.Add("$Exe $($ArgList -join ' ')" + $(if ($WorkingDirectory) { " (in $WorkingDirectory)" } else { '' }))
    $joined = $ArgList -join ' '
    if ($joined -match "datname='([^']+)'") { if ($script:Databases.ContainsKey($Matches[1])) { return '1' } else { return '' } }
    if ($joined -match 'CREATE DATABASE (\S+)') { $script:Databases[$Matches[1]] = $true }
    ''
}
