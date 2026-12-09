<#
.SYNOPSIS
  Deletes signed-off work items' screenshots and recordings a month after they merged (plan
  D3, 4.3), and replaces their notes' embeds with "Screenshots and recording removed on <date>."

.DESCRIPTION
  Only notes in Completed\ that are signed off, merged at least -Days days ago (completed_on),
  and not cleaned before. A note waiting for you keeps its media however old it is. The
  walkthrough script (media\<item>\walkthrough.mjs) stays. The dispatcher runs this once a day.
    -DryRun   says what it would remove, and removes nothing

.EXAMPLE
  .\clean_media.ps1 -DryRun
#>
param([string]$Vault, [int]$Days = 30, [switch]$DryRun)
$ErrorActionPreference = 'Stop'
Import-Module (Join-Path $PSScriptRoot 'streams\WorkVault.psm1')
Import-Module (Join-Path $PSScriptRoot 'streams\Packet.psm1')
if (-not $Vault) { $Vault = Get-WorkVaultPath }
$done = @(Invoke-MediaCleanup -Vault $Vault -Now (Get-Date) -Days $Days -DryRun:$DryRun)
if ($done.Count) { $done } else { 'Nothing to clean.' }
