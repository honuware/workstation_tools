# Runs every test with the Pester that ships with Windows PowerShell 5.1 (3.4), so nothing
# needs installing. Exit code 0 only when all pass.
Import-Module Pester -MinimumVersion 3.4 -ErrorAction Stop
$result = Invoke-Pester -Script $PSScriptRoot -PassThru
"Passed: $($result.PassedCount). Failed: $($result.FailedCount)."
if ($result.FailedCount -gt 0) { exit 1 }
