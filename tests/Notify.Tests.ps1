# Notifications (plan D4, Phase 4): quiet hours, the 9 AM summary, decisions noticed once,
# and sending to the desktop and (when set up) your phone.
$root = Split-Path -Parent $PSScriptRoot
Import-Module (Join-Path $root 'dispatch\Notify.psm1') -Force

$script:Sent = New-Object System.Collections.ArrayList
$recordSender = { param([string]$Text) [void]$script:Sent.Add($Text) }
function New-StateDir([string]$Name) { $d = Join-Path $TestDrive $Name; New-Item -ItemType Directory -Force $d | Out-Null; $d }

Describe 'Quiet hours, midnight to 9 AM' {
    It 'is quiet from 12:00 AM to 8:59 AM, and not at 11:59 PM or 9:00 AM' {
        Test-QuietHour ([datetime]'2026-12-08T23:59:00') | Should Be $false
        Test-QuietHour ([datetime]'2026-12-09T00:00:00') | Should Be $true
        Test-QuietHour ([datetime]'2026-12-09T08:59:59') | Should Be $true
        Test-QuietHour ([datetime]'2026-12-09T09:00:00') | Should Be $false
    }
    It 'sends an event at 11:59 PM' {
        $state = New-StateDir 'q1'; $script:Sent.Clear()
        $e = New-DispatchEvent -Kind ready -Item 'Beta 13.2' -Text 'Beta 13.2 is ready for you.'
        Submit-DispatchEvent -Events @($e) -Now ([datetime]'2026-12-08T23:59:00') -StateDir $state -Sender $recordSender | Should Be 'sent: Beta 13.2 is ready for you.'
        @($script:Sent) | Should Be @('Beta 13.2 is ready for you.')
        @(Get-HeldEvent -StateDir $state).Count | Should Be 0
    }
    It 'holds one at 12:00 AM, and sends nothing' {
        $state = New-StateDir 'q2'; $script:Sent.Clear()
        $e = New-DispatchEvent -Kind ready -Item 'Beta 13.2' -Text 'Beta 13.2 is ready for you.'
        Submit-DispatchEvent -Events @($e) -Now ([datetime]'2026-12-09T00:00:00') -StateDir $state -Sender $recordSender | Should Be 'held until 9 AM: Beta 13.2 is ready for you.'
        $script:Sent.Count | Should Be 0
        $held = @(Get-HeldEvent -StateDir $state)
        $held.Count | Should Be 1
        $held[0].Item | Should Be 'Beta 13.2'
        $held[0].Kind | Should Be 'ready'
        $held[0].At | Should Be '2026-12-09T00:00:00'
    }
    It 'sends the night''s summary, then the new event, at 9:00 AM, and forgets the night' {
        $state = New-StateDir 'q3'; $script:Sent.Clear()
        $night = @(
            (New-DispatchEvent -Kind ready -Item 'Beta 13.2' -Text 'Beta 13.2 is ready for you.'),
            (New-DispatchEvent -Kind ready -Item 'Beta 13.3' -Text 'Beta 13.3 is ready for you.'),
            (New-DispatchEvent -Kind decision -Item 'Beta 11.4' -Text 'Beta 11.4: choose between 2 options.'))
        Submit-DispatchEvent -Events $night[0..1] -Now ([datetime]'2026-12-09T01:10:00') -StateDir $state -Sender $recordSender | Out-Null
        Submit-DispatchEvent -Events $night[2] -Now ([datetime]'2026-12-09T04:30:00') -StateDir $state -Sender $recordSender | Out-Null
        $script:Sent.Count | Should Be 0
        $e = New-DispatchEvent -Kind blocked -Item 'Beta 14.1' -Text 'Beta 14.1 is blocked: its base moved.'
        $done = @(Submit-DispatchEvent -Events @($e) -Now ([datetime]'2026-12-09T09:00:00') -StateDir $state -Sender $recordSender)
        @($script:Sent) | Should Be @('Overnight: 2 ready to review, 1 decision waiting. Queue.md has them.', 'Beta 14.1 is blocked: its base moved.')
        $done.Count | Should Be 2
        @(Get-HeldEvent -StateDir $state).Count | Should Be 0
        $script:Sent.Clear()
        Submit-DispatchEvent -Events @() -Now ([datetime]'2026-12-09T09:05:00') -StateDir $state -Sender $recordSender | Out-Null
        $script:Sent.Count | Should Be 0
    }
    It 'sends the summary at the first run after 9 AM, even with nothing new' {
        $state = New-StateDir 'q4'; $script:Sent.Clear()
        Submit-DispatchEvent -Events @(New-DispatchEvent -Kind merged -Item 'A' -Text 'A merged.') -Now ([datetime]'2026-12-09T02:00:00') -StateDir $state -Sender $recordSender | Out-Null
        Submit-DispatchEvent -Events @() -Now ([datetime]'2026-12-09T10:40:00') -StateDir $state -Sender $recordSender | Should Be 'sent: Overnight: 1 merged. Queue.md has them.'
    }
    It 'sends no summary after a quiet night' {
        $state = New-StateDir 'q5'; $script:Sent.Clear()
        Submit-DispatchEvent -Events @() -Now ([datetime]'2026-12-09T03:00:00') -StateDir $state -Sender $recordSender | Out-Null
        Submit-DispatchEvent -Events @() -Now ([datetime]'2026-12-09T09:00:00') -StateDir $state -Sender $recordSender | Out-Null
        $script:Sent.Count | Should Be 0
    }
}

