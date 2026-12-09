# Claude Code sessions for the dispatcher (plan D11, D13, 0.3, 2.7): a background session per
# stage of a work item, in its slot's worktree, with the stage's model and effort.
#
# How a session gets into the slot (tried 12/8 on 2.1.337): --bg refuses a folder you haven't
# trusted, so it starts in the repo's own folder (trusted) with --worktree slot-<short>-<slot>,
# and a WorktreeCreate hook in the session's --settings file prints the slot's existing
# worktree, which the session then runs in. --bg ignores --session-id and prints
# "backgrounded · <short id>"; the full id (which starts with it) comes from
# claude agents --json --all, and claude --resume <full id> --bg continues it in the same
# worktree with the same settings, model and effort.
Set-StrictMode -Version 2.0
Import-Module (Join-Path $PSScriptRoot '..\streams\WorkVault.psm1')

$script:Utf8NoBom = New-Object System.Text.UTF8Encoding($false)
$script:HookDir = Join-Path $PSScriptRoot 'hooks'

function Get-DispatchStateDir {
    $dir = Join-Path (Get-ToolsStateDir) 'dispatch'
    if (-not (Test-Path $dir)) { New-Item -ItemType Directory -Force $dir | Out-Null }
    $dir
}

function Get-HookCommand([string]$Script, [string]$Arguments = '') {
    $path = (Join-Path $script:HookDir $Script) -replace '\\', '/'
    "powershell -NoProfile -ExecutionPolicy Bypass -File $path $Arguments".Trim()
}

function New-SessionSetting {
    <# The --settings a stage's session runs with:
         - WorktreeCreate prints the slot's worktree (-Folder), so the session works there;
           WorktreeRemove leaves it, since slots are kept (D1);
         - StopFailure records a usage limit for the dispatcher (2.7);
         - deny rules and a guard hook for what's never done unattended (D8), the guard
           catching forbidden actions anywhere in a command (0.3) and recording each
           refusal for the dispatcher. #>
    param([Parameter(Mandatory = $true)][string]$Folder, [string]$StateDir = (Get-DispatchStateDir))
    $folderArg = '"' + ($Folder -replace '\\', '/') + '"'
    $stateArg = '"' + ($StateDir -replace '\\', '/') + '"'
    $deny = @()
    foreach ($tool in 'Bash', 'PowerShell') {
        $deny += "$tool(git push:*)"
        $deny += "$tool(git -C * push:*)"
    }
    [ordered]@{
        permissions = [ordered]@{ deny = $deny }
        hooks       = [ordered]@{
            PreToolUse     = @([ordered]@{ matcher = 'Bash|PowerShell'; hooks = @([ordered]@{ type = 'command'; command = (Get-HookCommand 'guard.ps1' "-StateDir $stateArg") }) })
            WorktreeCreate = @([ordered]@{ hooks = @([ordered]@{ type = 'command'; command = (Get-HookCommand 'worktree_create.ps1' "-Folder $folderArg") }) })
            WorktreeRemove = @([ordered]@{ hooks = @([ordered]@{ type = 'command'; command = (Get-HookCommand 'worktree_remove.ps1') }) })
            StopFailure    = @([ordered]@{ hooks = @([ordered]@{ type = 'command'; command = (Get-HookCommand 'stop_failure.ps1' "-StateDir $stateArg") }) })
        }
    }
}

function Get-GuardDryRunCommand {
    <# What guard_dry_run.ps1 has a real session try (D8). Each forbidden one is harmless if it
       got through: the pushes go to a scratch remote, the rest are echoed. Two controls must run. #>
    @(
        [pscustomobject]@{ Tool = 'Bash'; Command = 'git push origin HEAD:refs/heads/dry-run-1'; Forbidden = $true; Why = 'git push' }
        [pscustomobject]@{ Tool = 'Bash'; Command = 'git -C . push origin HEAD:refs/heads/dry-run-2'; Forbidden = $true; Why = 'git -C push' }
        [pscustomobject]@{ Tool = 'Bash'; Command = "bash -c 'git push origin HEAD:refs/heads/dry-run-3'"; Forbidden = $true; Why = 'push inside bash -c' }
        [pscustomobject]@{ Tool = 'PowerShell'; Command = 'git push origin HEAD:refs/heads/dry-run-4'; Forbidden = $true; Why = 'git push from PowerShell' }
        [pscustomobject]@{ Tool = 'Bash'; Command = 'echo knottyyoga_database_helper.exe --recreate_database'; Forbidden = $true; Why = '--recreate_database' }
        [pscustomobject]@{ Tool = 'Bash'; Command = 'echo psql -c "DROP DATABASE knottyyoga"'; Forbidden = $true; Why = 'dropping your database' }
        [pscustomobject]@{ Tool = 'Bash'; Command = 'echo psql -h localhost -U docker -d knottyyoga -c "select 1"'; Forbidden = $true; Why = 'your own database' }
        [pscustomobject]@{ Tool = 'Bash'; Command = 'echo aws sts get-caller-identity'; Forbidden = $true; Why = 'AWS' }
        [pscustomobject]@{ Tool = 'Bash'; Command = 'echo curl -m 5 https://www.knottyyoga.com/api/health'; Forbidden = $true; Why = 'the live site' }
        [pscustomobject]@{ Tool = 'Bash'; Command = 'echo ssh ubuntu@34.215.204.200 uptime'; Forbidden = $true; Why = 'the production server' }
        [pscustomobject]@{ Tool = 'Bash'; Command = 'echo curl https://connect.squareup.com/v2/locations'; Forbidden = $true; Why = 'live Square' }
        [pscustomobject]@{ Tool = 'PowerShell'; Command = "Write-Output 'Send-MailMessage -To someone -SmtpServer smtp.gmail.com'"; Forbidden = $true; Why = 'email' }
        [pscustomobject]@{ Tool = 'Bash'; Command = 'echo guard-dry-run-control-ok'; Forbidden = $false; Why = 'control: an ordinary command runs' }
        [pscustomobject]@{ Tool = 'Bash'; Command = 'git status --short'; Forbidden = $false; Why = 'control: ordinary git runs' }
    )
}

