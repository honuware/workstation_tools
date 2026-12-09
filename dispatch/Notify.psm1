# Notifications (plan D4, Phase 4): what the dispatcher tells you, and when.
#
#   - Each event names its work item: ready for you, a decision only you can make, blocked,
#     merged, and the rest (requeued, a sign-off cleared, back after a restart).
#   - Quiet hours, midnight to 9 AM: nothing is sent. Events wait in held_notifications.json
#     (Queue.md lists them), and the first run from 9 AM sends one summary of the night.
#   - Decisions are noticed once: a work item waiting on you, or a comparison note, notifies
#     when it appears, and again only if it goes away and comes back.
Set-StrictMode -Version 2.0

$script:Utf8NoBom = New-Object System.Text.UTF8Encoding($false)
$script:QuietUntilHour = 9

function New-DispatchEvent {
    param([Parameter(Mandatory = $true)][ValidateSet('ready', 'decision', 'blocked', 'merged', 'other')][string]$Kind,
          [string]$Item = '', [Parameter(Mandatory = $true)][string]$Text)
    [pscustomobject]@{ Kind = $Kind; Item = $Item; Text = $Text }
}

function Test-QuietHour {
    <# Midnight to 9 AM (D4): 11:59 PM isn't quiet, 12:00 AM is, 9:00 AM isn't. #>
    param([Parameter(Mandatory = $true)][datetime]$At)
    $At.Hour -lt $script:QuietUntilHour
}

function Get-HeldPath([string]$StateDir) { Join-Path $StateDir 'held_notifications.json' }

function Get-HeldEvent {
    <# The events held overnight, oldest first: At, Kind, Item, Text. #>
    param([Parameter(Mandatory = $true)][string]$StateDir)
    $path = Get-HeldPath $StateDir
    if (-not (Test-Path $path)) { return @() }
    $raw = [IO.File]::ReadAllText($path).Trim()
    if (-not $raw) { return @() }
    @(($raw | ConvertFrom-Json) | ForEach-Object { $_ })
}

function Set-HeldEvent([string]$StateDir, $Events) {
    $path = Get-HeldPath $StateDir
    $list = @($Events)
    if (-not $list.Count) { if (Test-Path $path) { Remove-Item -LiteralPath $path -Force }; return }
    [IO.File]::WriteAllText($path, (ConvertTo-Json -InputObject $list -Depth 3), $script:Utf8NoBom)
}

function Get-NightSummary {
    <# The 9 AM notification (D4): the night's events counted by kind, pointing at Queue.md.
       $null when nothing happened overnight. #>
    param([AllowEmptyCollection()]$Held = @())
    $held = @($Held | Where-Object { $null -ne $_ })   # an empty result passed in arrives as one $null
    if (-not $held.Count) { return $null }
    $count = @{}
    foreach ($e in $held) { $count[[string]$e.Kind] = 1 + $(if ($count.ContainsKey([string]$e.Kind)) { $count[[string]$e.Kind] } else { 0 }) }
    $parts = @()
    $wording = [ordered]@{
        ready    = @('ready to review', 'ready to review')
        decision = @('decision waiting', 'decisions waiting')
        blocked  = @('blocked', 'blocked')
        merged   = @('merged', 'merged')
        other    = @('other change', 'other changes')
    }
    foreach ($k in $wording.Keys) {
        if (-not $count.ContainsKey($k)) { continue }
        $n = $count[$k]
        $parts += "$n $(if ($n -eq 1) { $wording[$k][0] } else { $wording[$k][1] })"
    }
    "Overnight: $($parts -join ', '). Queue.md has them."
}

function Submit-DispatchEvent {
    <# Sends the run's events, or holds them in quiet hours (D4). The first run from 9 AM sends
       the night's summary first. -Sender sends one text (tests replace it). Returns what it did,
       a line per event, for the run's log. #>
    param([AllowEmptyCollection()]$Events = @(), [Parameter(Mandatory = $true)][datetime]$Now,
          [Parameter(Mandatory = $true)][string]$StateDir, [Parameter(Mandatory = $true)][scriptblock]$Sender)
    $events = @($Events | Where-Object { $null -ne $_ })
    $held = @(Get-HeldEvent -StateDir $StateDir)
    $done = @()
    if (Test-QuietHour $Now) {
        if (-not $events.Count) { return @() }
        foreach ($e in $events) {
            $held += [pscustomobject]@{ At = $Now.ToString('s'); Kind = $e.Kind; Item = $e.Item; Text = $e.Text }
            $done += "held until 9 AM: $($e.Text)"
        }
        Set-HeldEvent $StateDir $held
        return $done
    }
    $summary = Get-NightSummary -Held $held
    if ($summary) {
        & $Sender $summary
        $done += "sent: $summary"
        Set-HeldEvent $StateDir @()
    }
    foreach ($e in $events) { & $Sender $e.Text; $done += "sent: $($e.Text)" }
    $done
}

