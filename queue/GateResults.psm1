# Reads a gate's log and writes its one-line result, for example
#   knottyyoga Windows (pinned a3fd7ef): 6356 passed
#   knottyyoga Linux (pinned a3fd7ef): FAILED: 1 of 6356 failed (ClassHelperTest.Basic)
# Understands GoogleTest, Karma and Vitest output, and the STEP and HONUWARE lines the
# gate scripts print.
Set-StrictMode -Version 2.0

function Remove-Ansi([string]$Text) { $Text -replace '\x1b\[[0-9;?]*[A-Za-z]', '' }

function Get-LastMatch([string]$Text, [string]$Pattern) {
    $all = [regex]::Matches($Text, $Pattern)
    if ($all.Count -eq 0) { return $null }
    $all[$all.Count - 1]
}

function Read-GateLog {
    <# The test counts, the steps and the honuware source found in a gate's log. #>
    param([Parameter(Mandatory = $true)][AllowEmptyString()][string]$Text)
    $t = Remove-Ansi $Text
    $r = [ordered]@{ Kind = $null; Total = $null; Passed = $null; Failed = 0; Skipped = 0
        FailedTests = @(); Steps = @(); Honuware = $null; Stopped = $null; Night = $null }

    $gtest = Get-LastMatch $t '(?m)^\[==========\] (\d+) tests? from \d+ test (?:suites?|cases?) ran'
    $karmaTotal = Get-LastMatch $t 'TOTAL: (?:(\d+) FAILED, )?(\d+) SUCCESS'
    $karmaRun = Get-LastMatch $t 'Executed (\d+) of (\d+)(?: \((\d+) FAILED\))?(?: \(skipped (\d+)\))?'
    $vitest = Get-LastMatch $t '(?m)^\s*Tests\s+(?:(\d+) failed \| )?(\d+) passed(?: \| (\d+) skipped)? \((\d+)\)'

    # A night check written in TypeScript ends with "NIGHT passed: <summary>" or "NIGHT failed: <summary>".
    $night = Get-LastMatch $t '(?m)^NIGHT (passed|failed): (.+?)\r?$'
    if ($night) {
        $r.Kind = 'night'
        $r.Night = $night.Groups[2].Value
        $r.Total = 1
        $r.Passed = $(if ($night.Groups[1].Value -eq 'passed') { 1 } else { 0 })
        $r.Failed = $(if ($night.Groups[1].Value -eq 'failed') { 1 } else { 0 })
    }
    elseif ($gtest) {
        $r.Kind = 'gtest'
        $r.Total = [int]$gtest.Groups[1].Value
        $passed = Get-LastMatch $t '(?m)^\[  PASSED  \] (\d+) tests?\.'
        $failed = Get-LastMatch $t '(?m)^\[  FAILED  \] (\d+) tests?, listed below'
        $skipped = Get-LastMatch $t '(?m)^\[  SKIPPED \] (\d+) tests?,'
        $r.Passed = $(if ($passed) { [int]$passed.Groups[1].Value } else { 0 })
        if ($failed) { $r.Failed = [int]$failed.Groups[1].Value }
        if ($skipped) { $r.Skipped = [int]$skipped.Groups[1].Value }
        # The summary list names each failed test on a line of its own (no timing).
        $names = [regex]::Matches($t, '(?m)^\[  FAILED  \] ([A-Za-z_][\w/.]*)(?:, where .*)?\r?$') | ForEach-Object { $_.Groups[1].Value }
        $r.FailedTests = @($names | Select-Object -Unique)
    }
    elseif ($karmaTotal) {
        $r.Kind = 'karma'
        $r.Failed = $(if ($karmaTotal.Groups[1].Success) { [int]$karmaTotal.Groups[1].Value } else { 0 })
        $r.Passed = [int]$karmaTotal.Groups[2].Value
        $r.Total = $r.Passed + $r.Failed
        if ($karmaRun -and $karmaRun.Groups[4].Success) { $r.Skipped = [int]$karmaRun.Groups[4].Value }
    }
    elseif ($karmaRun) {
        $r.Kind = 'karma'
        $r.Total = [int]$karmaRun.Groups[2].Value
        $r.Failed = $(if ($karmaRun.Groups[3].Success) { [int]$karmaRun.Groups[3].Value } else { 0 })
        if ($karmaRun.Groups[4].Success) { $r.Skipped = [int]$karmaRun.Groups[4].Value }
        $executed = [int]$karmaRun.Groups[1].Value
        $r.Passed = $executed - $r.Failed
        # Karma stopped part-way (a crash, or the browser died): count what never ran as failed.
        if ($executed + $r.Skipped -lt $r.Total) { $r.Failed += $r.Total - $executed - $r.Skipped; $r.Stopped = $executed }
    }
    elseif ($vitest) {
        $r.Kind = 'vitest'
        $r.Failed = $(if ($vitest.Groups[1].Success) { [int]$vitest.Groups[1].Value } else { 0 })
        $r.Passed = [int]$vitest.Groups[2].Value
        if ($vitest.Groups[3].Success) { $r.Skipped = [int]$vitest.Groups[3].Value }
        $r.Total = [int]$vitest.Groups[4].Value
    }
    if ($r.Kind -eq 'karma') {
        # Karma prints "FAILED" beside each failing spec as "<Browser> <Suite> <spec> FAILED".
        $names = [regex]::Matches($t, '(?m)^\S.*?\) (.+?) FAILED\r?$') | ForEach-Object { $_.Groups[1].Value.Trim() }
        $r.FailedTests = @($names | Where-Object { $_ -notmatch '^Executed ' } | Select-Object -Unique)
    }

    foreach ($m in [regex]::Matches($t, '(?m)^STEP (\S+) (exit=(-?\d+)|skipped (.*?))\r?$')) {
        if ($m.Groups[3].Success) { $r.Steps += [pscustomobject]@{ Name = $m.Groups[1].Value; Exit = [int]$m.Groups[3].Value; Skipped = $null } }
        else { $r.Steps += [pscustomobject]@{ Name = $m.Groups[1].Value; Exit = $null; Skipped = $m.Groups[4].Value } }
    }
    $hw = Get-LastMatch $t '(?m)^HONUWARE (pinned \w+|local .+?)\r?$'
    if ($hw) { $r.Honuware = $hw.Groups[1].Value }
    elseif ($t -match 'honuware : pinned SHA') { $r.Honuware = 'pinned' }
    elseif ($t -match 'honuware : .*local override') { $r.Honuware = 'local' }
    [pscustomobject]$r
}

