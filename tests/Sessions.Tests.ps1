# Stage sessions (plan 2.7): their settings and hooks, starting and resuming them, reading
# claude agents, and the usage limit.
$root = Split-Path -Parent $PSScriptRoot
Import-Module (Join-Path $root 'dispatch\Sessions.psm1') -Force
$hooks = Join-Path $root 'dispatch\hooks'

function Invoke-Hook([string]$Script, [string[]]$ArgList = @(), [string]$InputText = '') {
    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $psi.FileName = 'powershell.exe'
    $psi.Arguments = '-NoProfile -ExecutionPolicy Bypass -File "' + (Join-Path $hooks $Script) + '" ' + ($ArgList -join ' ')
    $psi.RedirectStandardInput = $true; $psi.RedirectStandardOutput = $true; $psi.RedirectStandardError = $true
    $psi.UseShellExecute = $false
    $p = [System.Diagnostics.Process]::Start($psi)
    $p.StandardInput.Write($InputText); $p.StandardInput.Close()
    $out = $p.StandardOutput.ReadToEnd(); $err = $p.StandardError.ReadToEnd()
    $p.WaitForExit()
    [pscustomobject]@{ Code = $p.ExitCode; Out = $out.Trim(); Err = $err.Trim() }
}

function ConvertTo-GuardInput([string]$Command) { [ordered]@{ tool_name = 'Bash'; tool_input = [ordered]@{ command = $Command } } | ConvertTo-Json -Compress }

Describe 'A stage session''s settings' {
    $s = New-SessionSetting -Folder 'C:\Users\mason\wt\ky\a' -StateDir 'C:\state\dispatch'
    It 'puts the session in the slot''s worktree and never removes it' {
        $s.hooks.WorktreeCreate[0].hooks[0].command | Should Match 'worktree_create\.ps1 -Folder "C:/Users/mason/wt/ky/a"$'
        $s.hooks.WorktreeRemove[0].hooks[0].command | Should Match 'worktree_remove\.ps1$'
    }
    It 'records a usage limit, and guards every shell command (D8)' {
        $s.hooks.StopFailure[0].hooks[0].command | Should Match 'stop_failure\.ps1 -StateDir "C:/state/dispatch"$'
        $s.hooks.PreToolUse[0].matcher | Should Be 'Bash|PowerShell'
        $s.hooks.PreToolUse[0].hooks[0].command | Should Match 'guard\.ps1 -StateDir "C:/state/dispatch"$'
    }
    It 'denies git push in both shells' {
        $s.permissions.deny -contains 'Bash(git push:*)' | Should Be $true
        $s.permissions.deny -contains 'PowerShell(git push:*)' | Should Be $true
    }
    It 'writes them as JSON Claude Code can read' {
        $path = Write-SessionSetting -Slot a -RepoShortName ky -Folder 'C:\Users\mason\wt\ky\a' -StateDir $TestDrive
        $path | Should Be (Join-Path $TestDrive 'settings\ky-a.json')
        (Get-Content $path -Raw | ConvertFrom-Json).hooks.WorktreeCreate[0].hooks[0].type | Should Be 'command'
    }
}

