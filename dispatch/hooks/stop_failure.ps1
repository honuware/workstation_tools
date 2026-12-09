# StopFailure for stream sessions (plan 2.7): a session that stopped on an error. Each one is
# kept in <state>\dispatch\stop_failures\; one at the usage limit (error "rate_limit") also
# writes usage_limit.json, and the dispatcher starts nothing new until it ends. The reset time
# is only in the message's text; when it can't be read, an hour from now.
param([Parameter(Mandatory = $true)][string]$StateDir, [string]$InputJson)
Import-Module (Join-Path $PSScriptRoot '..\Sessions.psm1')
if (-not $PSBoundParameters.ContainsKey('InputJson')) { $InputJson = [Console]::In.ReadToEnd() }
$StateDir = $StateDir -replace '/', '\'
$enc = New-Object System.Text.UTF8Encoding($false)
$now = Get-Date
$dir = Join-Path $StateDir 'stop_failures'
New-Item -ItemType Directory -Force $dir | Out-Null
[IO.File]::WriteAllText((Join-Path $dir ($now.ToString('yyyyMMdd-HHmmss-fff') + '.json')), $InputJson, $enc)

$payload = $null
try { $payload = $InputJson | ConvertFrom-Json } catch { exit 0 }
$names = $payload.PSObject.Properties.Name
$errorKind = $(if ($names -contains 'error') { [string]$payload.error } else { '' })
if ($errorKind -notmatch 'rate_limit') { exit 0 }
$text = ($payload.PSObject.Properties | ForEach-Object { [string]$_.Value }) -join ' '
$until = Get-ResetTime -Message $text -At $now
if (-not $until) { $until = $now.AddHours(1) }
$record = [ordered]@{ at = $now.ToString('s'); until = $until.ToString('s'); session = $(if ($names -contains 'session_id') { [string]$payload.session_id } else { '' }); message = $text }
[IO.File]::WriteAllText((Join-Path $StateDir 'usage_limit.json'), ($record | ConvertTo-Json), $enc)
exit 0
