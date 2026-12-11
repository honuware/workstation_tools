---
fileClass: Repo
project: "[[Knotty Yoga]]"
short_name: ky
folder: C:\Users\mason\source\repos\knottyyoga
remote: https://gitlab.com/knotty-yoga/knottyyoga.git
host: GitLab
main_branch: master
git_access: commit
ci: GitLab CI on the self-hosted runner (tag knottyyoga-local)
gates: ky-item
slots: 2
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
---
## Gates

The build queue (`wst gate`, Phase 8) reads this section: it fills in the placeholders, runs each gate's script, and reads the counts from the log with the patterns below. Until then `gate.ps1` is what runs (`workstation_tools\queue\GateJobs.psm1` writes the scripts, `GateResults.psm1` reads the logs), and this section must match it line for line.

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
| `{filter_arg}` | With a test filter: a space, then `--gtest_filter=` and the filter. Otherwise nothing | The caller (`gate.ps1 -Filter`) |

### Gates

| Gate | Platform | Steps (in order, each a command) | Count pattern | Floor | Notes |
|---|---|---|---|---|---|
| `ky-linux` | Linux: Docker, image `knottyyoga_build:latest` | The `docker run` in `#### ky-linux`. Inside it `app_gate.sh` runs: `tests` (`server/docker/build_and_test.sh`: build and run `knottyyoga_tests`), then each of the four programs built with `knotty_yoga_build`, then the `HONUWARE` line | gtest | 4800: `MIN_EXPECTED_TESTS` in `server/docker/build_and_test.sh`, checked inside the container against gtest's `[==========] Running N tests` line, skipped with a filter. Below it the script exits 1 and the result line ends `exit code 1` | Result label `knottyyoga Linux`. Network `knotty-net` (the Postgres container). The Conan volume `honuware-conan2` is shared by every app and honuware gate |
| `ky-ui-linux` | Linux: Docker, image `node:22-bookworm` | The `docker run` in `#### ky-ui-linux`. Inside it `angular_gate.sh` runs: `setup` (apt: `rsync`, `chromium`), a copy of `/src` to `/work` without `node_modules` and build output, `npm-ci`, then `test`: `npx ng test --watch=false --browsers=ChromeHeadlessNoSandbox` and `tools`: `npm run test:tools` | Karma | None, as `ky-ui-win`. A failed `setup` or `npm-ci` ends the container before any test, so the log has no count and the gate fails | Result label `knottyyoga ui Linux`. The ui folder is mounted read-only |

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
docker run --rm --name {container} --network knotty-net --cpuset-cpus={cpuset} -v "{repo_folder_docker}/server:/src"{codev_mounts} -v honuware-conan2:/root/.conan2 -v {volume}:/build -v "{tools_folder_docker}/queue/linux:/tools:ro" -e HONUWARE_DB_SSLMODE=disable -e GATE_BUILD_FUNCTION=knotty_yoga_build -e GATE_TESTS=knottyyoga_tests -e "GATE_PROGRAMS=knottyyoga_database_helper knottyyoga_helper knottyyoga_test_helper knottyyoga_the_server" -w /src knottyyoga_build:latest bash /tools/app_gate.sh{filter_arg}
```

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
docker run --rm --name {container} --cpuset-cpus={cpuset} -v "{repo_folder_docker}/ui:/src:ro" -v "{tools_folder_docker}/queue/linux:/tools:ro" -v {npm_cache_volume}:/root/.npm -e GATE_CHROMIUM=1 -e "GATE_STEP_1=test=npx ng test --watch=false --browsers=ChromeHeadlessNoSandbox" -e "GATE_STEP_2=tools=npm run test:tools" node:22-bookworm bash /tools/angular_gate.sh
```

### Count patterns

From `GateResults.psm1` (`Read-GateLog`); `tests\fixtures\*.log` are real logs they're tested on. Colour codes are removed from the log first. The kinds are tried in this order and the first one found decides: gtest, Karma's `TOTAL` line, Karma's last `Executed` line. Each count is the **last** match in the log; failed-test names are every match, without repeats.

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
| `nightly-win` | `hw-win`, `ky-win`, `ky-ui-win`, `cf-win`, `cf-ui-win`, `hwui-win`: the nightly Windows run |