Describe 'The 9 AM summary''s wording' {
    It 'counts each kind, singular and plural, in a fixed order' {
        $held = @(
            [pscustomobject]@{ Kind = 'other' }, [pscustomobject]@{ Kind = 'blocked' }, [pscustomobject]@{ Kind = 'decision' },
            [pscustomobject]@{ Kind = 'decision' }, [pscustomobject]@{ Kind = 'ready' }, [pscustomobject]@{ Kind = 'other' })
        Get-NightSummary -Held $held | Should Be 'Overnight: 1 ready to review, 2 decisions waiting, 1 blocked, 2 other changes. Queue.md has them.'
        Get-NightSummary -Held @() | Should BeNullOrEmpty
        Get-NightSummary -Held $null | Should BeNullOrEmpty
    }
    It 'fits a phone notification' {
        $held = foreach ($k in 'ready', 'decision', 'blocked', 'merged', 'other') { 1..12 | ForEach-Object { [pscustomobject]@{ Kind = $k } } }
        (Get-NightSummary -Held $held).Length | Should BeLessThan 200
    }
}

Describe 'Queue.md''s overnight lines' {
    It 'lists what''s held, with the time, and nothing when nothing is' {
        $held = @([pscustomobject]@{ At = '2026-12-09T02:14:00'; Kind = 'ready'; Item = 'B'; Text = 'B is ready for you.' })
        (@(Get-HeldQueueLines -Held $held) -join '|') | Should Be '|**Overnight, for the 9 AM summary:**|- 2:14 AM: B is ready for you.'
        @(Get-HeldQueueLines -Held @()).Count | Should Be 0
        @(Get-HeldQueueLines -Held $null).Count | Should Be 0
        @(Get-HeldQueueLines -Held (Get-HeldEvent -StateDir (New-StateDir 'empty'))).Count | Should Be 0   # what the dispatcher passes when nothing is held
    }
}

