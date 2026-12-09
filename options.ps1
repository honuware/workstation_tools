<#
.SYNOPSIS
  Asks Mason to choose by looking (plan D10, kind 3): makes a work item for each option, built
  on this item's branch, and puts the item in waiting-options.

.DESCRIPTION
  Run by a build stage that reaches a choice only Mason can make and would want to see (a
  layout, a flow, which page something lives on). Commit what the build has so far first: the
  options start from the branch as it is. Two or three options: -A, -B and optionally -C, one
  parameter each so they survive any shell.

  The dispatcher then builds each option as far as the difference shows, walks it through,
  writes a comparison note in For you\ and tells Mason. When he ticks one, this item's branch
  moves up to that option's, the others are deleted, and this item's build carries on.

.EXAMPLE
  .\options.ps1 -Item 'Beta 11.4' -Question 'Where Book goes' -A 'On the class card' -B 'On its own page' -Default 'A: one tap from the list'
#>
param(
    [Parameter(Mandatory = $true)][string]$Item,
    [Parameter(Mandatory = $true)][string]$Question,
    [Parameter(Mandatory = $true)][string]$A,
    [Parameter(Mandatory = $true)][string]$B,
    [string]$C,
    [string]$Default,
    [string]$Vault
)
$ErrorActionPreference = 'Stop'
Import-Module (Join-Path $PSScriptRoot 'streams\WorkVault.psm1')
Import-Module (Join-Path $PSScriptRoot 'streams\Options.psm1')
if (-not $Vault) { $Vault = Get-WorkVaultPath }
$list = @("A=$A", "B=$B")
if ($C) { $list += "C=$C" }
$names = @(New-DecisionOption -Item $Item -Question $Question -Option $list -Default $Default -Vault $Vault)
"$Item waits for your choice; its options are queued: $($names -join ', ')."
"Now set stage_state: done in $Item's note and stop: the dispatcher builds the options."
