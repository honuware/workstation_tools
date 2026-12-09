# A slot's walkthrough setup (plan 2.3): a fresh database for the slot, and its server
# started on the slot's port, listening address and database, all from its stream.json.
#
# The database is made with CREATE DATABASE and the database helper's --install_schema,
# never --recreate_database: that one always drops "knottyyoga", your own database, whatever
# HONUWARE_DB_NAME says. Only databases named stream_* are ever dropped (D8).
Set-StrictMode -Version 2.0
Import-Module (Join-Path $PSScriptRoot 'WorkVault.psm1')

$script:PostgresContainer = 'knotty-postgres-docker'

function Read-StreamFile([string]$Folder) {
    $path = Join-Path $Folder 'stream.json'
    if (-not (Test-Path $path)) { throw "No stream.json in ${Folder}: not a slot's worktree." }
    [IO.File]::ReadAllText($path).TrimStart([char]0xFEFF) | ConvertFrom-Json
}

function Get-StreamEnvironment($Stream, [hashtable]$Extra = @{}) {
    <# The environment a slot's programs run with: stream.json's env, plus -Extra. #>
    $envs = [ordered]@{}
    if ($Stream.PSObject.Properties.Name -contains 'env' -and $Stream.env) {
        foreach ($p in $Stream.env.PSObject.Properties) { $envs[$p.Name] = [string]$p.Value }
    }
    foreach ($k in $Extra.Keys) { $envs[$k] = [string]$Extra[$k] }
    $envs
}

function Get-WalkthroughDatabaseStep {
    <# The steps that give a slot a blank walkthrough database: drop it if it's there, create
       it, then the database helper's --install_schema on it. Refuses any name that isn't a
       stream's own (stream_*). #>
    param([Parameter(Mandatory = $true)]$Stream, [Parameter(Mandatory = $true)][string]$DatabaseHelper)
    $db = $(if ($Stream.PSObject.Properties.Name -contains 'server' -and $Stream.server) { [string]$Stream.server.database } else { '' })
    if (-not $db) { throw "stream.json has no server.database: this repo has no walkthrough database." }
    if ($db -notmatch '^stream_[a-z0-9_]+$') { throw "Refusing to drop '$db': a slot may only drop its own stream_* database (D8)." }
    $psql = @('exec', $script:PostgresContainer, 'psql', '-U', 'docker', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-c')
    $envs = Get-StreamEnvironment $Stream @{
        # Seeding needs these; scratch values, never real ones (the walkthrough sends no mail).
        HONUWARE_MAIL_APP_PASSWORD = 'scratch-not-a-real-password'
        SCHEDULER_SERVICE_ACCOUNT_PASSWORD = 'scratch-only'
    }
    @(
        [pscustomobject]@{ What = "drop $db if it's there"; Exe = 'docker'; ArgList = @($psql + "DROP DATABASE IF EXISTS $db WITH (FORCE)"); Env = $null; Directory = $null }
        [pscustomobject]@{ What = "create $db"; Exe = 'docker'; ArgList = @($psql + "CREATE DATABASE $db"); Env = $null; Directory = $null }
        [pscustomobject]@{ What = "install the schema in $db"; Exe = $DatabaseHelper; ArgList = @('--install_schema'); Env = $envs; Directory = (Split-Path $DatabaseHelper) }
    )
}

function Get-StreamServerStart {
    <# How to start a slot's server: its program, folder and environment (port, listening
       address 127.0.0.1, database), and where its log goes. #>
    param([Parameter(Mandatory = $true)]$Stream, [Parameter(Mandatory = $true)][string]$Server, [string]$LogFile)
    if (-not ($Stream.PSObject.Properties.Name -contains 'env') -or -not $Stream.env) { throw 'stream.json has no env: this repo has no server.' }
    $extra = @{}
    if ($LogFile) { $extra.HONUWARE_LOG_DEST = $LogFile }
    [pscustomobject]@{ Exe = $Server; Directory = (Split-Path $Server); Env = (Get-StreamEnvironment $Stream $extra)
        Url = "http://127.0.0.1:$($Stream.server.port)" }
}

function Get-StreamSchedulerStart {
    <# How to start a slot's scheduler program (knottyyoga_helper): it signs in to the server
       through /api/login, at the address in --server_url, so it gets the slot's server, and
       the database and service-account password through the environment. #>
    param([Parameter(Mandatory = $true)]$Stream, [Parameter(Mandatory = $true)][string]$Scheduler, [string]$LogFile)
    if (-not ($Stream.PSObject.Properties.Name -contains 'server') -or -not $Stream.server) { throw 'stream.json has no server: this repo has no scheduler.' }
    $extra = @{ SCHEDULER_SERVICE_ACCOUNT_PASSWORD = 'scratch-only' }
    if ($LogFile) { $extra.HONUWARE_LOG_DEST = $LogFile }
    [pscustomobject]@{ Exe = $Scheduler; Directory = (Split-Path $Scheduler); Env = (Get-StreamEnvironment $Stream $extra)
        ArgList = @("--server_url=http://127.0.0.1:$($Stream.server.port)") }
}

function Invoke-WithEnvironment {
    <# Runs -Exe with -Env added to this process's environment for the call, then puts it back. #>
    param([string]$Exe, [string[]]$ArgList, [System.Collections.IDictionary]$Env, [string]$Directory)
    $saved = @{}
    $old = Get-Location
    $ErrorActionPreference = 'Continue'   # stderr warnings don't stop it; the exit code decides
    try {
        if ($Env) { foreach ($k in $Env.Keys) { $saved[$k] = [Environment]::GetEnvironmentVariable($k); [Environment]::SetEnvironmentVariable($k, $Env[$k]) } }
        if ($Directory) { Set-Location $Directory }
        $out = & $Exe @ArgList 2>&1
        if ($LASTEXITCODE -ne 0) { throw "$Exe $($ArgList -join ' ') failed ($LASTEXITCODE): $(($out | Select-Object -Last 15 | Out-String).Trim())" }
        $out
    } finally {
        Set-Location $old
        foreach ($k in $saved.Keys) { [Environment]::SetEnvironmentVariable($k, $saved[$k]) }
    }
}

Export-ModuleMember -Function Read-StreamFile, Get-StreamEnvironment, Get-WalkthroughDatabaseStep, Get-StreamServerStart, Get-StreamSchedulerStart, Invoke-WithEnvironment