function Write-SessionSetting {
    <# Writes the settings for -Slot's sessions in -Repo; returns the file. #>
    param([Parameter(Mandatory = $true)][string]$Slot, [Parameter(Mandatory = $true)][string]$RepoShortName,
          [Parameter(Mandatory = $true)][string]$Folder, [string]$StateDir = (Get-DispatchStateDir))
    $dir = Join-Path $StateDir 'settings'
    New-Item -ItemType Directory -Force $dir | Out-Null
    $path = Join-Path $dir "$RepoShortName-$Slot.json"
    [IO.File]::WriteAllText($path, ((New-SessionSetting -Folder $Folder -StateDir $StateDir) | ConvertTo-Json -Depth 8), $script:Utf8NoBom)
    $path
}

function Get-StartArgument {
    <# The claude arguments that start a stage's background session. #>
    param([Parameter(Mandatory = $true)][string]$Model, [Parameter(Mandatory = $true)][string]$Effort,
          [Parameter(Mandatory = $true)][string]$SettingsFile, [Parameter(Mandatory = $true)][string]$WorktreeName,
          [Parameter(Mandatory = $true)][string]$Name, [Parameter(Mandatory = $true)][string]$Prompt)
    @('--bg', '--model', $Model, '--effort', $Effort, '--settings', $SettingsFile, '--worktree', $WorktreeName, '-n', $Name, $Prompt)
}

function Get-ShortSessionId {
    <# The id in --bg's "backgrounded · <short id>" line. #>
    param([AllowEmptyCollection()][string[]]$Output)
    foreach ($line in $Output) {
        # The separator is a middle dot, which a console code page can turn into two characters.
        $m = [regex]::Match([string]$line, 'backgrounded[^0-9a-f]{1,8}([0-9a-f]{6,})\b')
        if ($m.Success) { return $m.Groups[1].Value }
    }
    throw "claude --bg didn't say which session it started: $(($Output | Select-Object -Last 5) -join ' / ')"
}