A group's gates run one at a time, in this order. `gate.ps1` also takes a comma list of gates and groups (`hw,ky-cpp`).

### Checked against gate.ps1

12/9/2026, for slot `a` (`C:\Users\mason\wt\ky\a\stream.json`: `name` `a`, `repos.knottyyoga` `C:\Users\mason\wt\ky\a`, `honuwareCoDev` false, `linuxVolumes` `knottyyoga-pinned` = `knottyyoga-linux-build-pinned-a`, `cpus` 12, no filter). Filled in by hand: `{repo_folder}` = `C:\Users\mason\wt\ky\a`, `{build_folder}` = `C:\Users\mason\wt\ky\a\server\knottyyoga_server\out\build\x64-Debug`, `{honuware_define}` = ` "-DFETCHCONTENT_SOURCE_DIR_HONUWARE="` (a stream on the pin), `{codev_mounts}` empty, `{volume}` = `knottyyoga-linux-build-pinned-a`, `{npm_cache_volume}` = `workstation-tools-npm-cache`, `{cpus}` = 12, `{cpuset}` = `0-11`, `{container}` = `wq-ky-linux-a` and `wq-ky-ui-linux-a`, `{tools_folder_docker}` = `C:/Users/mason/source/repos/workstation_tools`, `{filter_arg}` empty. The slot's `CMakeCache.txt` has an empty `FETCHCONTENT_SOURCE_DIR_HONUWARE`, so the `if exist` line stays; nothing was running from its build folder.

Compared, line by line, with the four scripts `Get-GateJob` writes for that stream.json (`GateJobs.psm1` imported read-only; no job started): `ky-win`, `ky-linux`, `ky-ui-win`, `ky-ui-linux`. The same comparison, by a script applying the rules above, also covered all 14 gates in every repo note with no stream.json (with and without a filter), and `ky-win`, `ky-linux`, `cf-win`, `cf-linux`, `hw-win`, `hw-linux` in a co-dev stream with a filter and the servers running (so the `if exist` line is dropped and the server's link skipped). **Differences: none** (38 of 38 the same).

## Git

| Rule | knottyyoga |
|---|---|
| **What Claude may do in git** | In a slot's worktree: commit on `claude/...` branches as each step lands, rebase them onto `master` and rerun the gates; merge into `master` only after you tick `signed_off`, with the gates rerun on the merged tree; delete a merged `claude/...` branch. **Push `master` after sign-off** (OQ-27): done by the kernel's `submitMerge` only, never by a session, never forced. No tags (a tag starts packaging and the deploy buttons) and no other branch pushed. In this repo's own folder Claude only reads git; you commit and push. |
| **What a push to `master` starts** | CI only, on the self-hosted GitLab runner on this workstation (`.gitlab-ci.yml` lines 33–37, `tags: [knottyyoga-local]`). Branch pipelines run `build:server`, `test:backend` (runs `server/docker/build_and_test.sh` against a Postgres sidecar, floor 4800), `test:deploy-scripts`, `test:frontend`, `lint:frontend` and `build:frontend` (`.skip-on-tags`, lines 129–133). `image:builder` runs by itself only when `server/docker/Dockerfile` changed (lines 170–172), and then rebuilds `knottyyoga_build:latest` in this machine's Docker, the image `ky-linux` uses; otherwise it waits as a manual job (lines 175–176). **Nothing packages, publishes or deploys:** `verify:green-commit`, `package:server`, `package:ui` and `release:gitlab` are tag-only (`.tag-only`, lines 121–123), and `deploy-manual:ec2` and `deploy-manual:ui` need a tag and a press of Play (lines 581–584 and 689–692). Worth knowing for the queue: the push compiles on this workstation, two jobs at `JOBS: "12"` each (lines 63–68), outside the build queue. |
