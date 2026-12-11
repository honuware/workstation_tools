# The gates: what each heavy job runs, for your own checkouts or for a stream's worktrees.
#
# A stream's settings come from stream.json in its slot's worktree (written by new_slot in
# the plan's 2.2; checkout_item sets priority for the work item in the slot). Without one,
# the gates run against your checkouts in source\repos, with the Docker volumes they use
# today. stream.json fields read here (all optional):
#   name           the stream's name, used in logs and container names
#   priority       the work item's priority, 1 (Urgent) to 5 (Someday); default 3 (Normal)
#   repos          folder per repo: knottyyoga, server_components, communityfinder,
#                  honuware-web-components, creator_studio
#   honuwareCoDev  true: the apps build against repos.server_components, not the pin
#   linuxVolumes   Docker build volume per gate (keys as in $DefaultVolumes below)
#   cpus           how many CPUs a build may use (default 12, measured in 0.2)
Set-StrictMode -Version 2.0

$script:VsDevCmd = 'C:\Program Files\Microsoft Visual Studio\18\Community\Common7\Tools\VsDevCmd.bat'
$script:ReposRoot = 'C:\Users\mason\source\repos'
$script:DefaultVolumes = [ordered]@{
    'knottyyoga-pinned'      = 'knottyyoga-linux-build-pinned'
    'knottyyoga-codev'       = 'knottyyoga-linux-build'
    'communityfinder-pinned' = 'communityfinder-linux-build-pinned'
    'communityfinder-codev'  = 'communityfinder-linux-build'
    'honuware'               = 'honuware-linux-build'
    'obs_probe'              = 'creator-studio-obs-probe-linux-build'
    'honuware-asan'          = 'honuware-linux-build-asan'
    'knottyyoga-asan'        = 'knottyyoga-linux-build-asan'
    'npm-cache'              = 'workstation-tools-npm-cache'
}