function Format-GateResult {
    <# One line: "<label> (<honuware>): <counts>[; <steps>]", prefixed FAILED when anything failed. #>
    param(
        [Parameter(Mandatory = $true)][string]$Label,
        [Parameter(Mandatory = $true)]$Summary,
        [int]$ExitCode = 0
    )
    $name = $Label
    if ($Summary.Honuware) {
        $name += ' (' + $(if ($Summary.Honuware -like 'local*') { 'local honuware' } else { $Summary.Honuware }) + ')'
    }
    $parts = @()
    $failed = $false
    if ($Summary.Kind -eq 'night') {
        # The check's own summary is the whole line; a non-zero exit with a "passed" summary still fails.
        $failed = ($Summary.Failed -gt 0) -or ($ExitCode -ne 0)
        $text = $Summary.Night + $(if ($ExitCode -ne 0 -and $Summary.Failed -eq 0) { "; exit code $ExitCode" } else { '' })
        return "${name}: " + $(if ($failed) { 'FAILED: ' } else { '' }) + $text
    }
    if ($null -eq $Summary.Total) {
        $parts += 'no test count in the log'
        $failed = $true
    }
    elseif ($null -ne $Summary.Stopped) {
        $parts += "stopped after $($Summary.Stopped) of $($Summary.Total)"
        $failed = $true
    }
    elseif ($Summary.Failed -gt 0) {
        $what = "$($Summary.Failed) of $($Summary.Total) failed"
        $shown = @($Summary.FailedTests | Select-Object -First 3)
        if ($shown.Count -gt 0) {
            $more = @($Summary.FailedTests).Count - $shown.Count
            $what += ' (' + ($shown -join ', ') + $(if ($more -gt 0) { ", $more more" } else { '' }) + ')'
        }
        $parts += $what
        $failed = $true
    }
    else {
        $parts += "$($Summary.Passed) passed"
    }
    if ($Summary.Skipped -gt 0) { $parts[0] += ", $($Summary.Skipped) skipped" }

    $stepFailures = @($Summary.Steps | Where-Object { $null -ne $_.Exit -and $_.Exit -ne 0 -and $_.Name -ne 'tests' })
    if ($stepFailures.Count -gt 0) {
        $parts += (($stepFailures | ForEach-Object { "$($_.Name) failed" }) -join ', ')
        $failed = $true
    }
    $skippedSteps = @($Summary.Steps | Where-Object { $_.Skipped })
    if ($skippedSteps.Count -gt 0) {
        $parts += (($skippedSteps | ForEach-Object { "$($_.Name) not built ($($_.Skipped))" }) -join ', ')
    }
    if ($ExitCode -ne 0 -and -not $failed) {
        $parts += "exit code $ExitCode"
        $failed = $true
    }
    "${name}: " + $(if ($failed) { 'FAILED: ' } else { '' }) + ($parts -join '; ')
}

Export-ModuleMember -Function Remove-Ansi, Read-GateLog, Format-GateResult
