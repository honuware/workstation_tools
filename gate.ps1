# gate.ps1 is `wst gate` now (plan 8.3): the gates come from the repo notes' ## Gates, the queue is
# core\src\queue.ts. Kept so `.\gate.ps1 ky -Stream ... -Priority 2` still works; the parameters
# (-Stream, -Filter, -Priority, -NoWait, -MinFreeGB, -Status, -List) become wst's flags.
& node --no-warnings --experimental-strip-types (Join-Path $PSScriptRoot 'core\src\wst.ts') gate @args
exit $LASTEXITCODE
