<#
.SYNOPSIS
  Sets up a slot for its walkthrough (plan 2.3, 6e.3): a blank database, and the slot's server.

.DESCRIPTION
  Run in (or pointed at) a slot's worktree. The work is streams\slot-server.mts (TypeScript): the
  slot's programs run in containers from its Linux build volume (built by the slot's Linux gate),
  never on Windows, so the firewall never asks.
    -Database   drops and re-creates the slot's own stream_* database, then --install_schema on
                it (never --recreate_database, which drops yours), and points its mail at Mailpit
    -Server     starts the slot's Mailpit, then its server in a container, published on
                127.0.0.1 at the slot's port; waits until /api/health answers
    -Scheduler  also starts the slot's scheduler program, signed in to the slot's server
    -Stop       stops the slot's server, scheduler and Mailpit
  Then: npm run serve:stream in the ui folder (its port and proxy come from stream.json too).

.EXAMPLE
  .\walkthrough.ps1 -Slot C:\Users\mason\wt\ky\a -Database -Server
  .\walkthrough.ps1 -Slot C:\Users\mason\wt\ky\a -Stop
#>
param(
    [string]$Slot = (Get-Location).Path,
    [switch]$Database, [switch]$Server, [switch]$Scheduler, [switch]$Stop
)
$ErrorActionPreference = 'Stop'
$slotServer = Join-Path $PSScriptRoot 'streams\slot-server.mts'

if ($Stop) { & node --no-warnings --experimental-strip-types $slotServer stop $Slot; if ($LASTEXITCODE -ne 0) { throw 'Stopping the slot failed (above).' } }
if ($Database) { & node --no-warnings --experimental-strip-types $slotServer database $Slot; if ($LASTEXITCODE -ne 0) { throw 'Making the slot''s database failed (above).' } }
if ($Server) { & node --no-warnings --experimental-strip-types $slotServer start $Slot; if ($LASTEXITCODE -ne 0) { throw 'Starting the slot''s server failed (above).' } }
if ($Scheduler) { & node --no-warnings --experimental-strip-types $slotServer scheduler $Slot; if ($LASTEXITCODE -ne 0) { throw 'Starting the slot''s scheduler failed (above).' } }
