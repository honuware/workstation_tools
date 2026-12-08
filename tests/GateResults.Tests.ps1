# The result line, read from excerpts of real gate logs (tests\fixtures, see its README).
Import-Module (Join-Path $PSScriptRoot '..\queue\GateResults.psm1') -Force
$fixtures = Join-Path $PSScriptRoot 'fixtures'
function Read-Fixture([string]$Name) { Read-GateLog -Text ([IO.File]::ReadAllText((Join-Path $fixtures $Name))) }

Describe 'Read-GateLog on real logs' {
    It 'reads a passing GoogleTest run on Windows' {
        $s = Read-Fixture 'gtest_windows_pass.log'
        $s.Kind | Should Be 'gtest'
        $s.Total | Should Be 6194
        $s.Passed | Should Be 6194
        $s.Failed | Should Be 0
    }
    It 'reads a failing GoogleTest run and names the failed test' {
        $s = Read-Fixture 'gtest_windows_fail.log'
        $s.Total | Should Be 2732
        $s.Passed | Should Be 2731
        $s.Failed | Should Be 1
        @($s.FailedTests) -join ',' | Should Be 'ListingTargetTest.OnlyAHealthServiceListingIsHealth'
    }
    It 'reads a Linux app gate, including that honuware was pinned' {
        $s = Read-Fixture 'app_linux_pass.log'
        $s.Passed | Should Be 6194
        $s.Honuware | Should Be 'pinned'
    }
    It 'reads a passing Karma run on Windows, through its colour codes' {
        $s = Read-Fixture 'karma_windows_pass.log'
        $s.Kind | Should Be 'karma'
        $s.Passed | Should Be 5352
        $s.Failed | Should Be 0
    }
    It 'reads a passing Karma run on Linux' {
        (Read-Fixture 'karma_linux_pass.log').Passed | Should Be 5320
    }
    It 'reads a failing Karma run and names the failed spec' {
        $s = Read-Fixture 'karma_windows_fail.log'
        $s.Total | Should Be 434
        $s.Failed | Should Be 9
        $s.Passed | Should Be 425
        @($s.FailedTests).Count | Should Be 9
        @($s.FailedTests) -contains "AppComponent hands the page's own scroller to the router's scrolling" | Should Be $true
    }
    It 'reads Vitest on Windows' {
        $s = Read-Fixture 'vitest_windows_pass.log'
        $s.Kind | Should Be 'vitest'
        $s.Passed | Should Be 713
        $s.Total | Should Be 713
    }
    It 'reads Vitest on Linux, through its colour codes' {
        (Read-Fixture 'vitest_linux_pass.log').Passed | Should Be 733
    }
}

Describe 'Read-GateLog on the gate scripts own lines' {
    It 'reads STEP lines, exits and skips' {
        $s = Read-GateLog -Text "STEP tests exit=0`nSTEP knottyyoga_helper exit=2`nSTEP knottyyoga_the_server skipped running from this build folder`n"
        @($s.Steps).Count | Should Be 3
        ($s.Steps | Where-Object Name -eq 'knottyyoga_helper').Exit | Should Be 2
        ($s.Steps | Where-Object Name -eq 'knottyyoga_the_server').Skipped | Should Be 'running from this build folder'
    }
    It 'reads a negative exit code (ninja reports -1)' {
        (Read-GateLog -Text "STEP knottyyoga_tests exit=-1`n").Steps[0].Exit | Should Be -1
    }
    It 'reads the honuware source the scripts print' {
        (Read-GateLog -Text "HONUWARE pinned a3fd7ef`n").Honuware | Should Be 'pinned a3fd7ef'
        (Read-GateLog -Text "HONUWARE local C:/Users/mason/source/repos/server_components`n").Honuware | Should Be 'local C:/Users/mason/source/repos/server_components'
    }
    It 'notices a Karma run that stopped part-way' {
        $s = Read-GateLog -Text "Chrome Headless 157.0.0.0 (Windows 10): Executed 64 of 434 (1 FAILED) (0 secs / 0.433 secs)`n"
        $s.Stopped | Should Be 64
    }
    It 'finds no count in a log with no tests' {
        (Read-GateLog -Text "ninja: build stopped: subcommand failed.`n").Total | Should BeNullOrEmpty
    }
}

