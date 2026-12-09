<#
.SYNOPSIS
  Makes the work item(s) for a plan phase from its Touches line (plan D7, OQ-14).

.DESCRIPTION
  Reads the **Touches:** line under the phase's heading and makes, in the work vault's
  Queued\, one work item per repo it names (a library's first, the app's depending on it), with
  the phase, its hot files (and which it only adds to), whether it reserves a migration, and
  what it depends on. A dependency on a phase that's already a work item becomes depends_on;
  one that isn't is reported, for you to check. -DryRun says what it would make.

.EXAMPLE
  .\new_item.ps1 -Doc 'C:\Users\mason\Documents\Obsidian\Knotty Yoga\Claude\Beta feedback.md' -Phase 12.4e -Name 'Beta 12.4e'
#>
param(
    [Parameter(Mandatory = $true)][string]$Doc,
    [Parameter(Mandatory = $true)][string]$Phase,
    [Parameter(Mandatory = $true)][string]$Name,
    [ValidateSet('', '1 Urgent', '2 High', '3 Normal', '4 Low', '5 Someday')][string]$Priority = '',
    [string]$Vault,
    [switch]$DryRun
)
$ErrorActionPreference = 'Stop'
Import-Module (Join-Path $PSScriptRoot 'streams\WorkVault.psm1')
Import-Module (Join-Path $PSScriptRoot 'streams\Touches.psm1')
if (-not $Vault) { $Vault = Get-WorkVaultPath }
New-TouchesWorkItem -Doc $Doc -Phase $Phase -Name $Name -Priority $Priority -Vault $Vault -DryRun:$DryRun