Describe 'Decisions, noticed once' {
    $state = New-StateDir 'd'
    $waiting = [pscustomobject]@{ Name = 'Beta 11.4'; Status = 'waiting-decision' }
    $busy = [pscustomobject]@{ Name = 'Beta 11.5'; Status = 'active' }
    $open = [pscustomobject]@{ Name = 'Beta 11.4 where Book goes'; Options = @('A', 'B'); Chosen = '' }
    It 'notices a work item waiting on you and an open comparison, naming them' {
        $e = @(Get-DecisionEvent -Items @($waiting, $busy) -Comparisons @($open) -StateDir $state)
        @($e | ForEach-Object Text) | Should Be @(
            'Beta 11.4 needs a decision only you can make (its note''s Decision needed).',
            'Beta 11.4 where Book goes: choose between 2 options.')
        @($e | ForEach-Object Kind | Sort-Object -Unique) | Should Be @('decision')
    }
    It 'doesn''t tell you again on the next run' {
        @(Get-DecisionEvent -Items @($waiting, $busy) -Comparisons @($open) -StateDir $state).Count | Should Be 0
    }
    It 'takes empty lists as they arrive from a run with nothing in them' {
        @(Get-DecisionEvent -Items $null -Comparisons $null -StateDir (New-StateDir 'd-empty')).Count | Should Be 0
    }
    It 'forgets a decision once made, so one raised again tells you again' {
        $chosen = [pscustomobject]@{ Name = 'Beta 11.4 where Book goes'; Options = @('A', 'B'); Chosen = 'A' }
        @(Get-DecisionEvent -Items @($busy) -Comparisons @($chosen) -StateDir $state).Count | Should Be 0
        @(Get-DecisionEvent -Items @($waiting) -Comparisons @($chosen) -StateDir $state | ForEach-Object Item) | Should Be @('Beta 11.4')
    }
}

Describe 'What the stream guard refused (D8)' {
    function Add-Refusal([string]$State, [string]$Cwd, [string]$Reason, [string]$Command = 'git push') {
        $line = ([ordered]@{ at = '2026-12-09T10:00:00'; reason = $Reason; command = $Command; cwd = $Cwd; session = 's' } | ConvertTo-Json -Compress) + "`n"
        [IO.File]::AppendAllText((Join-Path $State 'guard_blocked.jsonl'), $line)
    }
    $folders = @{ 'C:\Users\mason\wt\ky\a' = 'Beta 12.4e'; 'C:\Users\mason\wt\ky\b' = 'Beta 12.4f' }
    It 'names the item whose slot the session was in, once per item and reason' {
        $state = New-StateDir 'g1'
        Add-Refusal $state 'C:\Users\mason\wt\ky\a' 'git push is never done by a stream (D6)'
        Add-Refusal $state 'C:/Users/mason/wt/ky/a/ui' 'git push is never done by a stream (D6)'
        Add-Refusal $state 'C:\Users\mason\wt\ky\b' 'no real Square calls outside the sandbox (D8)'
        $e = @(Get-GuardEvent -StateDir $state -Folders $folders)
        $e.Count | Should Be 2
        $e[0].Item | Should Be 'Beta 12.4e'
        $e[0].Text | Should Be 'Beta 12.4e: the stream guard refused 2 commands (git push is never done by a stream (D6)).'
        $e[1].Text | Should Be 'Beta 12.4f: the stream guard refused a command (no real Square calls outside the sandbox (D8)).'
    }
    It 'tells each refusal once, keeping it in the history' {
        $state = New-StateDir 'g2'
        Add-Refusal $state 'C:\Users\mason\wt\ky\a' 'r'
        @(Get-GuardEvent -StateDir $state -Folders $folders).Count | Should Be 1
        @(Get-GuardEvent -StateDir $state -Folders $folders).Count | Should Be 0
        @(Get-Content (Join-Path $state 'guard_history.jsonl')).Count | Should Be 1
    }
    It 'says where a session outside any slot was, and doesn''t mistake wt\ky\ab for wt\ky\a' {
        $state = New-StateDir 'g3'
        Add-Refusal $state 'C:\Users\mason\wt\ky\ab' 'r'
        (@(Get-GuardEvent -StateDir $state -Folders $folders))[0].Text | Should Be 'A session in C:\Users\mason\wt\ky\ab: the stream guard refused a command (r).'
    }
    It 'picks up what a stopped run left half-read, and nothing when there''s nothing' {
        $state = New-StateDir 'g4'
        [IO.File]::WriteAllText((Join-Path $state 'guard_blocked.reading.jsonl'), '{"reason":"old","cwd":"C:\\Users\\mason\\wt\\ky\\a"}' + "`n")
        Add-Refusal $state 'C:\Users\mason\wt\ky\b' 'new'
        @(Get-GuardEvent -StateDir $state -Folders $folders | ForEach-Object Item) -join '|' | Should Be 'Beta 12.4e|Beta 12.4f'
        @(Get-GuardEvent -StateDir (New-StateDir 'g5') -Folders $folders).Count | Should Be 0
    }
}

