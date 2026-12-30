---
fileClass: Repo
project: "[[Knotty Yoga]]"
short_name: ky
folder: C:\Users\mason\source\repos\knottyyoga
remote: https://github.com/honuware/knottyyoga.git
host: GitHub
production: true
main_branch: master
git_access: commit
ci: "GitHub Actions: checks on GitHub's machines, the nightly and releases on this PC (runner github-runner)"
gates: ky-item
slots: 4
server_port: 18080
ng_serve_port: 4200
walkthrough_port: 4300
database: knottyyoga
database_prefix: stream_ky
linux_volumes:
  - knottyyoga-pinned
  - knottyyoga-codev
ui_folder: ui
migrations: server/knottyyoga_server/src/business_logic/migration/app_migrations.cpp
server_program: server\knottyyoga_server\out\build\x64-Debug\knottyyoga_the_server.exe
database_helper: server\knottyyoga_server\out\build\x64-Debug\src\database_helper\knottyyoga_database_helper.exe
claude_md: CLAUDE.md
scheduler_program: server\knottyyoga_server\out\build\x64-Debug\src\scheduler\knottyyoga_helper.exe
cloud_images: knottyyoga_build:latest=server/docker/Dockerfile
setup: npm ci --no-audit --no-fund
make_database: node --no-warnings --experimental-strip-types {tools}\streams\slot-server.mts database {folder}
start: node --no-warnings --experimental-strip-types {tools}\streams\slot-server.mts start {folder}
stop: node --no-warnings --experimental-strip-types {tools}\streams\slot-server.mts stop {folder}
server_log: node --experimental-strip-types {tools}\streams\slot-server.mts logs {folder}
test_helper: node --experimental-strip-types {tools}\streams\slot-server.mts helper {folder}
database_host_variable: HONUWARE_DB_HOST
volume_names:
  - knottyyoga-pinned=knottyyoga-linux-build-pinned
  - knottyyoga-codev=knottyyoga-linux-build
  - knottyyoga-asan=knottyyoga-linux-build-asan
gates_read_beside:
  - "ky-ui-linux=server: server/knottyyoga_server/src/business_logic/assistant, server/knottyyoga_server/src/endpoints/assistant_tools"
---
## Gates

The build queue (`wst gate`, plan 8.3) reads this section: it fills in the placeholders, runs each gate's script, and reads the counts from the log with the patterns below. This section is the only definition of the gates; `gate.ps1` is a one-line shim for `wst gate`.

### Placeholders

| Placeholder | Filled with | Comes from |
|---|---|---|
| `{repo_folder}` | The knottyyoga checkout being built | stream.json `repos.knottyyoga` in a slot (slot `a`: `C:\Users\mason\wt\ky\a`); without a stream.json, this note's `folder` |
| `{repo_folder_docker}` | `{repo_folder}` with each `\` turned into `/` and no trailing slash | Derived |
| `{build_folder}` | `{repo_folder}\server\knottyyoga_server\out\build\x64-Debug` | Derived |
| `{honuware_folder_docker}` | The honuware checkout a co-dev build uses, slash form as above | stream.json `repos.server_components`; else the `server_components` note's `folder` |
| `{honuware_define}` | In a stream with `honuwareCoDev: true`: a space, then `"-DFETCHCONTENT_SOURCE_DIR_HONUWARE={honuware_folder_docker}"`. In a stream without it: a space, then `"-DFETCHCONTENT_SOURCE_DIR_HONUWARE="` (back to the pin). Without a stream.json: nothing | stream.json `honuwareCoDev` (default false), and whether there is a stream.json at all |
| `{codev_mounts}` | With `honuwareCoDev: true`: a space, then `-v "{honuware_folder_docker}:/honuware" -e HONUWARE_SRC_DIR=/honuware`. Otherwise nothing | stream.json `honuwareCoDev` |
| `{volume}` | The Linux build volume: the `knottyyoga-codev` entry with `honuwareCoDev: true`, else the `knottyyoga-pinned` entry (this note's `linux_volumes` lists the two keys) | stream.json `linuxVolumes`; defaults `knottyyoga-linux-build` (codev) and `knottyyoga-linux-build-pinned` (pinned). A slot's are the same names ending `-a` or `-b` |
| `{npm_cache_volume}` | The npm cache volume | stream.json `linuxVolumes.npm-cache`; default `workstation-tools-npm-cache` (machine-wide) |
| `{cpus}` | How many CPUs a build may use | stream.json `cpus`; default `12` (machine setting, measured in the plan's 0.2) |
| `{cpuset}` | `0-` followed by `{cpus}` minus one (`0-11`) | Derived |
| `{stream}` | The stream's name | stream.json `name`; without a stream.json, `master` |
| `{container}` | `wq-{gate}-{stream}`, lower-cased, each run of characters other than `a-z`, `0-9`, `_`, `.` and `-` turned into one `-` (`wq-ky-linux-a`) | Derived |
| `{tools_folder_docker}` | workstation_tools' folder, slash form (`C:/Users/mason/source/repos/workstation_tools`) | The folder `gate.ps1` runs from (the `workstation_tools` note's `folder`) |
| `{vsdevcmd}` | `C:\Program Files\Microsoft Visual Studio\18\Community\Common7\Tools\VsDevCmd.bat` | Machine setting |
| `{filter_arg}` | With a test filter: a space, then `--gtest_filter=` and the filter. Otherwise nothing | The caller (`wst gate --filter`) |
| `{karma_filter}` | With a test filter (`wst gate <ui gate> --filter <spec file or glob>`): a space, then `-e "GATE_INCLUDE=` and the filter and `"`; `angular_gate.sh` then runs only the `test` step, on those specs. Otherwise nothing | The caller (`wst gate --filter`) |
| `{tools_folder}` | workstation_tools' folder, as it is | The folder `wst` runs from |
| `{asan_volume}` | The sanitizer build volume: `knottyyoga-linux-build-asan` | stream.json `linuxVolumes.knottyyoga-asan`; else that default |
| `{night_slot}` | The slot a night check or a replay runs in: the stream.json's folder, else slot `b` (`C:\Users\mason\wt\ky\b`) | stream.json; the replay's `--slot` |
| `{check_folder}` | A night check's folder under `checks\` | The row's **Script** cell |
| `{replay_scripts}`, `{replay_commit}` | The findings' replay scripts, separated by a vertical bar (they run one after the other on one build), and the commit to build (empty: the slot as it is) | `wst replay` |

### Gates

| Gate | Platform | Steps (in order, each a command) | Count pattern | Floor | Notes |
|---|---|---|---|---|---|
| `ky-linux` | Linux: Docker, image `knottyyoga_build:latest` | The `docker run` in `#### ky-linux`. Inside it `app_gate.sh` runs: `tests` (`server/docker/build_and_test.sh`: build and run `knottyyoga_tests`), then each of the four programs built with `knotty_yoga_build`, then the `HONUWARE` line | gtest | 4800: `GATE_FLOOR` in the script (and `MIN_EXPECTED_TESTS` in `server/docker/build_and_test.sh`, for a filtered or hand run), checked inside the container against gtest's `[==========] Running N tests` line, skipped with a filter. Below it the script exits 1 and the result line ends `exit code 1` | Result label `knottyyoga Linux`. Network `knotty-net` (the Postgres container). The Conan volume `honuware-conan2` is shared by every app and honuware gate |
| `ky-ui-linux` | Linux: Docker, image `node:22-bookworm` | The `docker run` in `#### ky-ui-linux`. Inside it `angular_gate.sh` runs: `setup` (apt: `rsync`, `chromium`), a copy of `/src` to `/work` without `node_modules` and build output, `npm-ci`, then `test`: `npx ng test --watch=false --browsers=ChromeHeadlessNoSandbox` and `tools`: `npm run test:tools`, `build`: `npx ng build`, and `lint`: `npx ng lint`, which CI requires too (12/17: VAMP 1 was pushed with two lint errors) | Karma | None, as `ky-ui-win`. A failed `setup` or `npm-ci` ends the container before any test, so the log has no count and the gate fails | Result label `knottyyoga ui Linux`. The ui folder is mounted read-only |

