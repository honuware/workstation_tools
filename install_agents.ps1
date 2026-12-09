<#
.SYNOPSIS
  Installs the subagents in agents\ into ~/.claude/agents/, so every repo's sessions can use
  them (plan D12): gate-log-reader, hot-file-merge-check, decision-options, touches-line.

.DESCRIPTION
  Copies each definition that's new or changed. A file of the same name that didn't come from
  here (no "Installed from workstation_tools" line) is left alone and reported. Safe to run
  again. -Target installs elsewhere (the tests use it).

.EXAMPLE
  .\install_agents.ps1
#>
param([string]$Target = (Join-Path $env:USERPROFILE '.claude\agents'))
$ErrorActionPreference = 'Stop'
Import-Module (Join-Path $PSScriptRoot 'streams\Agents.psm1') -Force
foreach ($line in @(Install-AgentDefinition -Source (Join-Path $PSScriptRoot 'agents') -Target $Target)) { $line }