Describe 'Sending' {
    It 'goes to the desktop only, and logs it, when notify.json names no phone' {
        $state = New-StateDir 's1'
        $calls = New-Object System.Collections.ArrayList
        $phone = { param($Url, $Token, $Text) [void]$calls.Add("phone $Text") }.GetNewClosure()
        $desk = { param($Text) [void]$calls.Add("desktop $Text") }.GetNewClosure()
        Send-Notification -Text 'A is ready for you.' -StateDir $state -Phone $phone -Desktop $desk | Should Be 'desktop'
        @($calls) | Should Be @('desktop A is ready for you.')
        (Get-Content (Join-Path $state 'notifications.log') -Raw) | Should Match '\[desktop\] A is ready for you\.'
    }
    It 'also goes to the phone when notify.json names a topic, with its token' {
        $state = New-StateDir 's2'
        Set-Content (Join-Path $state 'notify.json') '{ "phone_url": "https://ntfy.sh/work-streams-x7q2", "phone_token": "tk_abc" }'
        $calls = New-Object System.Collections.ArrayList
        $phone = { param($Url, $Token, $Text) [void]$calls.Add("$Url $Token $Text") }.GetNewClosure()
        Send-Notification -Text 'A merged.' -StateDir $state -Phone $phone -Desktop { } | Should Be 'desktop, phone'
        @($calls) | Should Be @('https://ntfy.sh/work-streams-x7q2 tk_abc A merged.')
    }
    It 'logs a phone that can''t be reached, and carries on' {
        $state = New-StateDir 's3'
        Set-Content (Join-Path $state 'notify.json') '{ "phone_url": "https://ntfy.sh/work-streams-x7q2" }'
        Send-Notification -Text 'A merged.' -StateDir $state -Phone { throw 'no network' } -Desktop { } | Should Be 'desktop; phone failed: no network'
        (Get-Content (Join-Path $state 'notifications.log') -Raw) | Should Match 'phone failed: no network\] A merged\.'
    }
    It 'refuses a phone_url that isn''t a topic address' {
        $state = New-StateDir 's4'
        Set-Content (Join-Path $state 'notify.json') '{ "phone_url": "ntfy.sh" }'
        { Get-NotifySetting -StateDir $state } | Should Throw 'isn''t a topic address'
    }
    It 'builds the ntfy request: a UTF-8 POST, titled, with the token when there is one' {
        $r = Get-PhoneRequest -Url 'https://ntfy.sh/t' -Token 'tk_1' -Text 'Café merged.'
        $r.Method | Should Be 'Post'
        $r.Uri | Should Be 'https://ntfy.sh/t'
        $r.Headers.Title | Should Be 'Work streams'
        $r.Headers.Authorization | Should Be 'Bearer tk_1'
        [Text.Encoding]::UTF8.GetString($r.Body) | Should Be 'Café merged.'
        (Get-PhoneRequest -Url 'https://ntfy.sh/t' -Text 'x').Headers.ContainsKey('Authorization') | Should Be $false
    }
    It 'really sends it: a local server receives the POST' {
        $port = Get-Random -Minimum 49200 -Maximum 49900
        $job = Start-Job -ArgumentList $port -ScriptBlock {
            param($port)
            $l = New-Object System.Net.HttpListener; $l.Prefixes.Add("http://127.0.0.1:$port/"); $l.Start()
            $c = $l.GetContext(); $r = New-Object IO.StreamReader($c.Request.InputStream, [Text.Encoding]::UTF8)
            $out = "$($c.Request.HttpMethod) $($c.Request.Url.AbsolutePath) $($c.Request.Headers['Title']) $($r.ReadToEnd())"
            $c.Response.StatusCode = 200; $c.Response.Close(); $l.Stop(); $out
        }
        try {
            Start-Sleep -Milliseconds 1500
            Send-PhoneNotification -Url "http://127.0.0.1:$port/work-streams" -Text 'Café merged.'
            Wait-Job $job -Timeout 20 | Out-Null
            Receive-Job $job | Should Be 'POST /work-streams Work streams Café merged.'
        } finally { Remove-Job $job -Force }
    }
}
