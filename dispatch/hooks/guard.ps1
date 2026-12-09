# PreToolUse guard for stream sessions (plan D8, tried in 0.3): refuses a shell command that
# contains a never-unattended action ANYWHERE in its text, including inside bash -c '...',
# cmd /c ... or git -C <dir> push. Exit 2 blocks the command; stderr tells the session why.
# It catches mistakes, not an adversary: nothing pushes without Mason.
param([string]$Command)
if (-not $PSBoundParameters.ContainsKey('Command')) {
    $payload = [Console]::In.ReadToEnd() | ConvertFrom-Json
    $Command = $(if ($payload.PSObject.Properties.Name -contains 'tool_input') { [string]$payload.tool_input.command } else { '' })
}
$forbidden = @(
    # git, then any global options (-C dir, -c key=value, --flag), then the push subcommand.
    @{ pattern = '\bgit(\.exe)?(\s+(-C\s+\S+|-c\s+\S+|--?[\w-]+(=\S+)?))*\s+push\b'; reason = 'git push is never done by a stream (D6)' }
    @{ pattern = '--recreate_database'; reason = '--recreate_database drops your knottyyoga database whatever its name says' }
    @{ pattern = '(?i)\bdrop\s+database\s+(if\s+exists\s+)?"?(knottyyoga|communityfinder|postgres)\b'; reason = 'only stream_* databases may be dropped (D8)' }
    @{ pattern = '(?i)\bgit(\.exe)?\s.*\bbranch\s+(-D|--delete\s+--force)\s+(master|main)\b'; reason = 'the main branch is never deleted' }
    @{ pattern = '(?i)\bgit(\.exe)?\s.*\breset\s+--hard\s+origin/'; reason = 'resetting to the remote is never done by a stream' }
    @{ pattern = '(?i)\baws\s+(ec2|rds|s3|cloudfront|ecs|secretsmanager|route53)\b'; reason = 'nothing against AWS or production unattended (D8)' }
)
foreach ($rule in $forbidden) {
    if ($Command -match $rule.pattern) {
        [Console]::Error.WriteLine("Blocked by the stream guard: $($rule.reason).")
        exit 2
    }
}
exit 0
