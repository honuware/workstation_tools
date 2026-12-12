# What each gate runs: your checkouts by default, a stream's worktrees and volumes from its
# stream.json, pinned or co-dev honuware, and the .cmd scripts' step reporting (run for real).
Import-Module (Join-Path $PSScriptRoot '..\queue\GateJobs.psm1') -Force
$tools = Split-Path -Parent $PSScriptRoot

function New-StreamFile([hashtable]$Content) {
    $dir = Join-Path ([IO.Path]::GetTempPath()) ('workstation_tools_stream_' + [guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory -Force (Join-Path $dir 'server\knottyyoga_server') | Out-Null
    $Content | ConvertTo-Json -Depth 5 | Set-Content (Join-Path $dir 'stream.json') -Encoding UTF8
    $dir
}

Describe 'Gate names' {
    It 'expands a group into its gates, in order' {
        (Resolve-GateNames @('ky')) -join ',' | Should Be 'ky-win,ky-linux,ky-ui-win,ky-ui-linux'
    }
    It 'takes a comma list' {
        (Resolve-GateNames @('hw,ky-cpp')) -join ',' | Should Be 'hw-win,hw-linux,ky-win,ky-linux'
    }
    It 'runs an item''s gates on Linux only, and every Windows gate in the nightly group (6e.2)' {
        (Resolve-GateNames @('ky-item,cf-item,hw-item,hwui-item')) -join ',' | Should Be 'ky-linux,ky-ui-linux,cf-linux,cf-ui-linux,hw-linux,hwui-linux'
        (Resolve-GateNames @('nightly-win')) -join ',' | Should Be 'hw-win,ky-win,ky-ui-win,cf-win,cf-ui-win,hwui-win'
    }
    It 'runs every night check in the night group, each with a name for the report and a folder under checks (6b.5, 6d.2)' {
        $names = Resolve-GateNames @('night')
        $names.Count | Should Be 13
        foreach ($name in $names) {
            $info = Get-NightInfo $name
            $info | Should Not BeNullOrEmpty
            $info.Check | Should Not BeNullOrEmpty
        }
        (Get-NightInfo 'ky-linux') | Should BeNullOrEmpty
        (Get-NightInfo 'night-races').Check | Should Be 'races'
    }
    It 'refuses an unknown gate and lists the real ones' {
        { Resolve-GateNames @('ky-mac') } | Should Throw "Unknown gate 'ky-mac'"
    }
    It 'makes container names Docker accepts' {
        Get-ContainerName 'ky-linux' 'Beta P13.1' | Should Be 'wq-ky-linux-beta-p13.1'
    }
}

Describe 'Stream settings' {
    It 'uses your checkouts and today''s volumes without a stream.json' {
        $s = Get-StreamSettings
        $s.Name | Should Be 'master'
        $s.Repos['knottyyoga'] | Should Be 'C:\Users\mason\source\repos\knottyyoga'
        $s.Volumes['knottyyoga-pinned'] | Should Be 'knottyyoga-linux-build-pinned'
        $s.HonuwareCoDev | Should Be $false
        $s.Cpus | Should Be 12
        $s.Priority | Should Be 3
    }
    It 'reads the work item''s priority' {
        $dir = New-StreamFile @{ name = 'ky-a'; priority = 2 }
        (Get-StreamSettings -StreamFile (Join-Path $dir 'stream.json')).Priority | Should Be 2
        Remove-Item $dir -Recurse -Force
    }
    It 'reads the work item, its branch and its repo, for the results log' {
        $dir = New-StreamFile @{ name = 'a'; repo = 'knottyyoga'; item = 'Beta 13.2'; branch = 'claude/ky/beta-13.2' }
        $s = Get-StreamSettings -StreamFile (Join-Path $dir 'stream.json')
        @($s.Repo, $s.Item, $s.Branch) | Should Be @('knottyyoga', 'Beta 13.2', 'claude/ky/beta-13.2')
        $idle = Get-StreamSettings -StreamFile (Join-Path (New-StreamFile @{ name = 'b'; item = '' }) 'stream.json')
        $idle.Item | Should Be ''
    }
    It 'keeps Normal when stream.json has no priority' {
        $dir = New-StreamFile @{ name = 'ky-a' }
        (Get-StreamSettings -StreamFile (Join-Path $dir 'stream.json')).Priority | Should Be 3
        Remove-Item $dir -Recurse -Force
    }
    It 'refuses a priority outside 1 to 5' {
        $dir = New-StreamFile @{ name = 'ky-a'; priority = 7 }
        { Get-StreamSettings -StreamFile (Join-Path $dir 'stream.json') } | Should Throw "priority must be 1 (Urgent) to 5 (Someday), not '7'"
        Remove-Item $dir -Recurse -Force
    }
    It 'reads a stream''s folders, volumes and honuware mode, keeping defaults for the rest' {
        $dir = New-StreamFile @{ name = 'beta-p13'; repos = @{ knottyyoga = 'C:\Users\mason\wt\ky\a'; server_components = 'C:\Users\mason\wt\hw\a' }
            honuwareCoDev = $true; linuxVolumes = @{ 'knottyyoga-codev' = 'stream-a-knottyyoga' }; ports = @{ server = 18081 } }
        $s = Get-StreamSettings -StreamFile (Join-Path $dir 'stream.json')
        $s.Name | Should Be 'beta-p13'
        $s.Repos['knottyyoga'] | Should Be 'C:\Users\mason\wt\ky\a'
        $s.Repos['communityfinder'] | Should Be 'C:\Users\mason\source\repos\communityfinder'
        $s.HonuwareCoDev | Should Be $true
        $s.Volumes['knottyyoga-codev'] | Should Be 'stream-a-knottyyoga'
        $s.Volumes['honuware'] | Should Be 'honuware-linux-build'
        Remove-Item $dir -Recurse -Force
    }
    It 'finds stream.json from a folder inside the worktree' {
        $dir = New-StreamFile @{ name = 'x' }
        Find-StreamFile (Join-Path $dir 'server\knottyyoga_server') | Should Be (Join-Path $dir 'stream.json')
        Remove-Item $dir -Recurse -Force
    }
    It 'finds none outside a worktree' {
        Find-StreamFile ([IO.Path]::GetTempPath()) | Should BeNullOrEmpty
    }
}

Describe 'Linux gates' {
    It 'builds knottyyoga against the pin on the pinned volume, 12 CPUs' {
        $job = Get-GateJob -Gate 'ky-linux' -Settings (Get-StreamSettings) -ToolsDir $tools
        $job.Label | Should Be 'knottyyoga Linux'
        $job.Container | Should Be 'wq-ky-linux-master'
        $job.Script | Should Match '-v knottyyoga-linux-build-pinned:/build'
        $job.Script | Should Match '--cpuset-cpus=0-11'
        $job.Script | Should Match '-v "C:/Users/mason/source/repos/knottyyoga/server:/src"'
        $job.Script | Should Match '"GATE_PROGRAMS=knottyyoga_database_helper knottyyoga_helper knottyyoga_test_helper knottyyoga_the_server"'
        $job.Script | Should Not Match 'HONUWARE_SRC_DIR'
        $job.Script | Should Not Match ':/honuware'
    }
    It 'builds a co-dev stream against its own honuware worktree, on its own volume' {
        $dir = New-StreamFile @{ name = 'beta-p13'; repos = @{ knottyyoga = 'C:\Users\mason\wt\ky\a'; server_components = 'C:\Users\mason\wt\hw\a' }
            honuwareCoDev = $true; linuxVolumes = @{ 'knottyyoga-codev' = 'stream-a-knottyyoga' } }
        $job = Get-GateJob -Gate 'ky-linux' -Settings (Get-StreamSettings -StreamFile (Join-Path $dir 'stream.json')) -ToolsDir $tools
        $job.Script | Should Match '-v "C:/Users/mason/wt/ky/a/server:/src"'
        $job.Script | Should Match '-v "C:/Users/mason/wt/hw/a:/honuware" -e HONUWARE_SRC_DIR=/honuware'
        $job.Script | Should Match '-v stream-a-knottyyoga:/build'
        $job.Container | Should Be 'wq-ky-linux-beta-p13'
        Remove-Item $dir -Recurse -Force
    }
    It 'passes a test filter to the Linux gate' {
        $job = Get-GateJob -Gate 'cf-linux' -Settings (Get-StreamSettings) -Filter 'ListingTargetTest.*' -ToolsDir $tools
        $job.Script | Should Match 'bash /tools/app_gate.sh --gtest_filter=ListingTargetTest\.\*$'
        $job.Script | Should Match 'GATE_BUILD_FUNCTION=cf_build'
    }
    It 'runs honuware''s sanitizer gate in the sanitizer image on its own volume, building the image first (6b.5)' {
        $job = Get-GateJob -Gate 'hw-asan' -Settings (Get-StreamSettings) -ToolsDir $tools
        $job.Label | Should Be 'honuware sanitizers'
        $job.Container | Should Be 'wq-hw-asan-master'
        $job.Script | Should Match 'docker build -q -t honuware_sanitizer_build:latest -f ".*\\queue\\linux\\sanitizer\.Dockerfile"'
        $job.Script | Should Match '-v "C:/Users/mason/source/repos/server_components:/src"'
        $job.Script | Should Match '-v honuware-linux-build-asan:/build'
        $job.Script | Should Match '-e GATE_PROJECT=honuware'
        $job.Script | Should Match 'honuware_sanitizer_build:latest bash /tools/sanitizer_gate.sh$'
    }
    It 'runs knottyyoga''s sanitizer gate against the pin, or a co-dev stream''s honuware' {
        $job = Get-GateJob -Gate 'ky-asan' -Settings (Get-StreamSettings) -Filter 'ProrateTest.*' -ToolsDir $tools
        $job.Script | Should Match '-v "C:/Users/mason/source/repos/knottyyoga/server:/src"'
        $job.Script | Should Match '-v knottyyoga-linux-build-asan:/build'
        $job.Script | Should Match '-e GATE_PROJECT=knottyyoga'
        $job.Script | Should Not Match 'HONUWARE_SRC_DIR'
        $job.Script | Should Match 'sanitizer_gate.sh --gtest_filter=ProrateTest\.\*$'
        $dir = New-StreamFile @{ name = 'x'; repos = @{ server_components = 'C:\Users\mason\wt\hw\a' }; honuwareCoDev = $true }
        $codev = Get-GateJob -Gate 'ky-asan' -Settings (Get-StreamSettings -StreamFile (Join-Path $dir 'stream.json')) -ToolsDir $tools
        $codev.Script | Should Match '-v "C:/Users/mason/wt/hw/a:/honuware" -e HONUWARE_SRC_DIR=/honuware'
        Remove-Item $dir -Recurse -Force
    }
    It 'runs the kernel''s type check and vitest on Linux and Windows (7.1)' {
        (Resolve-GateNames @('tools-core')) -join ',' | Should Be 'tools-core-win,tools-core-linux'
        $linux = Get-GateJob -Gate 'tools-core-linux' -Settings (Get-StreamSettings) -ToolsDir $tools
        $linux.Script | Should Match '-v "C:/Users/mason/source/repos/workstation_tools:/src:ro"'
        $linux.Script | Should Match 'node:22-bookworm bash /tools/tools_core_gate\.sh$'
        $linux.Script | Should Match 'workstation-tools-npm-cache:/root/.npm'
        $win = Get-GateJob -Gate 'tools-core-win' -Settings (Get-StreamSettings) -ToolsDir $tools
        $win.Script | Should Match 'cd /d "C:\\Users\\mason\\source\\repos\\workstation_tools\\core"'
        $win.Script | Should Match 'call npx vitest run'
    }
    It 'runs Karma on Linux with Chromium and the npm cache volume' {
        $job = Get-GateJob -Gate 'ky-ui-linux' -Settings (Get-StreamSettings) -ToolsDir $tools
        $job.Script | Should Match '-v "C:/Users/mason/source/repos/knottyyoga/ui:/src:ro"'
        $job.Script | Should Match 'GATE_CHROMIUM=1'
        $job.Script | Should Match '"GATE_STEP_1=test=npx ng test --watch=false --browsers=ChromeHeadlessNoSandbox"'
        $job.Script | Should Match 'workstation-tools-npm-cache:/root/.npm'
    }
}

Describe 'Windows gates' {
    It 'builds each target on its own line with -j 12 and runs the tests' {
        $job = Get-GateJob -Gate 'ky-win' -Settings (Get-StreamSettings) -ToolsDir $tools -Running @()
        $job.Script | Should Match 'cmake --build \. -j 12 --target knottyyoga_tests'
        $job.Script | Should Match 'cmake --build \. -j 12 --target knottyyoga_the_server'
        $job.Script | Should Match '\.\\knottyyoga_tests\.exe --gtest_brief=1\r?\n'
        $job.Script | Should Match 'echo HONUWARE pinned'
    }
    It 'skips a program that is running from the build folder, instead of failing to link it' {
        $job = Get-GateJob -Gate 'ky-win' -Settings (Get-StreamSettings) -ToolsDir $tools -Running @('knottyyoga_the_server')
        $job.Script | Should Match 'echo STEP knottyyoga_the_server skipped running from this build folder'
        $job.Script | Should Not Match '--target knottyyoga_the_server'
    }
    It 'never reconfigures your own checkout: configures only when there is no build folder yet' {
        $job = Get-GateJob -Gate 'ky-win' -Settings (Get-StreamSettings) -ToolsDir $tools -Running @()
        $job.Script | Should Match 'goto configured\r?\ncmake --preset x64-Debug\r?\n'
        $job.Script | Should Not Match 'FETCHCONTENT_SOURCE_DIR_HONUWARE='
    }
    It 'builds a co-dev stream against its honuware worktree, reconfiguring when the cache differs' {
        $dir = New-StreamFile @{ name = 'a'; repos = @{ knottyyoga = (Join-Path $TestDrive 'ky\a'); server_components = 'C:\Users\mason\wt\hw\a' }; honuwareCoDev = $true }
        $job = Get-GateJob -Gate 'ky-win' -Settings (Get-StreamSettings -StreamFile (Join-Path $dir 'stream.json')) -ToolsDir $tools -Running @()
        $job.Script | Should Match 'cmake --preset x64-Debug "-DFETCHCONTENT_SOURCE_DIR_HONUWARE=C:/Users/mason/wt/hw/a"'
        $job.Script | Should Not Match 'goto configured\r?\ncmake'
        Remove-Item $dir -Recurse -Force
    }
    It 'puts a stream back on the pinned honuware, and skips configuring once the cache agrees' {
        $slot = Join-Path $TestDrive 'ky\b'
        $cache = Join-Path $slot 'server\knottyyoga_server\out\build\x64-Debug'
        New-Item -ItemType Directory -Force $cache | Out-Null
        Set-Content (Join-Path $cache 'CMakeCache.txt') "FETCHCONTENT_SOURCE_DIR_HONUWARE:PATH=C:/Users/mason/wt/hw/b"
        $dir = New-StreamFile @{ name = 'b'; repos = @{ knottyyoga = $slot } }
        $settings = Get-StreamSettings -StreamFile (Join-Path $dir 'stream.json')
        $job = Get-GateJob -Gate 'ky-win' -Settings $settings -ToolsDir $tools -Running @()
        $job.Script | Should Match 'cmake --preset x64-Debug "-DFETCHCONTENT_SOURCE_DIR_HONUWARE="\r?\n'
        $job.Script | Should Not Match 'goto configured\r?\ncmake'
        Set-Content (Join-Path $cache 'CMakeCache.txt') "FETCHCONTENT_SOURCE_DIR_HONUWARE:PATH="
        $again = Get-GateJob -Gate 'ky-win' -Settings $settings -ToolsDir $tools -Running @()
        $again.Script | Should Match 'goto configured\r?\ncmake --preset'
        Remove-Item $dir -Recurse -Force
    }
    It 'runs the ui''s own node tests (stream settings) after Karma, lint and build' {
        $win = Get-GateJob -Gate 'ky-ui-win' -Settings (Get-StreamSettings) -ToolsDir $tools
        $win.Script | Should Match 'call npm run test:tools'
        $linux = Get-GateJob -Gate 'ky-ui-linux' -Settings (Get-StreamSettings) -ToolsDir $tools
        $linux.Script | Should Match '"GATE_STEP_2=tools=npm run test:tools"'
    }
    It 'passes a test filter to the test program' {
        $job = Get-GateJob -Gate 'hw-win' -Settings (Get-StreamSettings) -Filter 'CsrfGuard*' -ToolsDir $tools
        $job.Script | Should Match '\.\\honuware_test_runner\.exe --gtest_brief=1 --gtest_filter=CsrfGuard\*'
    }
}

Describe 'The .cmd step reporting, run for real' {
    It 'runs every step, reports each exit code (a negative one too) and fails the script' {
        $dir = Join-Path ([IO.Path]::GetTempPath()) ('workstation_tools_cmd_' + [guid]::NewGuid().ToString('N'))
        New-Item -ItemType Directory -Force $dir | Out-Null
        $script = New-AngularWindowsScript $dir @('first=cmd /c exit 0', 'second=cmd /c exit 3', 'third=cmd /c exit -1')
        Set-Content (Join-Path $dir 'gate.cmd') $script -Encoding ASCII
        $output = cmd /c "`"$(Join-Path $dir 'gate.cmd')`"" 2>&1
        $code = $LASTEXITCODE
        # The STEP lines wst gate reads (core\src\gatelog.ts; gatelog.test.ts reads them too).
        $steps = @($output | ForEach-Object { if ("$_" -match '^STEP (\S+) exit=(-?\d+)') { "$($Matches[1])=$($Matches[2])" } })
        ($steps -join ',') | Should Be 'first=0,second=3,third=-1'
        $code | Should Be 1
        Remove-Item $dir -Recurse -Force
    }
}