Describe 'Format-GateResult' {
    It 'says how many passed, and which honuware' {
        $s = Read-GateLog -Text ([IO.File]::ReadAllText((Join-Path $fixtures 'gtest_windows_pass.log')) + "HONUWARE pinned a3fd7ef`n")
        Format-GateResult -Label 'knottyyoga Windows' -Summary $s | Should Be 'knottyyoga Windows (pinned a3fd7ef): 6194 passed'
    }
    It 'says a local honuware build was used without the path' {
        $s = Read-GateLog -Text "[  PASSED  ] 3 tests.`n[==========] 3 tests from 1 test suite ran. (1 ms total)`nHONUWARE local /honuware`n"
        Format-GateResult -Label 'knottyyoga Linux' -Summary $s | Should Be 'knottyyoga Linux (local honuware): 3 passed'
    }
    It 'names the failed tests' {
        $s = Read-Fixture 'gtest_windows_fail.log'
        Format-GateResult -Label 'CommunityFinder Windows' -Summary $s -ExitCode 1 |
            Should Be 'CommunityFinder Windows: FAILED: 1 of 2732 failed (ListingTargetTest.OnlyAHealthServiceListingIsHealth)'
    }
    It 'shows three failed specs and counts the rest' {
        $s = Read-Fixture 'karma_windows_fail.log'
        $line = Format-GateResult -Label 'knottyyoga ui Windows' -Summary $s -ExitCode 1
        $line | Should Match '^knottyyoga ui Windows: FAILED: 9 of 434 failed \(AppComponent .+, ShellScroller .+, ShellScroller .+, 6 more\)$'
    }
    It 'fails a program that did not build, even when every test passed' {
        $s = Read-GateLog -Text ([IO.File]::ReadAllText((Join-Path $fixtures 'gtest_windows_pass.log')) + "STEP tests exit=0`nSTEP knottyyoga_the_server exit=1`n")
        Format-GateResult -Label 'knottyyoga Windows' -Summary $s -ExitCode 1 | Should Be 'knottyyoga Windows: FAILED: 6194 passed; knottyyoga_the_server failed'
    }
    It 'passes, but says so, when a program was skipped because it is running' {
        $s = Read-GateLog -Text ([IO.File]::ReadAllText((Join-Path $fixtures 'gtest_windows_pass.log')) + "STEP knottyyoga_the_server skipped running from this build folder`n")
        Format-GateResult -Label 'knottyyoga Windows' -Summary $s | Should Be 'knottyyoga Windows: 6194 passed; knottyyoga_the_server not built (running from this build folder)'
    }
    It 'fails a log with no test count, even with exit code 0' {
        $s = Read-GateLog -Text "Configuring done`n"
        Format-GateResult -Label 'honuware Linux' -Summary $s | Should Be 'honuware Linux: FAILED: no test count in the log'
    }
    It 'fails on a non-zero exit code when nothing else explains it' {
        $s = Read-Fixture 'vitest_windows_pass.log'
        Format-GateResult -Label 'CommunityFinder ui Windows' -Summary $s -ExitCode 1 | Should Be 'CommunityFinder ui Windows: FAILED: 713 passed; exit code 1'
    }
    It 'reports a Karma run that stopped part-way' {
        $s = Read-GateLog -Text "Executed 64 of 434 (1 FAILED) (0 secs / 0.433 secs)`n"
        Format-GateResult -Label 'knottyyoga ui Linux' -Summary $s -ExitCode 1 | Should Be 'knottyyoga ui Linux: FAILED: stopped after 64 of 434'
    }
}
