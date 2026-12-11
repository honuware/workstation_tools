<#
.SYNOPSIS
  A work item's review packet (plan Phase 3, D3): run its walkthrough with a recording, and
  write the note's Walkthrough and Gates sections from the run and the gate results.

.DESCRIPTION
  -Run     runs the item's walkthrough script (media\<item>\walkthrough.mjs in the work
           vault, or -Script) in a new run folder, media\<item>\run-<n>, against the item's
           slot: its ng serve and server ports, its database. Then cuts the recording and the
           contact sheet (packet\record.mjs). Exit code 1 if an Expect didn't hold.
  -Write   fills the note's Walkthrough section from the latest run, and its Gates section
           from the build queue's results for the item's branch.
  -Tweak   prints the before-and-after screenshots of -Steps, to go under a tweak's line.
  -Compare writes a note comparing a decision's options (D10) into For you\: -Options
           'A=Beta 11.4 a','B=Beta 11.4 b' -Title 'Beta 11.4: where Book goes'.

  The script gets, in its environment: WALK_OUT (the run folder), WALK_BASE (the slot's
  ng serve), WALK_SERVER (the slot's server), WALK_DATABASE, WALK_ITEM, WALK_KIT and
  WALK_PLAYWRIGHT, WALK_CHECKS (file URLs to import), WALK_SLOT (the slot's folder) and
  WALK_REPO. node runs with --experimental-strip-types, since the kit's checks are
  TypeScript (packet\checks\*.mts). See packet\walkthrough-kit.mjs.

.EXAMPLE
  .\packet.ps1 -Item 'Beta 13.2' -Run -Write
  .\packet.ps1 -Item 'Beta 13.2' -Tweak -Steps A2,B1
  .\packet.ps1 -Compare -Options 'A=Beta 11.4 a','B=Beta 11.4 b' -Title 'Beta 11.4: where Book goes'
#>
param(
    [string]$Item,
    [switch]$Run, [switch]$Write, [switch]$Tweak, [switch]$Compare,
    [string]$Script, [string[]]$Steps, [string[]]$Options, [string]$Title,
    [string]$ResultsFile = (Join-Path $env:LOCALAPPDATA 'workstation_tools\queue\results.log')
)
$ErrorActionPreference = 'Stop'
Import-Module (Join-Path $PSScriptRoot 'streams\Notes.psm1')
Import-Module (Join-Path $PSScriptRoot 'streams\WorkVault.psm1')
Import-Module (Join-Path $PSScriptRoot 'streams\Packet.psm1')
$vault = Get-WorkVaultPath

if ($Compare) {
    if (-not $Title -or -not $Options) { throw '-Compare needs -Title and -Options ''A=<item>'',''B=<item>''.' }
    $list = foreach ($o in $Options) {
        if ($o -notmatch '^([A-Z])=(.+)$') { throw "An option is 'A=<work item>', not '$o'." }
        @{ Name = $Matches[1]; Item = $Matches[2] }
    }
    $path = New-ComparisonNote -Vault $vault -Title $Title -Options @($list)
    "Wrote $path"
    return
}

if (-not $Item) { throw 'Name the work item: -Item ''<name>''.' }
$work = @(Get-WorkItem -Vault $vault -Name $Item)[0]
$media = Get-ItemMediaDir -Vault $vault -Item $work.Name

function Get-SlotFolder {
    if (-not $work.Slot) { throw "$($work.Name) isn't in a slot." }
    $repo = @(Get-RepoConfig -Vault $vault | Where-Object { $_.Name -eq $work.Repo })
    if (-not $repo.Count) { throw "No repo note for $($work.Repo)." }
    Get-SlotAllocation -Repo $repo[0] -Slot $work.Slot
}

if ($Run) {
    $slot = Get-SlotFolder
    $walk = $(if ($Script) { $Script } else { Join-Path $media 'walkthrough.mjs' })
    if (-not (Test-Path $walk)) { throw "No walkthrough script at $walk. Write the phase's walkthrough there first (packet\walkthrough-kit.mjs)." }
    $playwright = @('ui\node_modules\playwright\index.mjs', 'node_modules\playwright\index.mjs') |
        ForEach-Object { Join-Path $slot.Folder $_ } | Where-Object { Test-Path $_ } | Select-Object -First 1
    if (-not $playwright) { throw "No Playwright in $($slot.Folder) (npm ci in its UI folder)." }
    $out = New-WalkthroughRun -MediaDir $media
    $walkEnv = @{
        WALK_OUT        = $out
        WALK_BASE       = "http://localhost:$($slot.NgServePort)"
        WALK_SERVER     = "http://127.0.0.1:$($slot.ServerPort)"
        WALK_DATABASE   = [string]$slot.Database
        WALK_ITEM       = $work.Name
        WALK_KIT        = ([Uri](Join-Path $PSScriptRoot 'packet\walkthrough-kit.mjs')).AbsoluteUri
        WALK_PLAYWRIGHT = ([Uri]$playwright).AbsoluteUri
        WALK_CHECKS     = ([Uri](Join-Path $PSScriptRoot 'packet\checks\env.mts')).AbsoluteUri
        WALK_SLOT       = $slot.Folder
        WALK_REPO       = [string]$work.Repo
    }
    $saved = @{}
    foreach ($k in $walkEnv.Keys) { $saved[$k] = [Environment]::GetEnvironmentVariable($k); [Environment]::SetEnvironmentVariable($k, $walkEnv[$k]) }
    $ErrorActionPreference = 'Continue'
    try {
        "Run $(Split-Path $out -Leaf) of $($work.Name): $walk against $($walkEnv.WALK_BASE)"
        & node --no-warnings --experimental-strip-types $walk 2>&1 | ForEach-Object { "$_" }
        $walkCode = $LASTEXITCODE
        if (-not (Test-Path (Join-Path $out 'walkthrough.json'))) { throw "The walkthrough stopped before it finished (exit $walkCode); nothing to record." }
        & node --no-warnings --experimental-strip-types (Join-Path $PSScriptRoot 'packet\record.mjs') $out 2>&1 | ForEach-Object { "$_" }
        if ($LASTEXITCODE -ne 0) { throw 'Making the recording failed (above).' }
    } finally {
        foreach ($k in $saved.Keys) { [Environment]::SetEnvironmentVariable($k, $saved[$k]) }
        $ErrorActionPreference = 'Stop'
    }
    "Screenshots, walkthrough.mp4 and contact-sheet.jpg in $out. Look at them before writing the note."
}

if ($Write) {
    $commit = ''
    if ($work.Slot) {
        $folder = (Get-SlotFolder).Folder
        $ErrorActionPreference = 'Continue'
        $commit = [string](& git -C $folder rev-parse --short HEAD 2>$null)
        $ErrorActionPreference = 'Stop'
    }
    $r = Write-ReviewPacket -Item $work -Vault $vault -ResultsFile $ResultsFile -Commit $commit
    "Wrote the Walkthrough (run $($r.Number)) and Gates sections of $($work.Path)."
}

if ($Tweak) {
    if (-not $Steps) { throw '-Tweak needs -Steps: the steps the tweak changed (A2,B1).' }
    Get-TweakScreenshotLines -MediaDir $media -Steps $Steps
}

if ($Run -and $walkCode) { exit 1 }
