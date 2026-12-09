<#
.SYNOPSIS
  Takes a work item out of its slot (plan 2.2), keeping its branch.

.DESCRIPTION
  Each of the slot's worktrees goes back to a detached HEAD, so the branch can be checked
  out elsewhere, and gets an idle stream.json; the slot is free again and the item's note
  loses its slot. Refuses while a worktree has uncommitted changes. -DeleteBranch also
  deletes the branch, and refuses unless it has merged into the main branch.

.EXAMPLE
  .\release_item.ps1 'Beta 13.2'
  .\release_item.ps1 'Beta 13.2' -DeleteBranch
#>
param(
    [Parameter(Mandatory = $true, Position = 0)][string]$Item,
    [switch]$DeleteBranch
)
$ErrorActionPreference = 'Stop'
Import-Module (Join-Path $PSScriptRoot 'streams\WorkVault.psm1')
Import-Module (Join-Path $PSScriptRoot 'queue\GateJobs.psm1')
Import-Module (Join-Path $PSScriptRoot 'streams\Slots.psm1')
Exit-SlotItem -Item $Item -DeleteBranch:$DeleteBranch | ForEach-Object { "  $_" }
"$Item released."
