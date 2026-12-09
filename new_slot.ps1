<#
.SYNOPSIS
  Makes a slot's worktree for a repo (plan D1, 2.2): C:\Users\mason\wt\<short name>\<slot>.

.DESCRIPTION
  Once per repo and slot, and safe to run again. From the repo's note in the work vault:
  the worktree (detached at the main branch), its walkthrough database (stream_<short>_<slot>),
  its Linux build volumes, npm ci for its UI, and an idle stream.json (ports, database,
  HONUWARE_BIND_ADDRESS=127.0.0.1). checkout_item.ps1 makes the slot itself when needed, so
  this is for setting slots up ahead of time.

.EXAMPLE
  .\new_slot.ps1 knottyyoga a
  .\new_slot.ps1 server_components b
  .\new_slot.ps1 -Check        # the repo notes' problems, checked against the repos
#>
[CmdletBinding(DefaultParameterSetName = 'Make')]
param(
    [Parameter(ParameterSetName = 'Make', Mandatory = $true, Position = 0)][string]$Repo,
    [Parameter(ParameterSetName = 'Make', Mandatory = $true, Position = 1)][ValidatePattern('^[a-j]$')][string]$Slot,
    [Parameter(ParameterSetName = 'Check')][switch]$Check
)
$ErrorActionPreference = 'Stop'
Import-Module (Join-Path $PSScriptRoot 'streams\WorkVault.psm1')
Import-Module (Join-Path $PSScriptRoot 'queue\GateJobs.psm1')
Import-Module (Join-Path $PSScriptRoot 'streams\Slots.psm1')

if ($Check) {
    $problems = @(Test-RepoConfig -Repos @(Get-RepoConfig) -CheckGit -DefaultVolumes (Get-DefaultVolume))
    if ($problems.Count) { $problems | ForEach-Object { "Problem: $_" }; exit 1 }
    'The repo notes match the repos, and every slot has its own ports, databases and volumes.'
    exit 0
}
New-Slot -Repo $Repo -Slot $Slot | ForEach-Object { "  $_" }
