<#
.SYNOPSIS
  Puts a work item's branch in a slot (plan 2.2). release_item.ps1 takes it out.

.DESCRIPTION
  A free slot (or -Slot); the item's branch, made from its base the first time (master, or
  the branch of the unmerged item it depends on, D15); a honuware worktree at its honuware
  item's branch when it builds against one (co-dev); a migration number if the note says
  needs_migration; and the item's priority in the slot's stream.json for gate.ps1. The
  slot, branch and base are written into the item's note. Makes the slot's worktrees
  (new_slot) when they don't exist yet.

.EXAMPLE
  .\checkout_item.ps1 'Beta 13.2'
  .\checkout_item.ps1 'Beta 13.2' -Slot b
  .\checkout_item.ps1 -Status
#>
[CmdletBinding(DefaultParameterSetName = 'Checkout')]
param(
    [Parameter(ParameterSetName = 'Checkout', Mandatory = $true, Position = 0)][string]$Item,
    [Parameter(ParameterSetName = 'Checkout')][ValidatePattern('^[a-j]$')][string]$Slot,
    [Parameter(ParameterSetName = 'Status', Mandatory = $true)][switch]$Status
)
$ErrorActionPreference = 'Stop'
Import-Module (Join-Path $PSScriptRoot 'streams\WorkVault.psm1')
Import-Module (Join-Path $PSScriptRoot 'queue\GateJobs.psm1')
Import-Module (Join-Path $PSScriptRoot 'streams\Slots.psm1')

if ($Status) {
    $state = Get-SlotState
    foreach ($k in @($state.Keys | Sort-Object)) {
        if ($state[$k]) { "Slot ${k}: $($state[$k].item) on $($state[$k].branch), since $($state[$k].since)" } else { "Slot ${k}: free" }
    }
    if (-not @($state.Keys).Count) { 'No slot has held an item yet.' }
    exit 0
}
$r = Enter-SlotItem -Item $Item -Slot $Slot
"$Item is in slot $($r.Slot) on $($r.Branch) (from $($r.Base)): $($r.Folder)"
$r.Done | ForEach-Object { "  $_" }