An item's gates are the two above (`gates: ky-item`, OQ-40, plan 6e.2): Linux only. Windows runs once a night instead, below.

### Nightly on Windows

Once a night, on `master`, `workstation_tools\nightly\windows.mts` runs these at priority 5 (Someday), one after another, in the night worktree `C:\Users\mason\wt\ky\night` (group `nightly-win`, with honuware's, CommunityFinder's and @honuware/ui's). A night when `master` hasn't moved since the last one doesn't run and says so in the Night report. A failure becomes a `2 High` work item with the compiler's errors or the failing tests and the commits since the last green night, and is in the 9 AM summary. `gate.ps1 ky` still runs all four by hand.

| Gate | Platform | Steps (in order, each a command) | Count pattern | Floor | Notes |
|---|---|---|---|---|---|
| `ky-win` | Windows: `cmd.exe`, MSVC through VsDevCmd | The script in `#### ky-win`: 1. `configure` (only when needed, see below) 2. build `knottyyoga_tests` 3. `tests`: run `knottyyoga_tests.exe` 4. to 7. build `knottyyoga_database_helper`, `knottyyoga_helper`, `knottyyoga_test_helper`, `knottyyoga_the_server` 8. print the `HONUWARE` line | gtest | None. A log without a gtest summary fails (`no test count in the log`); a run that finds 0 tests passes | Result label `knottyyoga Windows`. A failed configure stops the gate; a failed test build skips step 3 but still builds the programs |
| `ky-ui-win` | Windows: `cmd.exe` | The script in `#### ky-ui-win`: 1. `test`: `npx ng test --watch=false --browsers=ChromeHeadless` 2. `lint`: `npx ng lint` 3. `build`: `npx ng build` 4. `tools`: `npm run test:tools` | Karma | None. A log without a Karma count fails; a Karma run that stopped part-way counts the specs it never ran as failed | Result label `knottyyoga ui Windows`. Runs in `{repo_folder}\ui` (this note's `ui_folder`). `test:tools` is `node --test`; only its exit code counts |

Every step prints `STEP {name} exit={code}`, and every step runs even when one before it failed, except where noted.

#### ky-win

```bat
@echo off
call "{vsdevcmd}" -arch=x64 -host_arch=x64 >nul 2>&1
set FAILED=0
cd /d "{repo_folder}\server\knottyyoga_server"
if exist "{build_folder}\CMakeCache.txt" goto configured
cmake --preset x64-Debug{honuware_define}
set CODE=%ERRORLEVEL%
echo STEP configure exit=%CODE%
if not "%CODE%"=="0" exit /b 1
:configured
cd /d "{build_folder}"
set HW_LOCAL=
for /f "tokens=1* delims==" %%a in ('findstr /b /c:"FETCHCONTENT_SOURCE_DIR_HONUWARE:" "{build_folder}\CMakeCache.txt"') do set HW_LOCAL=%%b
cmake --build . -j {cpus} --target knottyyoga_tests
set CODE=%ERRORLEVEL%
echo STEP knottyyoga_tests exit=%CODE%
if not "%CODE%"=="0" set FAILED=1
if not "%CODE%"=="0" goto programs
cd /d "{build_folder}\test"
.\knottyyoga_tests.exe --gtest_brief=1{filter_arg}
set CODE=%ERRORLEVEL%
echo STEP tests exit=%CODE%
if not "%CODE%"=="0" set FAILED=1
:programs
cd /d "{build_folder}"
cmake --build . -j {cpus} --target knottyyoga_database_helper
set CODE=%ERRORLEVEL%
echo STEP knottyyoga_database_helper exit=%CODE%
if not "%CODE%"=="0" set FAILED=1
cmake --build . -j {cpus} --target knottyyoga_helper
set CODE=%ERRORLEVEL%
echo STEP knottyyoga_helper exit=%CODE%
if not "%CODE%"=="0" set FAILED=1
cmake --build . -j {cpus} --target knottyyoga_test_helper
set CODE=%ERRORLEVEL%
echo STEP knottyyoga_test_helper exit=%CODE%
if not "%CODE%"=="0" set FAILED=1
cmake --build . -j {cpus} --target knottyyoga_the_server
set CODE=%ERRORLEVEL%
echo STEP knottyyoga_the_server exit=%CODE%
if not "%CODE%"=="0" set FAILED=1
if defined HW_LOCAL echo HONUWARE local %HW_LOCAL%
if not defined HW_LOCAL for /f %%s in ('git -C "{build_folder}\_deps\honuware-src" rev-parse --short HEAD 2^>nul') do echo HONUWARE pinned %%s
exit /b %FAILED%
```

Two parts of this script depend on the machine at the moment it's written, not on a placeholder:
- **The `if exist … goto configured` line is left out** in a stream (a stream.json was found) when the `FETCHCONTENT_SOURCE_DIR_HONUWARE` value in `{build_folder}\CMakeCache.txt` differs from the one `{honuware_define}` sets (`{honuware_folder_docker}` for co-dev, empty for the pin), so the build is reconfigured onto the right honuware. Without a stream.json the line is always there: your own checkout is configured only when it has no cache yet.
- **A program that is running from `{build_folder}`** (your server, say: any process whose program file is under that folder, by name) is not linked: its four lines become one, `echo STEP {program} skipped running from this build folder`, and the result line says `{program} not built (running from this build folder)` without failing.

#### ky-linux

```bat
@echo off
docker rm -f wst-scratch-{container} >nul 2>&1
docker run -d --rm --name wst-scratch-{container} --network knotty-net --tmpfs /data:mode=777 -e POSTGRES_USER=docker -e POSTGRES_PASSWORD=docker -v "{tools_folder_docker}/queue/linux:/tools:ro" postgres:13.1 bash /tools/test_databases.sh >nul
docker run --rm --name {container} --network knotty-net --cpuset-cpus={cpuset} -v "{repo_folder_docker}/server:/src"{codev_mounts} -v honuware-conan2:/root/.conan2 -v {volume}:/build -v wst-ccache:/ccache -v "{tools_folder_docker}/queue/linux:/tools:ro" -e HONUWARE_DB_SSLMODE=disable -e GATE_BUILD_FUNCTION=knotty_yoga_build -e GATE_TESTS=knottyyoga_tests -e "GATE_PROGRAMS=knottyyoga_database_helper knottyyoga_helper knottyyoga_test_helper knottyyoga_the_server" -e GATE_TEST_DATABASES=wst-scratch-{container} -e GATE_FLOOR=4800 -e "GATE_TOGETHER=PageHeadTest.ThePageTagsLookupCanBeRegisteredAndCleared:GetPageHeadTest.*:PageRouteTest.*" -w /src knottyyoga_build:latest bash /tools/app_gate.sh{filter_arg}
set CODE=%ERRORLEVEL%
docker rm -f wst-scratch-{container} >nul 2>&1
exit /b %CODE%
```
```sh
docker rm -f wst-scratch-{container} > /dev/null 2>&1
docker run -d --rm --name wst-scratch-{container} --network knotty-net --tmpfs /data:mode=777 -e POSTGRES_USER=docker -e POSTGRES_PASSWORD=docker -v "{tools_folder_docker}/queue/linux:/tools:ro" postgres:13.1 bash /tools/test_databases.sh > /dev/null
docker run --rm --name {container} --network knotty-net --cpuset-cpus={cpuset} -v "{repo_folder_docker}/server:/src"{codev_mounts} -v honuware-conan2:/root/.conan2 -v {volume}:/build -v wst-ccache:/ccache -v "{tools_folder_docker}/queue/linux:/tools:ro" -e HONUWARE_DB_SSLMODE=disable -e GATE_BUILD_FUNCTION=knotty_yoga_build -e GATE_TESTS=knottyyoga_tests -e "GATE_PROGRAMS=knottyyoga_database_helper knottyyoga_helper knottyyoga_test_helper knottyyoga_the_server" -e GATE_TEST_DATABASES=wst-scratch-{container} -e GATE_FLOOR=4800 -e "GATE_TOGETHER=PageHeadTest.ThePageTagsLookupCanBeRegisteredAndCleared:GetPageHeadTest.*:PageRouteTest.*" -w /src knottyyoga_build:latest bash /tools/app_gate.sh{filter_arg}
code=$?
docker rm -f wst-scratch-{container} > /dev/null 2>&1
exit $code
```


**The tests run in eight parts at once** (12/15/2026: 290 seconds became 36, with every test still run): `split_tests.sh` starts eight copies of the test program, each with its own Postgres in memory, all in the container `wst-scratch-{container}` that the script starts and removes. Your `knotty-postgres-docker` isn't used. With a filter, the old single run happens instead. `GATE_TOGETHER` names tests that still run in order, in a copy of their own: three honuware tests need an earlier one to have cleared the app's page titles. They're fixed in `server_components`; the setting goes once the app is pinned past that fix.

`app_gate.sh` (in `workstation_tools\queue\linux`) also relinks the test program and the four programs when the last gate on `{volume}` was stopped part-way (its `/build/.gate_running` marker is still there), and prints `HONUWARE local /honuware` in co-dev, else `HONUWARE pinned` and the short commit of each `honuware-src` under `/build`.

#### ky-ui-win

```bat
@echo off
set FAILED=0
cd /d "{repo_folder}\ui"
call npx ng test --watch=false --browsers=ChromeHeadless
set CODE=%ERRORLEVEL%
echo STEP test exit=%CODE%
if not "%CODE%"=="0" set FAILED=1
call npx ng lint
set CODE=%ERRORLEVEL%
echo STEP lint exit=%CODE%
if not "%CODE%"=="0" set FAILED=1
call npx ng build
set CODE=%ERRORLEVEL%
echo STEP build exit=%CODE%
if not "%CODE%"=="0" set FAILED=1
call npm run test:tools
set CODE=%ERRORLEVEL%
echo STEP tools exit=%CODE%
if not "%CODE%"=="0" set FAILED=1
exit /b %FAILED%
```

#### ky-ui-linux

```bat
@echo off
docker run --rm --name {container} --cpuset-cpus={cpuset} -v "{repo_folder_docker}/ui:/src:ro" -v "{tools_folder_docker}/queue/linux:/tools:ro" -v {npm_cache_volume}:/root/.npm{karma_filter} -e GATE_CHROMIUM=1 -e "GATE_STEP_1=test=npx ng test --watch=false --browsers=ChromeHeadlessNoSandbox" -e "GATE_STEP_2=tools=npm run test:tools" -e "GATE_STEP_3=build=npx ng build" -e "GATE_STEP_4=lint=npx ng lint" node:22-bookworm bash /tools/angular_gate.sh
```
```sh
docker run --rm --name {container} --cpuset-cpus={cpuset} -v "{repo_folder_docker}/ui:/src:ro" -v "{tools_folder_docker}/queue/linux:/tools:ro" -v {npm_cache_volume}:/root/.npm{karma_filter} -e GATE_CHROMIUM=1 -e "GATE_STEP_1=test=npx ng test --watch=false --browsers=ChromeHeadlessNoSandbox" -e "GATE_STEP_2=tools=npm run test:tools" -e "GATE_STEP_3=build=npx ng build" -e "GATE_STEP_4=lint=npx ng lint" node:22-bookworm bash /tools/angular_gate.sh
```


### Count patterns

Read by `core\src\gatelog.ts` (`readGateLog`); `tests\fixtures\*.log` are real logs they're tested on. Colour codes are removed from the log first. The kinds are tried in this order and the first one found decides: gtest, Karma's `TOTAL` line, Karma's last `Executed` line. Each count is the **last** match in the log; failed-test names are every match, without repeats.

```yaml
ansi: '\x1b\[[0-9;?]*[A-Za-z]'                                    # removed before anything is read
gtest_total: '(?m)^\[==========\] (\d+) tests? from \d+ test (?:suites?|cases?) ran'   # 1 = total
gtest_passed: '(?m)^\[  PASSED  \] (\d+) tests?\.'                 # 1 = passed (0 when absent)
gtest_failed: '(?m)^\[  FAILED  \] (\d+) tests?, listed below'     # 1 = failed (0 when absent)
gtest_skipped: '(?m)^\[  SKIPPED \] (\d+) tests?,'                 # 1 = skipped (0 when absent)
gtest_failed_names: '(?m)^\[  FAILED  \] ([A-Za-z_][\w/.]*)(?:, where .*)?\r?$'   # 1 = test name
karma_total: 'TOTAL: (?:(\d+) FAILED, )?(\d+) SUCCESS'             # 1 = failed (0 when absent), 2 = passed; total = 1 + 2
karma_executed: 'Executed (\d+) of (\d+)(?: \((\d+) FAILED\))?(?: \(skipped (\d+)\))?'
  # 4 = skipped. Without a TOTAL line it gives the counts: 2 = total, 3 = failed (0 when absent),
  # passed = 1 - failed; when 1 + skipped is under the total, the rest count as failed and the
  # result says "stopped after (1) of (2)".
karma_failed_names: '(?m)^\S.*?\) (.+?) FAILED\r?$'                # 1 = spec name, trimmed; names starting "Executed " are dropped
step: '(?m)^STEP (\S+) (exit=(-?\d+)|skipped (.*?))\r?$'          # every match: 1 = step, 3 = exit code, 4 = why it was skipped
honuware: '(?m)^HONUWARE (pinned \w+|local .+?)\r?$'               # last match, 1 = "pinned" and the commit, or "local" and the path
honuware_fallback_pinned: 'honuware : pinned SHA'                  # build_common.sh's line, when there's no HONUWARE line
honuware_fallback_local: 'honuware : .*local override'
```

The result line is `gate.ps1`'s (`Format-GateResult`): the label, the honuware in brackets (`pinned a3fd7ef`, or `local honuware`), then the counts, any failed step other than `tests`, and any skipped step; `FAILED: ` goes before the counts when anything failed, including a non-zero exit code that nothing else explains.

### Groups

| Group | Gates, in order |
|---|---|
| `ky` | `ky-win`, `ky-linux`, `ky-ui-win`, `ky-ui-linux` |
| `ky-cpp` | `ky-win`, `ky-linux` |
| `ky-ui` | `ky-ui-win`, `ky-ui-linux` |
| `ky-item` | `ky-linux`, `ky-ui-linux`: an item's gates (this note's `gates`) |
| `nightly-win` | `hw-win`, `ky-win`, `ky-ui-win`, `cf-win`, `cf-ui-win`, `hwui-win`, `obs-win`, `cs-win`, `tools-core-win`: the nightly Windows run |
| `night` | `night-random-cpp`, `night-random-ui`, `night-clock-edges`, `night-static`, `night-passive-scan`, `night-slow-queries`, `night-public-pages`, `night-mutation`, `night-monkey-crawl`, `night-data-health`, `night-races`, `night-api-fuzz`, `night-network-faults`: every night check below |

A group's gates run one at a time, in this order. `wst gate` also takes a comma list of gates and groups (`hw,ky-cpp`).

### What each gate covers

A gate that passed isn't run again for the same item until something in its folders changes: the result counts at the later commit too (`wst gate --again` runs it all the same). A gate that isn't here counts only on the commit it ran on.

| A pass of | Covers |
|---|---|
| `ky-linux` | `server` |
| `ky-ui-linux` | `ui` |

### Night checks, sanitizers and replays

The night checks of `## Night checks` (below) as gates. Each writes its line to the Night report when it ends (`checks\shared\record-night.mts`, called by the queue). **How often** is what the tick reads (Workflow.md § The tick): `nightly` and `weekly` ones it queues at priority 5 (Someday) in the night; the others start from what they follow (a merge, a walkthrough) or by hand. A row with a **Script** folder runs that folder's `run.mts` with the `#### a night check under checks` script, `{check_folder}` being the folder's name under `checks\`.

| Gate | Night report check | Kind | Script | How often | Notes |
|---|---|---|---|---|---|
| `night-random-cpp` | tests in random order | `gtest` | | weekly | Result label `night: tests in random order (C++)` |
| `night-random-ui` | tests in random order (Karma) | `karma` | | weekly | Result label `night: tests in random order (Karma)` |
| `night-clock-edges` | clock edges | `gtest` | | weekly | Result label `night: clock edges` |
| `night-static` | static checks | `night` | `checks\static-checks` | weekly | Result label `night: static checks` |
| `night-passive-scan` | passive security scan | `night` | `checks\passive-scan` | weekly | Result label `night: passive security scan` |
| `night-slow-queries` | slow queries | `night` | `checks\slow-queries` | weekly | Result label `night: slow queries` |
| `night-public-pages` | public pages | `night` | `checks\public-pages` | weekly | Result label `night: public pages` |
| `night-mutation` | mutation | `night` | `checks\mutation` | after each merge | Result label `night: mutation` |
| `night-monkey-crawl` | monkey crawl | `night` | `checks\monkey-crawl` | nightly | Result label `night: monkey crawl` |
| `night-data-health` | data health | `night` | `checks\data-health` | after each walkthrough | Result label `night: data health` |
| `night-races` | races | `night` | `checks\races` | weekly | Result label `night: races` |
| `night-api-fuzz` | api fuzzer | `night` | `checks\api-fuzzer` | weekly | Result label `night: api fuzzer` |
| `night-network-faults` | network faults | `night` | `checks\network-faults` | weekly | Result label `night: network faults` |

| Gate | Platform | Steps (in order, each a command) | Count pattern | Floor | Notes |
|---|---|---|---|---|---|
| `ky-asan` | Linux: Docker, image `honuware_sanitizer_build:latest` (built from `queue\linux\sanitizer.Dockerfile`, cached) | The script in `#### ky-asan`: `image`, then `sanitizer_gate.sh`: the tests built with clang, ASan and UBSan, and run | gtest | None | Result label `knottyyoga sanitizers`. Its own volume (`{asan_volume}`) |
| `ky-replay` | Windows: `cmd.exe`, the slot's Linux build and server | The script in `#### ky-replay`: `checks\replay\run.mts` builds the slot's programs (at `{replay_commit}` when one is given, then back), starts its server on a fresh `stream_*` database, runs `{replay_script}` and prints `REPLAY reproduced` (the script failed: the bug is there) or `REPLAY not reproduced` | none | None | Result label `knottyyoga replay`. Only `wst replay` runs it (Workflow.md § Findings) |

#### a night check under checks

```bat
@echo off
cd /d "{tools_folder}"
node --no-warnings --experimental-strip-types "{tools_folder}\checks\{check_folder}\run.mts" --slot "{night_slot}"
set CODE=%ERRORLEVEL%
echo STEP {check_folder} exit=%CODE%
exit /b %CODE%
```

#### night-random-cpp

```bat
@echo off
docker run --rm --name {container} --network knotty-net --cpuset-cpus={cpuset} -v "{repo_folder_docker}/server:/src"{codev_mounts} -v honuware-conan2:/root/.conan2 -v {volume}:/build -v wst-ccache:/ccache -v "{tools_folder_docker}/queue/linux:/tools:ro" -e HONUWARE_DB_SSLMODE=disable -e GATE_BUILD_FUNCTION=knotty_yoga_build -e GATE_TESTS=knottyyoga_tests -e "GATE_PROGRAMS=" -w /src knottyyoga_build:latest bash /tools/app_gate.sh{filter_arg} --gtest_shuffle --gtest_repeat=3
```

#### night-clock-edges

```bat
@echo off
docker run --rm --name {container} --network knotty-net --cpuset-cpus={cpuset} -v "{repo_folder_docker}/server:/src"{codev_mounts} -v honuware-conan2:/root/.conan2 -v {volume}:/build -v wst-ccache:/ccache -v "{tools_folder_docker}/queue/linux:/tools:ro" -e HONUWARE_DB_SSLMODE=disable -e GATE_BUILD_FUNCTION=knotty_yoga_build -e GATE_TESTS=knottyyoga_tests -e "GATE_PROGRAMS=" -w /src knottyyoga_build:latest bash /tools/app_gate.sh{filter_arg} --gtest_filter=ClockEdgeTest.*
```

#### night-random-ui

```bat
@echo off
docker run --rm --name {container} --cpuset-cpus={cpuset} -v "{repo_folder_docker}/ui:/src:ro" -v "{tools_folder_docker}/queue/linux:/tools:ro" -v {npm_cache_volume}:/root/.npm -e GATE_CHROMIUM=1 -e "GATE_STEP_1=seed1=npx ng test --watch=false --browsers=ChromeHeadlessNoSandbox --karma-config=/tools/karma-random.conf.js" -e "GATE_STEP_2=seed2=npx ng test --watch=false --browsers=ChromeHeadlessNoSandbox --karma-config=/tools/karma-random.conf.js" node:22-bookworm bash /tools/angular_gate.sh
```

#### ky-asan

```bat
@echo off
docker build -q -t honuware_sanitizer_build:latest -f "{tools_folder}\queue\linux\sanitizer.Dockerfile" "{tools_folder}\queue\linux" >nul
if errorlevel 1 (echo STEP image exit=1& exit /b 1)
docker run --rm --name {container} --network knotty-net --cpuset-cpus={cpuset} -v "{repo_folder_docker}/server:/src"{codev_mounts} -v honuware-conan2:/root/.conan2 -v {asan_volume}:/build -v "{tools_folder_docker}/queue/linux:/tools:ro" -e HONUWARE_DB_SSLMODE=disable -e GATE_PROJECT=knottyyoga -w /src honuware_sanitizer_build:latest bash /tools/sanitizer_gate.sh{filter_arg}
```

#### ky-replay

```bat
@echo off
cd /d "{tools_folder}"
node --no-warnings --experimental-strip-types "{tools_folder}\checks\replay\run.mts" --slot "{night_slot}" --script "{replay_scripts}" --commit "{replay_commit}"
set CODE=%ERRORLEVEL%
echo STEP replay exit=%CODE%
exit /b %CODE%
```
```sh
cd "{tools_folder}" || exit 1
node --no-warnings --experimental-strip-types "{tools_folder}/checks/replay/run.mts" --slot "{night_slot}" --script "{replay_scripts}" --commit "{replay_commit}"
code=$?
echo "STEP replay exit=$code"
exit $code
```


### Checked against gate.ps1

12/9/2026, for slot `a` (`C:\Users\mason\wt\ky\a\stream.json`: `name` `a`, `repos.knottyyoga` `C:\Users\mason\wt\ky\a`, `honuwareCoDev` false, `linuxVolumes` `knottyyoga-pinned` = `knottyyoga-linux-build-pinned-a`, `cpus` 12, no filter). Filled in by hand: `{repo_folder}` = `C:\Users\mason\wt\ky\a`, `{build_folder}` = `C:\Users\mason\wt\ky\a\server\knottyyoga_server\out\build\x64-Debug`, `{honuware_define}` = ` "-DFETCHCONTENT_SOURCE_DIR_HONUWARE="` (a stream on the pin), `{codev_mounts}` empty, `{volume}` = `knottyyoga-linux-build-pinned-a`, `{npm_cache_volume}` = `workstation-tools-npm-cache`, `{cpus}` = 12, `{cpuset}` = `0-11`, `{container}` = `wq-ky-linux-a` and `wq-ky-ui-linux-a`, `{tools_folder_docker}` = `C:/Users/mason/source/repos/workstation_tools`, `{filter_arg}` empty. The slot's `CMakeCache.txt` has an empty `FETCHCONTENT_SOURCE_DIR_HONUWARE`, so the `if exist` line stays; nothing was running from its build folder.

Compared, line by line, with the four scripts the PowerShell queue of the time wrote for that stream.json (read-only; no job started): `ky-win`, `ky-linux`, `ky-ui-win`, `ky-ui-linux`. The same comparison, by a script applying the rules above, also covered all 14 gates in every repo note with no stream.json (with and without a filter), and `ky-win`, `ky-linux`, `cf-win`, `cf-linux`, `hw-win`, `hw-linux` in a co-dev stream with a filter and the servers running (so the `if exist` line is dropped and the server's link skipped). **Differences: none** (38 of 38 the same).

## Night checks

Plan 6b.5 and 6d.2. Each is a gate in `## Gates` above (`wst gate night-...`; the group `night` runs all of them), writes its line to `Night reports\<date>.md` in this vault (`checks\shared\record-night.mts`, called by the queue), and ends its output with `NIGHT passed|failed: <summary>`. The tick queues the nightly and weekly ones in the night (plan 8.2), at priority 5. The ones that need the site use slot `b`: a fresh `stream_ky_b` database and its server (`checks\shared\slot.mts`), never `knottyyoga`.

| Check | Gate | Command (run from `workstation_tools`) | How often | How its output is read |
|---|---|---|---|---|
| tests in random order | `night-random-cpp` | `docker run ... app_gate.sh --gtest_shuffle --gtest_repeat=3` on your checkout (Linux volume, no programs built) | weekly | gtest's counts and every `Randomizing tests' orders with a seed of N`; a failure names the test, and the seed replays it (`--gtest_random_seed=N`) |
| tests in random order (Karma) | `night-random-ui` | two `ng test` runs with `queue\linux\karma-random.conf.js`, each printing `Randomized with seed N` (`KARMA_SEED` replays one) | weekly | Karma's `Executed N of N`, summed over the two seeds |
| clock edges | `night-clock-edges` | `app_gate.sh --gtest_filter=ClockEdgeTest.*` (Linux, your checkout) | weekly | gtest's counts: 15 tests, a booking, a reminder run and a billing run at each of five edges |
| static checks | `night-static` | `checks\static-checks\run.mts --slot <slot>` | weekly | one phrase per tool (house rules against `checks\static-checks\baseline.json`, semgrep, gitleaks, npm audit, cppcheck and clang-tidy on C++ changed in 7 days, trivy on `knottyyoga_server:latest`); the log lists ten examples each |
| passive security scan | `night-passive-scan` | `checks\passive-scan\run.mts`: ZAP's automation framework through `zaproxy/zap-stable` over every GET in the permission matrix, signed out and as a member and an admin | weekly | alerts by risk; a high or medium alert not in `checks\passive-scan\accepted.json` (each with a reason) fails |
| slow queries | `night-slow-queries` | `checks\slow-queries\run.mts`: a private Postgres 13.1 container with `pg_stat_statements`, the slot's server on it, a fixed workload | weekly | the ten slowest by mean time; compared with the last run's snapshot, more than 20 percent slower and over 1 ms fails |
| public pages | `night-public-pages` | `checks\public-pages\run.mts`: `ng build`, the build served beside the slot's server, Lighthouse 12 on the sitemap's pages | weekly | lowest score per category against the budget below |
| mutation | `night-mutation` | `checks\mutation\run.mts --files <ui files>`: Stryker 9 with its Karma runner (`ng test --include <spec>`; the command runner cannot switch mutants inside a browser page), installed in `checks\mutation\tool`; give the files as `--files` or the `NIGHT_MUTATION_FILES` environment variable, else the files changed since `HEAD~1` that have a spec | after each merge, on the files it changed | the file's mutation score against 70 percent; the log lists the survivors with line and mutator |
| monkey crawl | `night-monkey-crawl` | `checks\monkey-crawl\run.mts`: the production build served beside the slot's server, crawled signed out, as a member and as an admin at 390 px with some `/api` answers slowed or made to fail | nightly, on `master` | counts of console errors, uncaught exceptions, server errors, blank pages and dead ends |
| data health | `night-data-health` | `checks\data-health\run.mts`: the queries in the next section | after every walkthrough, break-it and explore run | each broken invariant and its rows |
| races | `night-races` | `checks\races\run.mts`: last spot, a purchase paid twice with vouchers (and with Square's sandbox when `NIGHT_SQUARE_SANDBOX_TOKEN` is set), two admins on one product; then data health | weekly | what each race answered, and what is wrong in the data afterwards |
| api fuzzer | `night-api-fuzz` | `checks\api-fuzzer\run.mts`: fast-check over the permission matrix's routes as signed out, member, staff and admin | weekly | one line per route and kind of failure (5xx, hang, dropped connection, server down), with the shrunk body |
| network faults | `night-network-faults` | `checks\network-faults\run.mts`: Toxiproxy (`ghcr.io/shopify/toxiproxy`) between slot b's server and Postgres, five faults during a booking and a purchase | weekly | whether each request answered cleanly, whether the server came back, and data health afterwards |

Every row's tests: `node --experimental-strip-types --no-warnings --test "checks/**/tests/*.test.mts"` in `workstation_tools`.

## Data health

Plan 6d.2. Each query returns one row for each thing wrong, so an empty result is healthy. The script (`checks\data-health\health.mts`) reads every sql code block in this section: the first line is `-- invariant: <name>`, the second says what a row means. Run after every walkthrough, break-it and explore run on that run's database, and after each race and network fault. A broken invariant is a bug finding, replayed like any other. When a column or table changes, the query changes here, not in the script.

```sql
-- invariant: seats-within-capacity
-- a session holds more seats than its capacity
SELECT es.id, es.capacity, count(*) AS seats FROM event_sessions es JOIN bookings b ON b.event_session_id = es.id AND b.status IN ('confirmed','attended','no_show') WHERE es.status <> 'cancelled' GROUP BY es.id, es.capacity HAVING count(*) > es.capacity
```

```sql
-- invariant: booked-count-matches-bookings
-- an event session's booked_count is not the number of seats its bookings hold
SELECT es.id, es.booked_count, (SELECT count(*) FROM bookings b WHERE b.event_session_id = es.id AND b.status IN ('confirmed','attended','no_show')) AS seats FROM event_sessions es WHERE es.booked_count <> (SELECT count(*) FROM bookings b WHERE b.event_session_id = es.id AND b.status IN ('confirmed','attended','no_show'))
```

```sql
-- invariant: one-seat-per-person-per-session
-- a person holds two seats in one session
SELECT event_session_id, person_id, count(*) FROM bookings WHERE status IN ('confirmed','attended','no_show') AND event_session_id IS NOT NULL GROUP BY event_session_id, person_id HAVING count(*) > 1
```

```sql
-- invariant: waitlist-positions-unique
-- two waitlisted people share a place in the line
SELECT event_session_id, waitlist_position, count(*) FROM bookings WHERE status = 'waitlisted' AND waitlist_position IS NOT NULL GROUP BY event_session_id, waitlist_position HAVING count(*) > 1
```

```sql
-- invariant: booking-has-a-session
-- a booking is for neither an event session nor a service session
SELECT id FROM bookings WHERE event_session_id IS NULL AND service_session_id IS NULL
```

```sql
-- invariant: live-booking-on-a-dead-purchase
-- a confirmed or waitlisted booking whose purchase was cancelled or refunded
SELECT b.id, b.status, p.id AS purchase_id, p.status AS purchase_status FROM bookings b JOIN purchases p ON p.id = b.purchase_id WHERE b.status IN ('confirmed','waitlisted') AND p.status IN ('cancelled','refunded')
```

```sql
-- invariant: purchase-never-overpaid
-- more money is applied to a purchase than it costs
SELECT p.id, p.total_cents, sum(pp.applied_cents) AS applied FROM purchases p JOIN purchase_payments pp ON pp.purchase_id = p.id GROUP BY p.id, p.total_cents HAVING sum(pp.applied_cents) > p.total_cents
```

```sql
-- invariant: paid-cents-matches-payments
-- a purchase's paid_cents is not what its payments applied
SELECT p.id, p.paid_cents, COALESCE(sum(pp.applied_cents), 0) AS applied FROM purchases p LEFT JOIN purchase_payments pp ON pp.purchase_id = p.id GROUP BY p.id, p.paid_cents HAVING p.paid_cents <> COALESCE(sum(pp.applied_cents), 0)
```

```sql
-- invariant: funded-purchase-is-paid-in-full
-- a purchase marked funded has not been paid its total
SELECT id, total_cents, paid_cents FROM purchases WHERE status = 'funded' AND paid_cents < total_cents
```

```sql
-- invariant: payment-applied-within-amount
-- a payment is applied to purchases for more than it was for
SELECT pay.id, pay.amount_cents, sum(pp.applied_cents) AS applied FROM payments pay JOIN purchase_payments pp ON pp.payment_id = pay.id GROUP BY pay.id, pay.amount_cents HAVING sum(pp.applied_cents) > pay.amount_cents
```

```sql
-- invariant: completed-payment-belongs-to-a-purchase
-- a completed payment (not a refund) is applied to no purchase
SELECT pay.id, pay.provider, pay.amount_cents FROM payments pay WHERE pay.status = 'COMPLETED' AND pay.refund_for_payment_id IS NULL AND NOT EXISTS (SELECT 1 FROM purchase_payments pp WHERE pp.payment_id = pay.id)
```

```sql
-- invariant: provider-payment-id-unique
-- one provider payment is recorded twice
SELECT provider, provider_payment_id, count(*) FROM payments WHERE provider_payment_id IS NOT NULL AND provider_payment_id <> '' GROUP BY provider, provider_payment_id HAVING count(*) > 1
```

```sql
-- invariant: voucher-balance-adds-up
-- a voucher's remaining value is not its starting value less what was redeemed
SELECT v.id, v.code, v.initial_value_cents, v.remaining_value_cents, COALESCE(sum(r.redeemed_cents), 0) AS redeemed FROM vouchers v LEFT JOIN voucher_redemptions r ON r.voucher_id = v.id GROUP BY v.id HAVING v.remaining_value_cents <> v.initial_value_cents - COALESCE(sum(r.redeemed_cents), 0) OR v.remaining_value_cents < 0
```

```sql
-- invariant: entitlement-seats-within-total
-- more people hold an entitlement than it has seats
SELECT e.id, e.seats_total, count(*) AS holders FROM entitlements e JOIN entitlement_assignments a ON a.entitlement_id = e.id AND a.removed_us IS NULL WHERE e.status = 'active' GROUP BY e.id, e.seats_total HAVING count(*) > e.seats_total
```

```sql
-- invariant: no-active-entitlement-on-a-refunded-purchase
-- an entitlement is still active although its purchase was cancelled or refunded
SELECT e.id, p.id AS purchase_id, p.status FROM entitlements e JOIN purchases p ON p.id = e.purchase_id WHERE e.status = 'active' AND p.status IN ('cancelled','refunded')
```

```sql
-- invariant: subscription-period-is-ordered
-- a subscription's current period ends before it starts
SELECT id, current_period_start_us, current_period_end_us FROM subscriptions WHERE current_period_end_us <= current_period_start_us
```

```sql
-- invariant: product-codes-unique
-- two products share a code
SELECT code, count(*) FROM products WHERE code IS NOT NULL AND code <> '' GROUP BY code HAVING count(*) > 1
```

## Public pages

Lighthouse's budget for the public pages (`night-public-pages`): the lowest allowed score in each category, and how many pages (the sitemap's first, home first). Set by 6b.5's first run (12/10, mobile settings, the production build gzipped, on a blank site) from what the pages scored: performance 42 to 53 (largest contentful paint 5.6 to 11.9 seconds), accessibility 100, best practices 96, SEO 92 to 100. The minimums sit just under that; raise a minimum when the pages improve.

```json
{ "minimum": { "performance": 40, "accessibility": 95, "best-practices": 90, "seo": 90 }, "maxPages": 6 }
```

## Git

| Rule | knottyyoga |
|---|---|
| **What Claude may do in git** | In a slot's worktree: commit on `claude/...` branches as each step lands, rebase them onto `master` and rerun the gates; merge into `master` only after you tick `signed_off`, with the gates rerun on the merged tree; delete a merged `claude/...` branch. **Push `master` after sign-off** (OQ-27): done by the kernel's `submitMerge` only, never by a session, never forced. No tags (a `v*` tag starts the Release run, which packages; deploying is a run by hand on that tag) and no other branch pushed. In this repo's own folder Claude only reads git; you commit and push. |
| **What a push to `master` starts** | GitHub Actions, one run named **Checks** (`.github/workflows/checks.yml`): the deploy and backup scripts' own tests and a check of the workflow files, on GitHub's machines, usually done within two minutes. It doesn't build or run the full tests: the merge's Linux gates did that on the same commit. When `server/docker/Dockerfile` changed, it also rebuilds `knottyyoga_build:latest`, the image `ky-linux` uses, on this workstation (runner container `github-runner`, label `knottyyoga-local`). Nightly (`nightly.yml`, 11 PM Pacific or by hand) runs the full build and tests on this workstation; no push starts it. **Nothing packages, publishes or deploys:** `release.yml` runs only on a `v*` tag, and `deploy.yml` only by hand on such a tag. |