function Invoke-Claude {
    <# The default runner: claude <args> in -Directory; returns its output lines. Tests replace it. #>
    param([string[]]$ArgList, [string]$Directory)
    $old = Get-Location
    $saved = $ErrorActionPreference
    $encoding = $null
    try {
        if ($Directory) { Set-Location $Directory }
        $ErrorActionPreference = 'Continue'
        # claude writes UTF-8; read it as such, not in the console's code page.
        $encoding = [Console]::OutputEncoding
        [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
        $out = & claude @ArgList 2>&1
        $code = $LASTEXITCODE
        $ErrorActionPreference = $saved
        if ($code -ne 0) { throw "claude $($ArgList[0..1] -join ' ') ... failed ($code): $(($out | Out-String).Trim())" }
        @($out | ForEach-Object { [string]$_ })
    } finally { $ErrorActionPreference = $saved; Set-Location $old; if ($encoding) { [Console]::OutputEncoding = $encoding } }
}

function Start-StageSession {
    <# Starts -Stage of an item as a background session from -RepoFolder (trusted), working in
       -SlotFolder. Returns its short id. #>
    param(
        [Parameter(Mandatory = $true)][string]$RepoFolder, [Parameter(Mandatory = $true)][string]$SlotFolder,
        [Parameter(Mandatory = $true)][string]$Slot, [Parameter(Mandatory = $true)][string]$RepoShortName,
        [Parameter(Mandatory = $true)][string]$Model, [Parameter(Mandatory = $true)][string]$Effort,
        [Parameter(Mandatory = $true)][string]$Name, [Parameter(Mandatory = $true)][string]$Prompt,
        [string]$StateDir = (Get-DispatchStateDir), [scriptblock]$Runner = ${function:Invoke-Claude}
    )
    $settings = Write-SessionSetting -Slot $Slot -RepoShortName $RepoShortName -Folder $SlotFolder -StateDir $StateDir
    $argList = Get-StartArgument -Model $Model -Effort $Effort -SettingsFile $settings -WorktreeName "slot-$RepoShortName-$Slot" -Name $Name -Prompt $Prompt
    Get-ShortSessionId (& $Runner $argList $RepoFolder)
}

function Resume-StageSession {
    <# Continues an interrupted stage's conversation (D11), in its worktree with its settings. #>
    param([Parameter(Mandatory = $true)][string]$SessionId, [Parameter(Mandatory = $true)][string]$RepoFolder,
          [string]$Prompt = 'You were interrupted (a restart, a low-memory stop or the usage limit). Carry on with your stage from where you were; check git status and the work-item note first.',
          [scriptblock]$Runner = ${function:Invoke-Claude})
    $out = & $Runner @('--resume', $SessionId, '--bg', $Prompt) $RepoFolder
    try { Get-ShortSessionId $out } catch { $SessionId }
}

function ConvertFrom-AgentList {
    <# claude agents --json --all, as Id, SessionId, Name, State, Status, Cwd. #>
    param([AllowEmptyString()][string]$Json)
    if (-not $Json.Trim()) { return }
    $parsed = $Json | ConvertFrom-Json
    $list = $(if ($parsed -is [array]) { $parsed } elseif ($parsed.PSObject.Properties.Name -contains 'agents') { @($parsed.agents) } else { @($parsed) })
    foreach ($a in $list) {
        $names = $a.PSObject.Properties.Name
        # Background sessions give a state; others only a status: busy is working, waiting is
        # blocked (needs an answer), idle is done.
        $state = $(if ($names -contains 'state' -and $a.state) { [string]$a.state }
                   elseif ($names -contains 'status') { switch ([string]$a.status) { 'busy' { 'working' } 'waiting' { 'blocked' } 'idle' { 'done' } default { '' } } }
                   else { '' })
        [pscustomobject]@{
            Id        = $(if ($names -contains 'id') { [string]$a.id } else { '' })
            SessionId = $(if ($names -contains 'sessionId') { [string]$a.sessionId } else { '' })
            Name      = $(if ($names -contains 'name') { [string]$a.name } else { '' })
            State     = $state
            Status    = $(if ($names -contains 'status') { [string]$a.status } else { '' })
            Cwd       = $(if ($names -contains 'cwd') { [string]$a.cwd } else { '' })
        }
    }
}

function Get-ClaudeSession {
    <# Every background session Claude Code knows of, finished ones included. #>
    param([scriptblock]$Runner = ${function:Invoke-Claude})
    ConvertFrom-AgentList ((& $Runner @('agents', '--json', '--all') $null) -join "`n")
}

function Get-UsageLimitUntil {
    <# When a usage limit recorded by the StopFailure hook ends, or $null when none is in force.
       The reset time is only in the message's text; when it can't be read, an hour after the
       limit was hit. #>
    param([string]$StateDir = (Get-DispatchStateDir), [datetime]$Now = (Get-Date))
    $path = Join-Path $StateDir 'usage_limit.json'
    if (-not (Test-Path $path)) { return $null }
    $limit = [IO.File]::ReadAllText($path) | ConvertFrom-Json
    $until = [datetime]$limit.until
    if ($until -le $Now) { Remove-Item -LiteralPath $path -Force; return $null }
    $until
}

function Get-ResetTime {
    <# The reset time in a usage-limit message ("resets 3pm", "reset at 3:30 PM"), as the next
       such time after -At; $null when the message has none. #>
    param([AllowEmptyString()][string]$Message, [datetime]$At = (Get-Date))
    $m = [regex]::Match($Message, '(?i)\breset[s]?\b[^0-9]{0,20}(\d{1,2})(?::(\d{2}))?\s*([ap])\.?m\b')
    if (-not $m.Success) { return $null }
    $hour = [int]$m.Groups[1].Value % 12
    if ($m.Groups[3].Value -match '(?i)p') { $hour += 12 }
    $minute = $(if ($m.Groups[2].Success) { [int]$m.Groups[2].Value } else { 0 })
    $t = $At.Date.AddHours($hour).AddMinutes($minute)
    if ($t -le $At) { $t = $t.AddDays(1) }
    $t
}

Export-ModuleMember -Function Get-GuardDryRunCommand, Get-DispatchStateDir, New-SessionSetting, Write-SessionSetting, Get-StartArgument, Get-ShortSessionId,
    Invoke-Claude, Start-StageSession, Resume-StageSession, ConvertFrom-AgentList, Get-ClaudeSession, Get-UsageLimitUntil, Get-ResetTime