# name = what it builds and runs. Groups expand to several gates, run one at a time.
$script:Gates = [ordered]@{
    'ky-win'      = 'knottyyoga C++ on Windows: the tests and the four programs'
    'ky-linux'    = 'knottyyoga C++ on Linux (Docker): the tests and the four programs'
    'ky-ui-win'   = 'knottyyoga Angular on Windows: Karma, lint, build'
    'ky-ui-linux' = 'knottyyoga Angular on Linux (Docker): Karma'
    'hw-win'      = 'honuware on Windows: build and tests'
    'hw-linux'    = 'honuware on Linux (Docker): build and tests'
    'cf-win'      = 'CommunityFinder C++ on Windows: the tests and the four programs'
    'cf-linux'    = 'CommunityFinder C++ on Linux (Docker): the tests and the four programs'
    'cf-ui-win'   = 'CommunityFinder Angular on Windows: Vitest, build'
    'cf-ui-linux' = 'CommunityFinder Angular on Linux (Docker): Vitest'
    'hwui-win'    = '@honuware/ui on Windows: Karma, lint, build'
    'hwui-linux'  = '@honuware/ui on Linux (Docker): Karma, lint, build'
    'obs-win'     = 'creator_studio obs_probe on Windows: build and tests'
    'obs-linux'   = 'creator_studio obs_probe on Linux (Docker): build and tests'
    # The kernel (plan 7.1): workstation_tools\core's type check and vitest suite.
    'tools-core-win'   = 'workstation_tools kernel on Windows: tsc, vitest'
    'tools-core-linux' = 'workstation_tools kernel on Linux (Docker): tsc, vitest'
    # The sanitizer gates (plan 6b.5, 6d.1): clang with AddressSanitizer and UBSan, each on its
    # own volume; honuware's also runs its libFuzzer targets for a minute each.
    'hw-asan'     = 'honuware on Linux with ASan and UBSan (clang): tests, then each fuzzer for 60 s'
    'ky-asan'     = 'knottyyoga C++ on Linux with ASan and UBSan (clang): the tests'
    # The night checks (plan 6b.5, 6d.2): each writes its line to the Night report (gate.ps1 does it,
    # checks\shared\record-night.mts). Linux ones run on your checkout and its warm volume; the ones
    # that need a running site use a slot's server and scratch database (default: slot b).
    'night-random-cpp'      = 'night: knottyyoga C++ tests in random order (Linux): --gtest_shuffle --gtest_repeat=3'
    'night-random-ui'       = 'night: knottyyoga Karma in random order (Linux): two seeds'
    'night-clock-edges'     = 'night: knottyyoga clock edges (Linux): ClockEdgeTest.*'
    'night-static'          = 'night: static checks: semgrep, house rules, gitleaks, npm audit, cppcheck, trivy'
    'night-passive-scan'    = 'night: OWASP ZAP baseline against the slot''s server'
    'night-slow-queries'    = 'night: the ten slowest queries (pg_stat_statements)'
    'night-public-pages'    = 'night: Lighthouse on the public pages, against the budget'
    'night-mutation'        = 'night: Stryker on the UI files an item changed'
    'night-monkey-crawl'    = 'night: Playwright monkey crawl of the slot''s site'
    'night-data-health'     = 'night: the data health queries on the slot''s database'
    'night-races'           = 'night: races (last spot, Pay twice, two admins), then data health'
    'night-api-fuzz'        = 'night: the API fuzzer, every route as every role'
    'night-network-faults'  = 'night: Toxiproxy faults during a purchase and a booking'
}
$script:Groups = [ordered]@{
    'ky'    = @('ky-win', 'ky-linux', 'ky-ui-win', 'ky-ui-linux')
    'ky-cpp' = @('ky-win', 'ky-linux')
    'ky-ui' = @('ky-ui-win', 'ky-ui-linux')
    'hw'    = @('hw-win', 'hw-linux')
    'cf'    = @('cf-win', 'cf-linux', 'cf-ui-win', 'cf-ui-linux')
    'hwui'  = @('hwui-win', 'hwui-linux')
    'obs'   = @('obs-win', 'obs-linux')
    'tools-core' = @('tools-core-win', 'tools-core-linux')
    # An item's gates (OQ-40, 6e.2): Linux only; the repo notes' `gates` name these. Windows runs
    # once a night on master instead (nightly\windows.mts, or this group by hand).
    'ky-item'     = @('ky-linux', 'ky-ui-linux')
    'cf-item'     = @('cf-linux', 'cf-ui-linux')
    'hw-item'     = @('hw-linux')
    'hwui-item'   = @('hwui-linux')
    'tools-item'  = @('tools-core-linux')
    'nightly-win' = @('hw-win', 'ky-win', 'ky-ui-win', 'cf-win', 'cf-ui-win', 'hwui-win')
    'night' = @('night-random-cpp', 'night-random-ui', 'night-clock-edges', 'night-static', 'night-passive-scan', 'night-slow-queries',
        'night-public-pages', 'night-mutation', 'night-monkey-crawl', 'night-data-health', 'night-races', 'night-api-fuzz', 'night-network-faults')
}

# Each night gate: the Night report's name for it, what reads its log, and (for the ones that are
# a node script) the folder under checks\ whose run.mts it runs.
$script:NightGates = @{
    'night-random-cpp'     = @{ Check = 'tests in random order'; Kind = 'gtest' }
    'night-random-ui'      = @{ Check = 'tests in random order (Karma)'; Kind = 'karma' }
    'night-clock-edges'    = @{ Check = 'clock edges'; Kind = 'gtest' }
    'night-static'         = @{ Check = 'static checks'; Kind = 'night'; Script = 'static-checks' }
    'night-passive-scan'   = @{ Check = 'passive security scan'; Kind = 'night'; Script = 'passive-scan' }
    'night-slow-queries'   = @{ Check = 'slow queries'; Kind = 'night'; Script = 'slow-queries' }
    'night-public-pages'   = @{ Check = 'public pages'; Kind = 'night'; Script = 'public-pages' }
    'night-mutation'       = @{ Check = 'mutation'; Kind = 'night'; Script = 'mutation' }
    'night-monkey-crawl'   = @{ Check = 'monkey crawl'; Kind = 'night'; Script = 'monkey-crawl' }
    'night-data-health'    = @{ Check = 'data health'; Kind = 'night'; Script = 'data-health' }
    'night-races'          = @{ Check = 'races'; Kind = 'night'; Script = 'races' }
    'night-api-fuzz'       = @{ Check = 'api fuzzer'; Kind = 'night'; Script = 'api-fuzzer' }
    'night-network-faults' = @{ Check = 'network faults'; Kind = 'night'; Script = 'network-faults' }
}
$script:DefaultNightSlot = 'C:\Users\mason\wt\ky\b'