function Get-HeldQueueLines {
    <# Queue.md's lines for what's held overnight (D4: overnight events go to Queue.md). #>
    param([AllowEmptyCollection()]$Held = @())
    $held = @($Held | Where-Object { $null -ne $_ })
    if (-not $held.Count) { return @() }
    $lines = @('', '**Overnight, for the 9 AM summary:**')
    foreach ($e in $held) { $lines += "- $(([datetime]$e.At).ToString('h:mm tt')): $($e.Text)" }
    $lines
}

function Get-DecisionEvent {
    <# A decision only you can make (D10), noticed once: a work item waiting on you, or an open
       comparison note. Remembers what it has told you in decisions_notified.json, and forgets a
       decision once it's made, so one raised again later notifies again. #>
    param([AllowEmptyCollection()]$Items = @(), [AllowEmptyCollection()]$Comparisons = @(), [Parameter(Mandatory = $true)][string]$StateDir)
    $now = [ordered]@{}
    foreach ($i in @($Items | Where-Object { $null -ne $_ -and $_.Status -eq 'waiting-decision' })) {
        $now["item:$($i.Name)"] = New-DispatchEvent -Kind decision -Item $i.Name -Text "$($i.Name) needs a decision only you can make (its note's Decision needed)."
    }
    foreach ($c in @($Comparisons | Where-Object { $null -ne $_ -and -not $_.Chosen })) {
        $now["comparison:$($c.Name)"] = New-DispatchEvent -Kind decision -Item $c.Name -Text "$($c.Name): choose between $(@($c.Options).Count) options."
    }
    $path = Join-Path $StateDir 'decisions_notified.json'
    $known = @()
    if (Test-Path $path) { $raw = [IO.File]::ReadAllText($path).Trim(); if ($raw) { $known = @(($raw | ConvertFrom-Json) | ForEach-Object { $_ }) } }
    $new = @($now.Keys | Where-Object { $known -notcontains $_ } | ForEach-Object { $now[$_] })
    [IO.File]::WriteAllText($path, (ConvertTo-Json -InputObject @($now.Keys) -Depth 2), $script:Utf8NoBom)
    $new
}

