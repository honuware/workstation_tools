<#
.SYNOPSIS
  Sets up a slot for its walkthrough (plan 2.3): a blank database, and the slot's server.

.DESCRIPTION
  Run in (or pointed at) a slot's worktree. Reads its stream.json and the repo's note.
    -Database   drops and re-creates the slot's own stream_* database, then
                --install_schema on it (never --recreate_database, which drops yours)
    -Server     starts the slot's server hidden, on its port, 127.0.0.1 and database,
                logging to a file; prints its PID and address. Also starts the slot's Mailpit
                (streams\slot-mail.mts): the walkthrough's email lands there and goes nowhere else
    -Scheduler  also starts the slot's scheduler program, signed in to the slot's server
    -Stop       stops the slot's server and scheduler (the ones running from this worktree only),
                and its Mailpit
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
Import-Module (Join-Path $PSScriptRoot 'streams\Notes.psm1')
Import-Module (Join-Path $PSScriptRoot 'streams\Walkthrough.psm1')
Import-Module (Join-Path $PSScriptRoot 'streams\WorkVault.psm1')
$slotMail = Join-Path $PSScriptRoot 'streams\slot-mail.mts'   # Mailpit per slot (plan 6b.3): TypeScript, run by node

$stream = Read-StreamFile $Slot
$repo = @(Get-RepoConfig | Where-Object { $_.Name -eq $stream.repo })
if (-not $repo.Count) { throw "No repo note for $($stream.repo)." }
$note = (Get-Note $repo[0].Path).Properties
function Get-ProgramPath([string]$Property) {
    $relative = Get-PropertyValue $note $Property ''
    if (-not $relative) { throw "The $($stream.repo) repo note has no $Property." }
    Join-Path $Slot $relative
}

if ($Stop) {
    foreach ($property in 'server_program', 'scheduler_program') {
        if (-not (Get-PropertyValue $note $property '')) { continue }
        $exe = Get-ProgramPath $property
        $running = @(Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -eq $exe })
        foreach ($p in $running) { Stop-Process -Id $p.ProcessId -Force; "Stopped $exe (PID $($p.ProcessId))." }
        if (-not $running.Count) { "Not running: $exe" }
    }
    & node --no-warnings --experimental-strip-types $slotMail stop $Slot
}
if ($Database) {
    foreach ($step in Get-WalkthroughDatabaseStep -Stream $stream -DatabaseHelper (Get-ProgramPath 'database_helper')) {
        "  $($step.What)"
        Invoke-WithEnvironment -Exe $step.Exe -ArgList $step.ArgList -Env $step.Env -Directory $step.Directory | Out-Null
    }
    & node --no-warnings --experimental-strip-types $slotMail secrets $Slot (Get-ProgramPath 'server_program'); if ($LASTEXITCODE -ne 0) { throw 'Pointing the mail secrets at Mailpit failed (above).' }
}
if ($Server) {
    & node --no-warnings --experimental-strip-types $slotMail start $Slot; if ($LASTEXITCODE -ne 0) { throw 'Starting Mailpit failed (above).' }
    $log = Join-Path (Join-Path (Get-ToolsStateDir) 'streams') "server-$($stream.slot)-$($stream.repo).log"
    New-Item -ItemType Directory -Force (Split-Path $log) | Out-Null
    $start = Get-StreamServerStart -Stream $stream -Server (Get-ProgramPath 'server_program') -LogFile $log
    $saved = @{}
    foreach ($k in $start.Env.Keys) { $saved[$k] = [Environment]::GetEnvironmentVariable($k); [Environment]::SetEnvironmentVariable($k, $start.Env[$k]) }
    try { $p = Start-Process -FilePath $start.Exe -WorkingDirectory $start.Directory -WindowStyle Hidden -PassThru }
    finally { foreach ($k in $saved.Keys) { [Environment]::SetEnvironmentVariable($k, $saved[$k]) } }
    "Server PID $($p.Id) at $($start.Url) (log: $log)"
}
if ($Scheduler) {
    $log = Join-Path (Join-Path (Get-ToolsStateDir) 'streams') "scheduler-$($stream.slot)-$($stream.repo).log"
    $start = Get-StreamSchedulerStart -Stream $stream -Scheduler (Get-ProgramPath 'scheduler_program') -LogFile $log
    $saved = @{}
    foreach ($k in $start.Env.Keys) { $saved[$k] = [Environment]::GetEnvironmentVariable($k); [Environment]::SetEnvironmentVariable($k, $start.Env[$k]) }
    try { $p = Start-Process -FilePath $start.Exe -ArgumentList $start.ArgList -WorkingDirectory $start.Directory -WindowStyle Hidden -PassThru }
    finally { foreach ($k in $saved.Keys) { [Environment]::SetEnvironmentVariable($k, $saved[$k]) } }
    "Scheduler PID $($p.Id), signed in to $($start.ArgList[0]) (log: $log)"
}
