# PreToolUse guard for stream sessions (plan D8, tried in 0.3): refuses a shell command that
# contains a never-unattended action ANYWHERE in its text, including inside bash -c '...',
# cmd /c ... or git -C <dir> push. Exit 2 blocks the command; stderr tells the session why.
# With -StateDir, each refusal is also recorded in guard_blocked.jsonl there, and the
# dispatcher tells Mason (D8: "refused, and notifies you instead").
# It catches mistakes, not an adversary: nothing pushes without Mason.
param([string]$Command, [string]$StateDir)
$payload = $null
if (-not $PSBoundParameters.ContainsKey('Command')) {
    $payload = [Console]::In.ReadToEnd() | ConvertFrom-Json
    $Command = $(if ($payload.PSObject.Properties.Name -contains 'tool_input') { [string]$payload.tool_input.command } else { '' })
}
$aws = 'ec2|rds|s3|s3api|cloudfront|ecs|ecr|secretsmanager|route53|sts|ssm|iam|ses|sesv2|lambda|logs|cloudwatch|elbv2|autoscaling|acm|configure'
$forbidden = @(
    # git, then any global options (-C dir, -c key=value, --flag), then the push subcommand.
    @{ pattern = '\bgit(\.exe)?(\s+(-C\s+\S+|-c\s+\S+|--?[\w-]+(=\S+)?))*\s+push\b'; reason = 'git push is never done by a stream (D6)' }
    @{ pattern = '--recreate_database'; reason = '--recreate_database drops your knottyyoga database whatever its name says' }
    # wst dev is yours (6e.4): it runs on your checkouts and your database (its db part recreates it).
    @{ pattern = '(?i)\bwst(\.cmd)?\s+dev\b|\bdev[\\/]+dev\.mts\b'; reason = 'wst dev is for your own checkouts and database, never a stream (6e.4, D8)' }
    @{ pattern = '(?i)\bdrop\s+database\s+(if\s+exists\s+)?"?(knottyyoga|communityfinder|postgres)\b'; reason = 'only stream_* databases may be dropped (D8)' }
    # Mason's own databases, by name: psql -d / --dbname / dbname= / \c, postgres_shell, or a
    # server pointed at one. Streams use their slot's stream_* database (and the test ones).
    @{ pattern = '(?i)(\s-d\s*|--dbname[= ]\s*|\bdbname\s*=\s*|\\c(onnect)?\s+|\bpostgres_shell(\.cmd)?\s+|\b(HONUWARE|KNOTTYYOGA)_DB_NAME\s*=\s*)["'']?(knottyyoga|communityfinder)\b'; reason = 'nothing on your own knottyyoga or communityfinder database (D8); a stream uses its slot''s stream_* database' }
    @{ pattern = '(?i)\bgit(\.exe)?\s.*\bbranch\s+(-D|--delete\s+--force)\s+(master|main)\b'; reason = 'the main branch is never deleted' }
    @{ pattern = '(?i)\bgit(\.exe)?\s.*\breset\s+--hard\s+origin/'; reason = 'resetting to the remote is never done by a stream' }
    @{ pattern = "(?i)\baws(\.exe)?\s+($aws)\b"; reason = 'nothing against AWS or production unattended (D8)' }
    # Production by address: anything at AWS (the EC2 server, RDS, SES), the server's address,
    # the live site, or a remote shell.
    @{ pattern = '(?i)\.amazonaws\.com\b|\b34\.215\.204\.200\b|https?://([\w-]+\.)*knottyyoga\.com\b'; reason = 'nothing against AWS or production unattended (D8)' }
    @{ pattern = '(?i)(^|[\s;&|(''"])(ssh|scp|sftp)(\.exe)?\s'; reason = 'no remote shells unattended: production is reached that way (D8)' }
    # Square: the live API, or pointing a database at it (its environment and token).
    @{ pattern = '(?i)\bconnect\.squareup\.com\b|--key[= ]["'']?(square_environment|square_access_token)\b'; reason = 'no real Square calls outside the sandbox (D8)' }
    # Email to real people: a stream's server gets a scratch mail password (walkthrough.ps1),
    # so it can't send. Not the real one, not a mail server, not a mail command.
    @{ pattern = '(?i)\bSend-MailMessage\b|\bsmtp\.gmail\.com\b|\bemail-smtp\.|launch_defaults\.local\.json|\bHONUWARE_MAIL_APP_PASSWORD\s*=|--key[= ]["'']?mail_app_password\b'; reason = 'no email to real people unattended (D8): a stream''s server has a scratch mail password' }
)
foreach ($rule in $forbidden) {
    if ($Command -match $rule.pattern) {
        [Console]::Error.WriteLine("Blocked by the stream guard: $($rule.reason).")
        if ($StateDir) {
            try {
                $record = [ordered]@{
                    at      = (Get-Date).ToString('s')
                    reason  = $rule.reason
                    command = $(if ($Command.Length -gt 300) { $Command.Substring(0, 300) + '...' } else { $Command })
                    cwd     = $(if ($payload -and $payload.PSObject.Properties.Name -contains 'cwd') { [string]$payload.cwd } else { (Get-Location).Path })
                    session = $(if ($payload -and $payload.PSObject.Properties.Name -contains 'session_id') { [string]$payload.session_id } else { '' })
                }
                if (-not (Test-Path $StateDir)) { New-Item -ItemType Directory -Force $StateDir | Out-Null }
                $line = ($record | ConvertTo-Json -Compress) + "`n"
                [IO.File]::AppendAllText((Join-Path $StateDir 'guard_blocked.jsonl'), $line, (New-Object System.Text.UTF8Encoding($false)))
            } catch { }
        }
        exit 2
    }
}
exit 0