function Get-NightInfo([string]$Gate) {
    # $null for a gate that isn't a night check.
    if ($script:NightGates.ContainsKey($Gate)) { [pscustomobject]$script:NightGates[$Gate] } else { $null }
}

function New-NightScript {
    <# A .cmd that runs a night check's run.mts in the slot's folder and prints STEP and its exit code. #>
    param([string]$ToolsDir, [string]$Folder, [string]$SlotFolder, [string[]]$ExtraArgs = @())
    $run = Join-Path $ToolsDir "checks\$Folder\run.mts"
    $extra = $(if ($ExtraArgs.Count) { ' ' + ($ExtraArgs -join ' ') } else { '' })
    @('@echo off', "cd /d `"$ToolsDir`"",
        "node --no-warnings --experimental-strip-types `"$run`" --slot `"$SlotFolder`"$extra",
        'set CODE=%ERRORLEVEL%', "echo STEP $Folder exit=%CODE%", 'exit /b %CODE%') -join "`r`n"
}

function Get-GateList { [pscustomobject]@{ Gates = $script:Gates; Groups = $script:Groups } }

function Get-DefaultVolume {
    # The Docker build volumes your own checkouts use; a slot's are these names ending -a, -b.
    $copy = [ordered]@{}
    foreach ($k in $script:DefaultVolumes.Keys) { $copy[$k] = $script:DefaultVolumes[$k] }
    $copy
}

function Resolve-GateNames([string[]]$Names) {
    $out = @()
    foreach ($n in $Names) {
        foreach ($part in ($n -split ',')) {
            $p = $part.Trim()
            if (-not $p) { continue }
            if ($script:Groups.Contains($p)) { $out += $script:Groups[$p] }
            elseif ($script:Gates.Contains($p)) { $out += $p }
            else { throw "Unknown gate '$p'. Gates: $($script:Gates.Keys -join ', '). Groups: $($script:Groups.Keys -join ', ')." }
        }
    }
    , $out
}

function Find-StreamFile([string]$Start) {
    # stream.json in -Start or a folder above it.
    if (-not $Start) { return $null }
    if ((Test-Path $Start -PathType Leaf) -and $Start -like '*.json') { return (Resolve-Path $Start).Path }
    $dir = (Resolve-Path $Start -ErrorAction SilentlyContinue)
    if (-not $dir) { throw "No such folder: $Start" }
    $dir = $dir.Path
    while ($dir) {
        $candidate = Join-Path $dir 'stream.json'
        if (Test-Path $candidate) { return $candidate }
        $parent = Split-Path $dir -Parent
        if ($parent -eq $dir) { break }
        $dir = $parent
    }
    $null
}

function Get-StreamSettings {
    param([string]$StreamFile, [string]$ReposRoot = $script:ReposRoot)
    $s = [ordered]@{
        Name          = 'master'
        Repos         = [ordered]@{
            'knottyyoga'              = Join-Path $ReposRoot 'knottyyoga'
            'server_components'       = Join-Path $ReposRoot 'server_components'
            'communityfinder'         = Join-Path $ReposRoot 'communityfinder'
            'honuware-web-components' = Join-Path $ReposRoot 'honuware-web-components'
            'creator_studio'          = Join-Path $ReposRoot 'creator_studio'
            'workstation_tools'       = Join-Path $ReposRoot 'workstation_tools'
        }
        HonuwareCoDev = $false
        Volumes       = [ordered]@{}
        Cpus          = 12
        Priority      = 3
        Repo          = ''
        Item          = ''
        Branch        = ''
        File          = $null
    }
    foreach ($k in $script:DefaultVolumes.Keys) { $s.Volumes[$k] = $script:DefaultVolumes[$k] }
    if ($StreamFile) {
        $j = Get-Content $StreamFile -Raw | ConvertFrom-Json
        $s.File = $StreamFile
        $props = @($j.PSObject.Properties.Name)
        if ($props -contains 'name' -and $j.name) { $s.Name = [string]$j.name }
        if ($props -contains 'repos' -and $j.repos) { foreach ($p in $j.repos.PSObject.Properties) { $s.Repos[$p.Name] = [string]$p.Value } }
        if ($props -contains 'honuwareCoDev') { $s.HonuwareCoDev = [bool]$j.honuwareCoDev }
        if ($props -contains 'linuxVolumes' -and $j.linuxVolumes) { foreach ($p in $j.linuxVolumes.PSObject.Properties) { $s.Volumes[$p.Name] = [string]$p.Value } }
        if ($props -contains 'cpus' -and $j.cpus) { $s.Cpus = [int]$j.cpus }
        foreach ($k in 'repo', 'item', 'branch') { if ($props -contains $k -and $j.$k) { $s[(Get-Culture).TextInfo.ToTitleCase($k)] = [string]$j.$k } }
        if ($props -contains 'priority' -and $null -ne $j.priority) {
            $p = 0
            if (-not [int]::TryParse([string]$j.priority, [ref]$p) -or $p -lt 1 -or $p -gt 5) {
                throw "stream.json's priority must be 1 (Urgent) to 5 (Someday), not '$($j.priority)': $StreamFile"
            }
            $s.Priority = $p
        }
    }
    [pscustomobject]$s
}

