# A slot's walkthrough setup (plan 2.3): its own database only, built with --install_schema,
# and its server on its own port, address and database.
$root = Split-Path -Parent $PSScriptRoot
Import-Module (Join-Path $root 'streams\Walkthrough.psm1') -Force

function New-Stream([string]$Database = 'stream_ky_a') {
    [pscustomobject]@{
        slot = 'a'; repo = 'knottyyoga'
        server = [pscustomobject]@{ port = 18180; bindAddress = '127.0.0.1'; database = $Database }
        env = [pscustomobject]@{ PORT = '18180'; HONUWARE_BIND_ADDRESS = '127.0.0.1'; HONUWARE_DB_NAME = $Database }
    }
}
$helper = 'C:\Users\mason\wt\ky\a\server\knottyyoga_server\out\build\x64-Debug\knottyyoga_database_helper.exe'

Describe 'The walkthrough database' {
    It 'drops and creates only the slot''s database, then installs the schema into it' {
        $steps = @(Get-WalkthroughDatabaseStep -Stream (New-Stream) -DatabaseHelper $helper)
        $steps.Count | Should Be 3
        ($steps[0].ArgList -join ' ') | Should Match 'DROP DATABASE IF EXISTS stream_ky_a WITH \(FORCE\)$'
        ($steps[1].ArgList -join ' ') | Should Match 'CREATE DATABASE stream_ky_a$'
        $steps[2].Exe | Should Be $helper
        ($steps[2].ArgList -join ' ') | Should Be '--install_schema'
        $steps[2].Env['HONUWARE_DB_NAME'] | Should Be 'stream_ky_a'
        $steps[2].Directory | Should Be (Split-Path $helper)
    }
    It 'never uses --recreate_database, which always drops your knottyyoga database' {
        $all = (Get-WalkthroughDatabaseStep -Stream (New-Stream) -DatabaseHelper $helper | ForEach-Object { $_.ArgList -join ' ' }) -join "`n"
        $all | Should Not Match 'recreate_database'
    }
    It 'seeds with scratch mail and scheduler passwords, so the server can start' {
        $env = @(Get-WalkthroughDatabaseStep -Stream (New-Stream) -DatabaseHelper $helper)[2].Env
        $env['HONUWARE_MAIL_APP_PASSWORD'] | Should Be 'scratch-not-a-real-password'
        $env['SCHEDULER_SERVICE_ACCOUNT_PASSWORD'] | Should Be 'scratch-only'
    }
    It 'refuses to drop anything that isn''t a stream''s own database' {
        { Get-WalkthroughDatabaseStep -Stream (New-Stream 'knottyyoga') -DatabaseHelper $helper } | Should Throw "Refusing to drop 'knottyyoga'"
        { Get-WalkthroughDatabaseStep -Stream (New-Stream 'stream_ky_a; DROP DATABASE knottyyoga') -DatabaseHelper $helper } | Should Throw 'Refusing'
    }
}

Describe 'The slot''s server' {
    It 'starts on the slot''s port, 127.0.0.1 and database, logging to a file' {
        $s = Get-StreamServerStart -Stream (New-Stream) -Server 'C:\x\knottyyoga_the_server.exe' -LogFile 'C:\logs\a.log'
        $s.Env['PORT'] | Should Be '18180'
        $s.Env['HONUWARE_BIND_ADDRESS'] | Should Be '127.0.0.1'
        $s.Env['HONUWARE_DB_NAME'] | Should Be 'stream_ky_a'
        $s.Env['HONUWARE_LOG_DEST'] | Should Be 'C:\logs\a.log'
        $s.Url | Should Be 'http://127.0.0.1:18180'
        $s.Directory | Should Be 'C:\x'
    }
    It 'starts the scheduler signed in to the slot''s server, with the password the walkthrough database was seeded with' {
        $s = Get-StreamSchedulerStart -Stream (New-Stream) -Scheduler 'C:\x\scheduler\knottyyoga_helper.exe'
        $s.ArgList | Should Be @('--server_url=http://127.0.0.1:18180')
        $s.Env['SCHEDULER_SERVICE_ACCOUNT_PASSWORD'] | Should Be @(Get-WalkthroughDatabaseStep -Stream (New-Stream) -DatabaseHelper $helper)[2].Env['SCHEDULER_SERVICE_ACCOUNT_PASSWORD']
        $s.Env['HONUWARE_DB_NAME'] | Should Be 'stream_ky_a'
    }
    It 'lets a program warn on stderr under Stop, and fails it only on its exit code' {
        $ErrorActionPreference = 'Stop'
        try {
            { Invoke-WithEnvironment -Exe 'cmd' -ArgList @('/c', 'echo warning 1>&2') } | Should Not Throw
            { Invoke-WithEnvironment -Exe 'cmd' -ArgList @('/c', 'exit 3') } | Should Throw 'failed (3)'
        } finally { $ErrorActionPreference = 'Continue' }
    }
    It 'runs a program with the stream''s environment and puts the old one back' {
        $env:WALKTHROUGH_TEST_VALUE = 'before'
        $out = Invoke-WithEnvironment -Exe 'cmd' -ArgList @('/c', 'echo %WALKTHROUGH_TEST_VALUE%') -Env ([ordered]@{ WALKTHROUGH_TEST_VALUE = 'during' })
        ($out -join '').Trim() | Should Be 'during'
        $env:WALKTHROUGH_TEST_VALUE | Should Be 'before'
        Remove-Item env:WALKTHROUGH_TEST_VALUE
    }
}