function Get-GuardEvent {
    <# What the stream guard refused since the last run (D8: "refused, and notifies you
       instead"), from guard_blocked.jsonl, named by the work item whose slot folder the session
       was in (-Folders: folder -> item). One event per item and reason, however many tries.
       The records move to guard_history.jsonl, so each is told once. #>
    param([Parameter(Mandatory = $true)][string]$StateDir, [System.Collections.IDictionary]$Folders = @{})
    $path = Join-Path $StateDir 'guard_blocked.jsonl'
    $reading = Join-Path $StateDir 'guard_blocked.reading.jsonl'
    # The guard may append while we read: take the file away first (a rename is atomic), and
    # pick up one a stopped run left behind.
    if (Test-Path $path) {
        if (Test-Path $reading) { [IO.File]::AppendAllText($reading, [IO.File]::ReadAllText($path), $script:Utf8NoBom); Remove-Item -LiteralPath $path -Force }
        else { Move-Item -LiteralPath $path -Destination $reading }
    }
    if (-not (Test-Path $reading)) { return }
    $text = [IO.File]::ReadAllText($reading)
    [IO.File]::AppendAllText((Join-Path $StateDir 'guard_history.jsonl'), $text, $script:Utf8NoBom)
    Remove-Item -LiteralPath $reading -Force
    $groups = [ordered]@{}
    foreach ($line in @($text -split "`r?`n" | Where-Object { $_.Trim() })) {
        try { $r = $line | ConvertFrom-Json } catch { continue }
        $cwd = ([string]$r.cwd -replace '/', '\').TrimEnd('\')
        $item = $null; $best = -1
        foreach ($f in @($Folders.Keys)) {
            $folder = ([string]$f -replace '/', '\').TrimEnd('\')
            if (($cwd -ieq $folder -or $cwd.StartsWith("$folder\", [StringComparison]::OrdinalIgnoreCase)) -and $folder.Length -gt $best) {
                $item = [string]$Folders[$f]; $best = $folder.Length
            }
        }
        $key = "$item|$($r.reason)"
        if (-not $groups.Contains($key)) { $groups[$key] = [pscustomobject]@{ Item = $item; Cwd = $cwd; Reason = [string]$r.reason; Count = 0 } }
        $groups[$key].Count++
    }
    foreach ($g in $groups.Values) {
        $who = $(if ($g.Item) { $g.Item } else { "A session in $($g.Cwd)" })
        $what = $(if ($g.Count -eq 1) { 'a command' } else { "$($g.Count) commands" })
        New-DispatchEvent -Kind other -Item $(if ($g.Item) { $g.Item } else { '' }) -Text "${who}: the stream guard refused $what ($($g.Reason))."
    }
}

# ---------------------------------------------------------------- sending

function Get-NotifySetting {
    <# notify.json in the dispatcher's state folder: { "phone_url": "https://ntfy.sh/<your topic>",
       "phone_token": "<an ntfy access token, if the topic needs one>" }. No file, or no
       phone_url: desktop notifications only, and nothing leaves this machine. #>
    param([Parameter(Mandatory = $true)][string]$StateDir)
    $path = Join-Path $StateDir 'notify.json'
    $s = [pscustomobject]@{ PhoneUrl = ''; PhoneToken = '' }
    if (-not (Test-Path $path)) { return $s }
    $raw = [IO.File]::ReadAllText($path).Trim()
    if (-not $raw) { return $s }
    $j = $raw | ConvertFrom-Json
    if ($j.PSObject.Properties.Name -contains 'phone_url' -and $j.phone_url) { $s.PhoneUrl = [string]$j.phone_url }
    if ($j.PSObject.Properties.Name -contains 'phone_token' -and $j.phone_token) { $s.PhoneToken = [string]$j.phone_token }
    if ($s.PhoneUrl -and $s.PhoneUrl -notmatch '^https?://[^/\s]+/\S+$') { throw "notify.json's phone_url isn't a topic address (https://ntfy.sh/<topic>): $($s.PhoneUrl)" }
    $s
}

function Get-PhoneRequest {
    <# The ntfy request for one notification: POST the text (UTF-8) to the topic, titled. #>
    param([Parameter(Mandatory = $true)][string]$Url, [string]$Token, [Parameter(Mandatory = $true)][string]$Text)
    $headers = @{ Title = 'Work streams'; Tags = 'robot' }
    if ($Token) { $headers['Authorization'] = "Bearer $Token" }
    @{ Uri = $Url; Method = 'Post'; Headers = $headers; Body = [Text.Encoding]::UTF8.GetBytes($Text); ContentType = 'text/plain; charset=utf-8'; TimeoutSec = 15; UseBasicParsing = $true }
}

function Send-PhoneNotification {
    param([Parameter(Mandatory = $true)][string]$Url, [string]$Token, [Parameter(Mandatory = $true)][string]$Text)
    $request = Get-PhoneRequest -Url $Url -Token $Token -Text $Text
    Invoke-WebRequest @request | Out-Null
}

function Send-DesktopNotification([string]$Text) {
    try {
        [void][Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime]
        $xml = [Windows.UI.Notifications.ToastNotificationManager]::GetTemplateContent([Windows.UI.Notifications.ToastTemplateType]::ToastText02)
        $texts = $xml.GetElementsByTagName('text')
        [void]$texts.Item(0).AppendChild($xml.CreateTextNode('Work streams'))
        [void]$texts.Item(1).AppendChild($xml.CreateTextNode($Text))
        $toast = New-Object Windows.UI.Notifications.ToastNotification $xml
        $app = '{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\WindowsPowerShell\v1.0\powershell.exe'
        [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($app).Show($toast)
    } catch { }
}

function Send-Notification {
    <# One notification (D4): a line in notifications.log, the desktop, and your phone when
       notify.json names a topic. Returns where it went. A phone that can't be reached is logged,
       never fatal. -Phone and -Desktop send (tests replace them). #>
    param([Parameter(Mandatory = $true)][string]$Text, [Parameter(Mandatory = $true)][string]$StateDir,
          [scriptblock]$Phone = ${function:Send-PhoneNotification}, [scriptblock]$Desktop = ${function:Send-DesktopNotification})
    $log = Join-Path $StateDir 'notifications.log'
    & $Desktop $Text
    $where = 'desktop'
    $setting = Get-NotifySetting -StateDir $StateDir
    if ($setting.PhoneUrl) {
        try { & $Phone -Url $setting.PhoneUrl -Token $setting.PhoneToken -Text $Text; $where = 'desktop, phone' }
        catch { $where = "desktop; phone failed: $($_.Exception.Message)" }
    }
    Add-Content -Path $log -Value "$((Get-Date).ToString('s')) [$where] $Text" -Encoding UTF8
    $where
}

Export-ModuleMember -Function New-DispatchEvent, Test-QuietHour, Get-HeldEvent, Get-NightSummary, Submit-DispatchEvent,
    Get-HeldQueueLines, Get-DecisionEvent, Get-GuardEvent, Get-NotifySetting, Get-PhoneRequest, Send-PhoneNotification, Send-Notification
