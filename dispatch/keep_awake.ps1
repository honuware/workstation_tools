# Keeps the machine from sleeping while stream work is active (plan D11). The dispatcher
# writes <state>\dispatch\keep_awake.json with an "until" time on every run that has work
# going; this loop holds the system awake until that time passes or the file goes, then
# exits, and Windows' own sleep settings apply again. The screen may still turn off.
param([Parameter(Mandatory = $true)][string]$StateDir)
Add-Type -Namespace WorkstationTools -Name Power -MemberDefinition @'
[DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint esFlags);
'@
$ES_CONTINUOUS = [uint32]'0x80000000'
$ES_SYSTEM_REQUIRED = [uint32]'0x00000001'
$flag = Join-Path $StateDir 'keep_awake.json'
try {
    while (Test-Path $flag) {
        $until = $null
        try { $until = [datetime]((Get-Content -Raw $flag | ConvertFrom-Json).until) } catch { break }
        if ($until -le (Get-Date)) { break }
        [void][WorkstationTools.Power]::SetThreadExecutionState($ES_CONTINUOUS -bor $ES_SYSTEM_REQUIRED)
        Start-Sleep -Seconds 60
    }
} finally {
    [void][WorkstationTools.Power]::SetThreadExecutionState($ES_CONTINUOUS)
    Remove-Item -LiteralPath (Join-Path $StateDir 'keep_awake.pid') -Force -ErrorAction SilentlyContinue
}