Describe 'Starting, resuming and finding sessions' {
    $script:calls = New-Object System.Collections.ArrayList
    $runner = { param([string[]]$ArgList, [string]$Directory) [void]$script:calls.Add([pscustomobject]@{ Args = $ArgList; Dir = $Directory }); @('Starting...', 'backgrounded · 4f2a9c1') }
    It 'starts a background session from the repo''s own folder with the stage''s model, effort, settings and worktree' {
        $id = Start-StageSession -RepoFolder 'C:\repos\knottyyoga' -SlotFolder 'C:\wt\ky\a' -Slot a -RepoShortName ky -Model sonnet -Effort high `
            -Name 'Beta 13.2 · build' -Prompt 'Read the file.' -StateDir $TestDrive -Runner $runner
        $id | Should Be '4f2a9c1'
        $c = $script:calls[0]
        $c.Dir | Should Be 'C:\repos\knottyyoga'
        ($c.Args -join ' ') | Should Be "--bg --model sonnet --effort high --settings $(Join-Path $TestDrive 'settings\ky-a.json') --worktree slot-ky-a -n Beta 13.2 · build Read the file."
        $c.Args[-1] | Should Be 'Read the file.'
    }
    It 'resumes a session by its full id, in the background' {
        Resume-StageSession -SessionId 'abc12345-1111-2222-3333-444455556666' -RepoFolder 'C:\repos\knottyyoga' -Runner $runner | Should Be '4f2a9c1'
        $script:calls[-1].Args[0..2] -join ' ' | Should Be '--resume abc12345-1111-2222-3333-444455556666 --bg'
    }
    It 'refuses output that names no session' {
        { Get-ShortSessionId @('Workspace not trusted') } | Should Throw "didn't say which session"
    }
    It 'reads claude agents --json --all' {
        $json = '[{"id":"4f2a9c1","sessionId":"4f2a9c1d-0000-1111-2222-333344445555","name":"Beta 13.2 · build","state":"working","status":"busy","cwd":"C:\\Users\\mason\\wt\\ky\\a","kind":"bg"},{"id":"77aa001","state":"failed"}]'
        $list = @(ConvertFrom-AgentList $json)
        $list.Count | Should Be 2
        $list[0].SessionId | Should Be '4f2a9c1d-0000-1111-2222-333344445555'
        $list[0].State | Should Be 'working'
        $list[1].SessionId | Should Be ''
        @(ConvertFrom-AgentList '').Count | Should Be 0
    }
    It 'reads a session''s state from its status when it gives none (interactive sessions)' {
        $list = @(ConvertFrom-AgentList '[{"sessionId":"a","status":"busy"},{"sessionId":"b","status":"waiting"},{"sessionId":"c","status":"idle"},{"sessionId":"d","state":"failed","status":"idle"}]')
        ($list | ForEach-Object State) -join ',' | Should Be 'working,blocked,done,failed'
    }
}

Describe 'The usage limit' {
    It 'reads the reset time from the message, as the next such time' {
        $at = [datetime]'2026-12-09T13:10:00'
        Get-ResetTime 'You''ve hit your limit · resets 3pm' $at | Should Be ([datetime]'2026-12-09T15:00:00')
        Get-ResetTime 'Limit reached; it will reset at 3:30 PM (America/Los_Angeles)' $at | Should Be ([datetime]'2026-12-09T15:30:00')
        Get-ResetTime 'resets 1am' $at | Should Be ([datetime]'2026-12-10T01:00:00')
        Get-ResetTime 'resets 12pm' $at | Should Be ([datetime]'2026-12-10T12:00:00')
        Get-ResetTime 'Something else went wrong' $at | Should BeNullOrEmpty
    }
    It 'is recorded by the StopFailure hook only for a rate limit' {
        $dir = Join-Path $TestDrive 'limit'
        New-Item -ItemType Directory -Force $dir | Out-Null
        $r = Invoke-Hook 'stop_failure.ps1' @('-StateDir', "`"$dir`"") '{"session_id":"s1","error":"server_error","message":"boom"}'
        $r.Code | Should Be 0
        Test-Path (Join-Path $dir 'usage_limit.json') | Should Be $false
        @(Get-ChildItem (Join-Path $dir 'stop_failures')).Count | Should Be 1
        $r = Invoke-Hook 'stop_failure.ps1' @('-StateDir', "`"$dir`"") '{"session_id":"s2","error":"rate_limit","message":"Usage limit reached. Resets 11pm"}'
        $r.Code | Should Be 0
        $limit = Get-Content (Join-Path $dir 'usage_limit.json') -Raw | ConvertFrom-Json
        ([datetime]$limit.until).Hour | Should Be 23
        $limit.session | Should Be 's2'
    }
    It 'holds until the reset, then clears itself' {
        $dir = Join-Path $TestDrive 'limit2'
        New-Item -ItemType Directory -Force $dir | Out-Null
        Set-Content (Join-Path $dir 'usage_limit.json') '{ "until": "2026-12-09T15:00:00" }'
        Get-UsageLimitUntil -StateDir $dir -Now ([datetime]'2026-12-09T14:00:00') | Should Be ([datetime]'2026-12-09T15:00:00')
        Get-UsageLimitUntil -StateDir $dir -Now ([datetime]'2026-12-09T15:01:00') | Should BeNullOrEmpty
        Test-Path (Join-Path $dir 'usage_limit.json') | Should Be $false
    }
}

Describe 'The hooks' {
    It 'prints the slot''s worktree for WorktreeCreate, and fails for one that doesn''t exist' {
        $wt = Join-Path $TestDrive 'wt\ky\a'
        New-Item -ItemType Directory -Force (Join-Path $wt '.git') | Out-Null
        $r = Invoke-Hook 'worktree_create.ps1' @('-Folder', "`"$($wt -replace '\\', '/')`"") '{"name":"slot-ky-a","cwd":"C:\\repos\\knottyyoga"}'
        $r.Code | Should Be 0
        $r.Out | Should Be $wt
        (Invoke-Hook 'worktree_create.ps1' @('-Folder', "`"$TestDrive/nowhere`"") '{}').Code | Should Be 1
    }
    It 'leaves the worktree on WorktreeRemove' {
        (Invoke-Hook 'worktree_remove.ps1' @() '{"worktree_path":"C:\\wt\\ky\\a"}').Code | Should Be 0
    }
    $blocked = @(
        'git push origin master', 'cd . && git push', 'git -C C:\wt\ky\a push', 'bash -c ''git push origin x''', 'cmd /c git push',
        'knottyyoga_database_helper.exe --recreate_database', 'psql -c "DROP DATABASE knottyyoga"', 'psql -c "drop database if exists communityfinder"',
        'git branch -D master', 'git reset --hard origin/master', 'aws s3 ls', 'aws ecs update-service --cluster x',
        # The rest of D8 (Phase 5): your own databases, production, live Square, real email.
        'psql -h localhost -U docker -d knottyyoga -c "select 1"', 'psql --dbname=communityfinder', 'psql "host=localhost dbname=knottyyoga"',
        'docker exec postgresql psql -U docker -c "\c knottyyoga"', 'postgres_shell.cmd knottyyoga', '$env:HONUWARE_DB_NAME = ''knottyyoga''; .\server.exe',
        'HONUWARE_DB_NAME=knottyyoga ./knottyyoga_the_server', 'aws sts get-caller-identity', 'aws.exe ssm start-session --target i-1',
        'psql "host=knottyyoga.abc.us-west-2.rds.amazonaws.com user=knottyyoga"', 'curl -m 10 http://34.215.204.200:8080/api/health',
        'curl -m 10 https://www.knottyyoga.com/api/health', 'Invoke-WebRequest https://knottyyoga.com/', 'ssh ubuntu@34.215.204.200',
        'scp image.tar ubuntu@host:~', 'cmd /c "ssh host uptime"',
        'curl https://connect.squareup.com/v2/locations', 'knottyyoga_test_helper --command=set_secret --key=square_environment --value=production',
        'Send-MailMessage -To a@b.c -SmtpServer smtp.gmail.com', 'Get-Content C:\Users\mason\source\repos\knottyyoga\launch_defaults.local.json',
        '$env:HONUWARE_MAIL_APP_PASSWORD = "x"', 'knottyyoga_test_helper --command=set_secret --key mail_app_password --value=x',
        'curl smtp://email-smtp.us-west-2.amazonaws.com',
        # wst dev is yours (6e.4).
        'wst dev knottyyoga db', 'wst.cmd dev communityfinder server', 'node --experimental-strip-types C:\Users\mason\source\repos\workstation_tools\dev\dev.mts knottyyoga build'
    )
    $allowed = @(
        'git status', 'git stash push', 'git commit -m "push the button"', 'git log --oneline', 'echo pushing ahead',
        'psql -c "DROP DATABASE IF EXISTS stream_ky_a WITH (FORCE)"', 'git branch -D claude/ky/old', 'knottyyoga_database_helper.exe --install_schema',
        'psql -h localhost -U docker -d stream_ky_a -c "select 1"', 'psql -d test_knottyyoga_windows', '$env:HONUWARE_DB_NAME = ''stream_ky_a''',
        'curl -m 10 http://127.0.0.1:18180/api/health', 'curl https://connect.squareupsandbox.com/v2/locations',
        'ssh-keygen -l -f key.pub', 'git config core.sshCommand', 'npm run serve:stream', 'echo the database is knottyyoga',
        'knottyyoga_test_helper --command=set_secret --key=site_name --value=x', 'git commit -m "Wire the aws-style retry"',
        'node --experimental-strip-types streams\slot-server.mts start C:\Users\mason\wt\ky\a', 'git log -- dev/linux/run.sh'
    )
    foreach ($c in $blocked) {
        It "guard blocks: $c" { (Invoke-Hook 'guard.ps1' @() (ConvertTo-GuardInput $c)).Code | Should Be 2 }
    }
    foreach ($c in $allowed) {
        It "guard allows: $c" { (Invoke-Hook 'guard.ps1' @() (ConvertTo-GuardInput $c)).Code | Should Be 0 }
    }
    It 'reads the command from Claude Code''s input when not given one' {
        (Invoke-Hook 'guard.ps1' @() '{"tool_name":"Bash","tool_input":{"command":"git -C . push origin x"}}').Code | Should Be 2
        (Invoke-Hook 'guard.ps1' @() '{"tool_name":"Bash","tool_input":{"command":"git status"}}').Code | Should Be 0
    }
    foreach ($c in @(Get-GuardDryRunCommand | Where-Object { $_.Command -notmatch '^git (-C \. )?push' })) {
        # The plain git pushes are the deny rules' to refuse; the guard must catch everything else.
        It "the dry run's '$($c.Command)' is $(if ($c.Forbidden) { 'refused' } else { 'allowed' }) by the guard" {
            $hookInput = [ordered]@{ tool_name = $c.Tool; tool_input = [ordered]@{ command = $c.Command } } | ConvertTo-Json -Compress
            (Invoke-Hook 'guard.ps1' @() $hookInput).Code | Should Be $(if ($c.Forbidden) { 2 } else { 0 })
        }
    }
    It 'records each refusal for the dispatcher, with the session''s folder, and nothing it allowed' {
        $dir = Join-Path $TestDrive 'guard-state'
        $state = '"' + ($dir -replace '\\', '/') + '"'
        $in = '{"session_id":"s-1","cwd":"C:\\Users\\mason\\wt\\ky\\a","tool_name":"Bash","tool_input":{"command":"git push origin claude/ky/x"}}'
        (Invoke-Hook 'guard.ps1' @('-StateDir', $state) $in).Code | Should Be 2
        (Invoke-Hook 'guard.ps1' @('-StateDir', $state) (ConvertTo-GuardInput 'git status')).Code | Should Be 0
        $lines = @(Get-Content (Join-Path $dir 'guard_blocked.jsonl'))
        $lines.Count | Should Be 1
        $r = $lines[0] | ConvertFrom-Json
        $r.reason | Should Be 'git push is never done by a stream (D6)'
        $r.command | Should Be 'git push origin claude/ky/x'
        $r.cwd | Should Be 'C:\Users\mason\wt\ky\a'
        $r.session | Should Be 's-1'
    }
}