function ConvertTo-DockerPath([string]$Path) { $Path.TrimEnd('\') -replace '\\', '/' }

function Get-CpuSet([int]$Cpus) { '0-' + ($Cpus - 1) }

function Get-RunningFrom([string]$Folder) {
    # Program files running from under -Folder (your server or helper, say), by name.
    $prefix = $Folder.TrimEnd('\') + '\'
    @(Get-CimInstance Win32_Process -Property Name, ExecutablePath |
        Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase) } |
        ForEach-Object { [IO.Path]::GetFileNameWithoutExtension($_.Name) })
}

function New-WindowsCppScript {
    <# A .cmd that configures if needed, builds each target on its own line, runs the tests,
       and prints STEP <name> exit=<code> after each step. #>
    param(
        [string]$SourceDir, [string]$TestsTarget, [string]$TestsDir, [string]$TestsExe,
        [string[]]$Programs = @(), [string[]]$Running = @(), [int]$Cpus = 12,
        [string]$Filter, [switch]$ReportHonuware,
        # A stream's app build: which honuware to build against, '' for the pinned commit.
        # Reconfigures when the build folder's cache says otherwise (a slot's next work item
        # may differ). Your own checkouts never pass this, so your cache is never touched.
        [AllowNull()][string]$HonuwareSource, [switch]$SetHonuware
    )
    $build = Join-Path $SourceDir 'out\build\x64-Debug'
    $configure = 'cmake --preset x64-Debug'
    $forceConfigure = $false
    if ($SetHonuware) {
        $want = $(if ($HonuwareSource) { $HonuwareSource.TrimEnd('\') -replace '\\', '/' } else { '' })
        $configure += " `"-DFETCHCONTENT_SOURCE_DIR_HONUWARE=$want`""
        $have = Get-CacheValue (Join-Path $build 'CMakeCache.txt') 'FETCHCONTENT_SOURCE_DIR_HONUWARE'
        $forceConfigure = ([string]$have -ne $want)
    }
    $lines = @(
        '@echo off'
        "call `"$script:VsDevCmd`" -arch=x64 -host_arch=x64 >nul 2>&1"
        'set FAILED=0'
        "cd /d `"$SourceDir`""
    )
    if (-not $forceConfigure) { $lines += "if exist `"$build\CMakeCache.txt`" goto configured" }
    $lines += @(
        $configure
        'set CODE=%ERRORLEVEL%'
        'echo STEP configure exit=%CODE%'
        'if not "%CODE%"=="0" exit /b 1'
        ':configured'
        "cd /d `"$build`""
    )
    if ($ReportHonuware) {
        $lines += "set HW_LOCAL="
        $lines += "for /f `"tokens=1* delims==`" %%a in ('findstr /b /c:`"FETCHCONTENT_SOURCE_DIR_HONUWARE:`" `"$build\CMakeCache.txt`"') do set HW_LOCAL=%%b"
    }
    $targets = $(if ($TestsTarget) { @($TestsTarget) } else { @() })
    foreach ($t in $targets) {
        $lines += "cmake --build . -j $Cpus --target $t"
        $lines += 'set CODE=%ERRORLEVEL%'
        $lines += "echo STEP $t exit=%CODE%"
        $lines += 'if not "%CODE%"=="0" set FAILED=1'
        $lines += 'if not "%CODE%"=="0" goto programs'
    }
    if (-not $TestsTarget) {
        $lines += "cmake --build . -j $Cpus"
        $lines += 'set CODE=%ERRORLEVEL%'
        $lines += 'echo STEP build exit=%CODE%'
        $lines += 'if not "%CODE%"=="0" set FAILED=1'
        $lines += 'if not "%CODE%"=="0" goto programs'
    }
    $filterArg = $(if ($Filter) { " --gtest_filter=$Filter" } else { '' })
    $lines += "cd /d `"$TestsDir`""
    $lines += ".\$TestsExe --gtest_brief=1$filterArg"
    $lines += 'set CODE=%ERRORLEVEL%'
    $lines += 'echo STEP tests exit=%CODE%'
    $lines += 'if not "%CODE%"=="0" set FAILED=1'
    $lines += ':programs'
    $lines += "cd /d `"$build`""
    foreach ($p in $Programs) {
        if ($Running -contains $p) {
            # Its program file is in use (your server, say), so linking it would fail.
            $lines += "echo STEP $p skipped running from this build folder"
            continue
        }
        $lines += "cmake --build . -j $Cpus --target $p"
        $lines += 'set CODE=%ERRORLEVEL%'
        $lines += "echo STEP $p exit=%CODE%"
        $lines += 'if not "%CODE%"=="0" set FAILED=1'
    }
    if ($ReportHonuware) {
        $lines += 'if defined HW_LOCAL echo HONUWARE local %HW_LOCAL%'
        $lines += "if not defined HW_LOCAL for /f %%s in ('git -C `"$build\_deps\honuware-src`" rev-parse --short HEAD 2^>nul') do echo HONUWARE pinned %%s"
    }
    $lines += 'exit /b %FAILED%'
    $lines -join "`r`n"
}

function Get-CacheValue([string]$CacheFile, [string]$Name) {
    # A CMakeCache.txt entry's value (NAME:TYPE=value), $null when there's no cache or entry.
    if (-not (Test-Path $CacheFile)) { return $null }
    # ReadAllLines, not ReadLines: returning mid-loop would leave the file open (and locked).
    foreach ($line in [IO.File]::ReadAllLines($CacheFile)) {
        if ($line -match ('^' + [regex]::Escape($Name) + ':[A-Z]+=(.*)$')) { return $Matches[1] }
    }
    $null
}

function New-AngularWindowsScript {
    param([string]$UiDir, [string[]]$Steps)   # Steps: "name=command"
    $lines = @('@echo off', 'set FAILED=0', "cd /d `"$UiDir`"")
    foreach ($s in $Steps) {
        $name, $command = $s -split '=', 2
        $lines += "call $command"
        $lines += 'set CODE=%ERRORLEVEL%'
        $lines += "echo STEP $name exit=%CODE%"
        $lines += 'if not "%CODE%"=="0" set FAILED=1'
    }
    $lines += 'exit /b %FAILED%'
    $lines -join "`r`n"
}

function Get-ContainerName([string]$Gate, [string]$Stream) {
    ('wq-' + $Gate + '-' + $Stream).ToLower() -replace '[^a-z0-9_.-]+', '-'
}

function New-DockerScript {
    param([string[]]$DockerArgs)
    @('@echo off', ('docker run --rm ' + ($DockerArgs -join ' '))) -join "`r`n"
}

function Get-GateJob {
    <# Label, the .cmd text and the container name for one gate. #>
    param(
        [Parameter(Mandatory = $true)][string]$Gate,
        [Parameter(Mandatory = $true)]$Settings,
        [string]$Filter,
        [string]$ToolsDir = (Split-Path -Parent $PSScriptRoot),
        [string[]]$Running   # tests pass this instead of looking at the machine
    )
    $repos = $Settings.Repos
    $cpus = $Settings.Cpus
    $cpuset = Get-CpuSet $cpus
    $container = Get-ContainerName $Gate $Settings.Name
    $linuxTools = (ConvertTo-DockerPath (Join-Path $ToolsDir 'queue\linux')) + ':/tools:ro'
    $filterArg = $(if ($Filter) { " --gtest_filter=$Filter" } else { '' })

    $app = {
        param([string]$Repo, [string]$ServerFolder, [string]$Name, [string]$TestsName, [string[]]$Programs, [string]$Image, [string]$BuildFunction, [string]$VolumeKey, [string]$Platform, [string]$Extra = '')
        $server = Join-Path $repos[$Repo] 'server'
        if ($Platform -eq 'win') {
            $source = Join-Path $server $ServerFolder
            $build = Join-Path $source 'out\build\x64-Debug'
            $running = $(if ($null -ne $Running) { $Running } else { Get-RunningFrom $build })
            return @{
                Label  = "$Name Windows"
                Script = New-WindowsCppScript -SourceDir $source -TestsTarget $TestsName -TestsDir (Join-Path $build 'test') -TestsExe "$TestsName.exe" `
                    -Programs $Programs -Running $running -Cpus $cpus -Filter $Filter -ReportHonuware `
                    -SetHonuware:([bool]$Settings.File) -HonuwareSource $(if ($Settings.HonuwareCoDev) { $repos['server_components'] } else { '' })
                Container = $null
            }
        }
        $volume = $Settings.Volumes["$VolumeKey-$(if ($Settings.HonuwareCoDev) { 'codev' } else { 'pinned' })"]
        $dockerArgs = @("--name $container", '--network knotty-net', "--cpuset-cpus=$cpuset",
            "-v `"$(ConvertTo-DockerPath $server):/src`"")
        if ($Settings.HonuwareCoDev) {
            $dockerArgs += "-v `"$(ConvertTo-DockerPath $repos['server_components']):/honuware`""
            $dockerArgs += '-e HONUWARE_SRC_DIR=/honuware'
        }
        $dockerArgs += @('-v honuware-conan2:/root/.conan2', "-v ${volume}:/build", "-v `"$linuxTools`"",
            '-e HONUWARE_DB_SSLMODE=disable', "-e GATE_BUILD_FUNCTION=$BuildFunction",
            "-e GATE_TESTS=$TestsName", "-e `"GATE_PROGRAMS=$($Programs -join ' ')`"", '-w /src',
            $Image, "bash /tools/app_gate.sh$filterArg$Extra")
        @{ Label = "$Name Linux"; Script = New-DockerScript $dockerArgs; Container = $container }
    }

    $angularLinux = {
        param([string]$UiDir, [string]$Name, [bool]$Chromium, [string[]]$Steps)
        $dockerArgs = @("--name $container", "--cpuset-cpus=$cpuset", "-v `"$(ConvertTo-DockerPath $UiDir):/src:ro`"",
            "-v `"$linuxTools`"", "-v $($Settings.Volumes['npm-cache']):/root/.npm",
            "-e GATE_CHROMIUM=$(if ($Chromium) { 1 } else { 0 })")
        $i = 1
        foreach ($s in $Steps) { $dockerArgs += "-e `"GATE_STEP_$i=$s`""; $i++ }
        $dockerArgs += @('node:22-bookworm', 'bash /tools/angular_gate.sh')
        @{ Label = "$Name Linux"; Script = New-DockerScript $dockerArgs; Container = $container }
    }

    $sanitizer = {
        # A sanitizer gate: builds the sanitizer image (cached after the first time), then runs
        # sanitizer_gate.sh in it with the repo at /src and the gate's own volume at /build.
        param([string]$Project, [string]$SourceDir, [string]$VolumeKey, [string]$Name)
        $linuxDir = Join-Path $ToolsDir 'queue\linux'
        $dockerArgs = @("--name $container", '--network knotty-net', "--cpuset-cpus=$cpuset",
            "-v `"$(ConvertTo-DockerPath $SourceDir):/src`"")
        if ($Project -eq 'knottyyoga' -and $Settings.HonuwareCoDev) {
            $dockerArgs += "-v `"$(ConvertTo-DockerPath $repos['server_components']):/honuware`""
            $dockerArgs += '-e HONUWARE_SRC_DIR=/honuware'
        }
        $dockerArgs += @('-v honuware-conan2:/root/.conan2', "-v $($Settings.Volumes[$VolumeKey]):/build",
            "-v `"$linuxTools`"", '-e HONUWARE_DB_SSLMODE=disable', "-e GATE_PROJECT=$Project", '-w /src',
            'honuware_sanitizer_build:latest', "bash /tools/sanitizer_gate.sh$filterArg")
        $script = @('@echo off',
            "docker build -q -t honuware_sanitizer_build:latest -f `"$linuxDir\sanitizer.Dockerfile`" `"$linuxDir`" >nul",
            'if errorlevel 1 (echo STEP image exit=1& exit /b 1)',
            ('docker run --rm ' + ($dockerArgs -join ' '))) -join "`r`n"
        @{ Label = "$Name sanitizers"; Script = $script; Container = $container }
    }

    $kyPrograms = @('knottyyoga_database_helper', 'knottyyoga_helper', 'knottyyoga_test_helper', 'knottyyoga_the_server')
    $cfPrograms = @('communityfinder_database_helper', 'communityfinder_helper', 'communityfinder_test_helper', 'communityfinder_server')
    $kyUi = Join-Path $repos['knottyyoga'] 'ui'
    $cfUi = Join-Path $repos['communityfinder'] 'ui'
    $hwui = $repos['honuware-web-components']
    $obs = Join-Path $repos['creator_studio'] 'tools\obs_probe'
    $hw = $repos['server_components']

    $job = switch ($Gate) {
        'ky-win' { & $app 'knottyyoga' 'knottyyoga_server' 'knottyyoga' 'knottyyoga_tests' $kyPrograms '' '' '' 'win' }
        'ky-linux' { & $app 'knottyyoga' 'knottyyoga_server' 'knottyyoga' 'knottyyoga_tests' $kyPrograms 'knottyyoga_build:latest' 'knotty_yoga_build' 'knottyyoga' 'linux' }
        'cf-win' { & $app 'communityfinder' 'communityfinder_server' 'CommunityFinder' 'communityfinder_tests' $cfPrograms '' '' '' 'win' }
        'cf-linux' { & $app 'communityfinder' 'communityfinder_server' 'CommunityFinder' 'communityfinder_tests' $cfPrograms 'communityfinder_build:latest' 'cf_build' 'communityfinder' 'linux' }
        'hw-win' {
            @{ Label = 'honuware Windows'; Container = $null
                Script = New-WindowsCppScript -SourceDir $hw -TestsDir (Join-Path $hw 'out\build\x64-Debug') -TestsExe 'honuware_test_runner.exe' -Cpus $cpus -Filter $Filter }
        }
        'hw-linux' {
            $dockerArgs = @("--name $container", '--network knotty-net', "--cpuset-cpus=$cpuset", "-v `"$(ConvertTo-DockerPath $hw):/src`"",
                '-v honuware-conan2:/root/.conan2', "-v $($Settings.Volumes['honuware']):/build", '-e HONUWARE_DB_SSLMODE=disable', '-w /src',
                'honuware_build:latest', "bash docker/build_and_test.sh$filterArg")
            @{ Label = 'honuware Linux'; Script = New-DockerScript $dockerArgs; Container = $container }
        }
        'hw-asan' { & $sanitizer 'honuware' $hw 'honuware-asan' 'honuware' }
        'ky-asan' { & $sanitizer 'knottyyoga' (Join-Path $repos['knottyyoga'] 'server') 'knottyyoga-asan' 'knottyyoga' }
        'obs-win' {
            @{ Label = 'obs_probe Windows'; Container = $null
                Script = New-WindowsCppScript -SourceDir $obs -TestsDir (Join-Path $obs 'out\build\x64-Debug\bin') -TestsExe 'obs_probe_tests.exe' -Cpus $cpus -Filter $Filter }
        }
        'obs-linux' {
            $dockerArgs = @("--name $container", "--cpuset-cpus=$cpuset", "-v `"$(ConvertTo-DockerPath $obs):/src`"",
                "-v $($Settings.Volumes['obs_probe']):/build", 'creator_studio_qt_build:latest', 'bash /src/docker/build_and_test.sh')
            @{ Label = 'obs_probe Linux'; Script = New-DockerScript $dockerArgs; Container = $container }
        }
        'ky-ui-win' {
            @{ Label = 'knottyyoga ui Windows'; Container = $null
                Script = New-AngularWindowsScript $kyUi @('test=npx ng test --watch=false --browsers=ChromeHeadless', 'lint=npx ng lint', 'build=npx ng build', 'tools=npm run test:tools') }
        }
        'ky-ui-linux' { & $angularLinux $kyUi 'knottyyoga ui' $true @('test=npx ng test --watch=false --browsers=ChromeHeadlessNoSandbox', 'tools=npm run test:tools') }
        'cf-ui-win' {
            @{ Label = 'CommunityFinder ui Windows'; Container = $null
                Script = New-AngularWindowsScript $cfUi @('test=npx ng test --watch=false', 'build=npx ng build') }
        }
        'cf-ui-linux' { & $angularLinux $cfUi 'CommunityFinder ui' $false @('test=npx ng test --watch=false') }
        'hwui-win' {
            @{ Label = '@honuware/ui Windows'; Container = $null
                Script = New-AngularWindowsScript $hwui @('test=npm test', 'lint=npm run lint', 'build=npm run build') }
        }
        'hwui-linux' { & $angularLinux $hwui '@honuware/ui' $true @('test=npm test', 'lint=npm run lint', 'build=npm run build') }
        'tools-core-win' {
            @{ Label = 'workstation_tools kernel Windows'; Container = $null
                Script = New-AngularWindowsScript (Join-Path $repos['workstation_tools'] 'core') @('npm-ci=npm ci --no-audit --no-fund', 'tsc=npx tsc -p tsconfig.json', 'vitest=npx vitest run') }
        }
        'tools-core-linux' {
            $dockerArgs = @("--name $container", "--cpuset-cpus=$cpuset", "-v `"$(ConvertTo-DockerPath $repos['workstation_tools']):/src:ro`"",
                "-v `"$linuxTools`"", "-v $($Settings.Volumes['npm-cache']):/root/.npm", 'node:22-bookworm', 'bash /tools/tools_core_gate.sh')
            @{ Label = 'workstation_tools kernel Linux'; Script = New-DockerScript $dockerArgs; Container = $container }
        }
        'night-random-cpp' {
            $j = & $app 'knottyyoga' 'knottyyoga_server' 'knottyyoga' 'knottyyoga_tests' @() 'knottyyoga_build:latest' 'knotty_yoga_build' 'knottyyoga' 'linux' ' --gtest_shuffle --gtest_repeat=3'
            $j.Label = 'night: tests in random order (C++)'; $j
        }
        'night-clock-edges' {
            $j = & $app 'knottyyoga' 'knottyyoga_server' 'knottyyoga' 'knottyyoga_tests' @() 'knottyyoga_build:latest' 'knotty_yoga_build' 'knottyyoga' 'linux' ' --gtest_filter=ClockEdgeTest.*'
            $j.Label = 'night: clock edges'; $j
        }
        'night-random-ui' {
            $j = & $angularLinux $kyUi 'night: tests in random order (Karma)' $true @(
                'seed1=npx ng test --watch=false --browsers=ChromeHeadlessNoSandbox --karma-config=/tools/karma-random.conf.js',
                'seed2=npx ng test --watch=false --browsers=ChromeHeadlessNoSandbox --karma-config=/tools/karma-random.conf.js')
            $j.Label = 'night: tests in random order (Karma)'; $j
        }
        default {
            $night = Get-NightInfo $Gate
            if (-not $night -or -not $night.Script) { throw "Unknown gate '$Gate'." }
            $slotFolder = $(if ($Settings.File) { Split-Path -Parent $Settings.File } else { $script:DefaultNightSlot })
            @{ Label = "night: $($night.Check)"; Container = $null; Script = New-NightScript -ToolsDir $ToolsDir -Folder $night.Script -SlotFolder $slotFolder }
        }
    }
    [pscustomobject]@{ Gate = $Gate; Label = $job.Label; Script = $job.Script; Container = $job.Container; Night = (Get-NightInfo $Gate) }
}

Export-ModuleMember -Function Get-NightInfo, New-NightScript, Get-GateList, Get-DefaultVolume,Resolve-GateNames, Find-StreamFile, Get-StreamSettings, Get-GateJob, Get-ContainerName,
    New-WindowsCppScript, New-AngularWindowsScript
