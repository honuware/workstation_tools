---
fileClass: Repo
project: "[[CommunityFinder]]"
short_name: cf
folder: C:\Users\mason\source\repos\communityfinder
remote: https://github.com/honuware/communityfinder.git
host: GitHub
production: false
main_branch: master
git_access: commit
ci: GitHub Actions
gates: cf-item
slots: 2
server_port: 18081
ng_serve_port: 4201
walkthrough_port: 4301
database: communityfinder
database_prefix: stream_cf
linux_volumes:
  - communityfinder-pinned
  - communityfinder-codev
cloud_images: communityfinder_build:latest=server/docker/Dockerfile
ui_folder: ui
migrations: server/communityfinder_server/src/business_logic/migration/app_migrations.cpp
server_program: server\communityfinder_server\out\build\x64-Debug\communityfinder_server.exe
database_helper: server\communityfinder_server\out\build\x64-Debug\src\database_helper\communityfinder_database_helper.exe
claude_md: CLAUDE.md
scheduler_program: server\communityfinder_server\out\build\x64-Debug\src\scheduler\communityfinder_helper.exe
setup: npm ci --no-audit --no-fund
make_database: node --no-warnings --experimental-strip-types {tools}\streams\slot-server.mts database {folder}
start: node --no-warnings --experimental-strip-types {tools}\streams\slot-server.mts start {folder}
stop: node --no-warnings --experimental-strip-types {tools}\streams\slot-server.mts stop {folder}
server_log: node --experimental-strip-types {tools}\streams\slot-server.mts logs {folder}
test_helper: node --experimental-strip-types {tools}\streams\slot-server.mts helper {folder}
database_host_variable: HONUWARE_DB_HOST
volume_names:
  - communityfinder-pinned=communityfinder-linux-build-pinned
  - communityfinder-codev=communityfinder-linux-build
---
## Gates

The build queue (`wst gate`, plan 8.3) reads this section: it fills in the placeholders, runs each gate's script, and reads the counts from the log with the patterns below. This section is the only definition of the gates; `gate.ps1` is a one-line shim for `wst gate`.

### Placeholders

| Placeholder | Filled with | Comes from |
|---|---|---|
| `{repo_folder}` | The communityfinder checkout being built | stream.json `repos.communityfinder` in a slot; without a stream.json, this note's `folder` |
| `{repo_folder_docker}` | `{repo_folder}` with each `\` turned into `/` and no trailing slash | Derived |
| `{build_folder}` | `{repo_folder}\server\communityfinder_server\out\build\x64-Debug` | Derived |
| `{honuware_folder_docker}` | The honuware checkout a co-dev build uses, slash form as above | stream.json `repos.server_components`; else the `server_components` note's `folder` |
| `{honuware_define}` | In a stream with `honuwareCoDev: true`: a space, then `"-DFETCHCONTENT_SOURCE_DIR_HONUWARE={honuware_folder_docker}"`. In a stream without it: a space, then `"-DFETCHCONTENT_SOURCE_DIR_HONUWARE="` (back to the pin). Without a stream.json: nothing | stream.json `honuwareCoDev` (default false), and whether there is a stream.json at all |
| `{codev_mounts}` | With `honuwareCoDev: true`: a space, then `-v "{honuware_folder_docker}:/honuware" -e HONUWARE_SRC_DIR=/honuware`. Otherwise nothing | stream.json `honuwareCoDev` |
| `{volume}` | The Linux build volume: the `communityfinder-codev` entry with `honuwareCoDev: true`, else the `communityfinder-pinned` entry (this note's `linux_volumes` lists the two keys) | stream.json `linuxVolumes`; defaults `communityfinder-linux-build` (codev) and `communityfinder-linux-build-pinned` (pinned). A slot's are the same names ending `-a` or `-b` |
| `{npm_cache_volume}` | The npm cache volume | stream.json `linuxVolumes.npm-cache`; default `workstation-tools-npm-cache` (machine-wide) |
| `{cpus}` | How many CPUs a build may use | stream.json `cpus`; default `12` (machine setting, measured in the plan's 0.2) |
| `{cpuset}` | `0-` followed by `{cpus}` minus one (`0-11`) | Derived |
| `{stream}` | The stream's name | stream.json `name`; without a stream.json, `master` |
| `{container}` | `wq-{gate}-{stream}`, lower-cased, each run of characters other than `a-z`, `0-9`, `_`, `.` and `-` turned into one `-` (`wq-cf-linux-master`) | Derived |
| `{tools_folder_docker}` | workstation_tools' folder, slash form (`C:/Users/mason/source/repos/workstation_tools`) | The folder `gate.ps1` runs from (the `workstation_tools` note's `folder`) |
| `{vsdevcmd}` | `C:\Program Files\Microsoft Visual Studio\18\Community\Common7\Tools\VsDevCmd.bat` | Machine setting |
| `{filter_arg}` | With a test filter: a space, then `--gtest_filter=` and the filter. Otherwise nothing | The caller (`gate.ps1 -Filter`) |
| `{karma_filter}` | With a test filter (`wst gate <ui gate> --filter <spec file or glob>`): a space, then `-e "GATE_INCLUDE=` and the filter and `"`; `angular_gate.sh` then runs only the `test` step, on those specs. Otherwise nothing | The caller (`wst gate --filter`) |

### Gates

| Gate | Platform | Steps (in order, each a command) | Count pattern | Floor | Notes |
|---|---|---|---|---|---|
| `cf-linux` | Linux: Docker, image `communityfinder_build:latest` | The `docker run` in `#### cf-linux`. Inside it `app_gate.sh` runs: `tests` (`server/docker/build_and_test.sh`: build and run `communityfinder_tests`), then each of the four programs built with `cf_build`, then the `HONUWARE` line | gtest | 2845: `MIN_EXPECTED_TESTS` in `server/docker/build_and_test.sh`, checked inside the container against gtest's `[==========] Running N tests` line, skipped with a filter. Below it the script exits 1 and the result line ends `exit code 1` | Result label `CommunityFinder Linux`. Network `knotty-net` (the Postgres container). The Conan volume `honuware-conan2` is shared by every app and honuware gate |
| `cf-ui-linux` | Linux: Docker, image `node:22-bookworm` | The `docker run` in `#### cf-ui-linux`. Inside it `angular_gate.sh` runs: `setup` (apt: `rsync` only, no Chromium), a copy of `/src` to `/work` without `node_modules` and build output, `npm-ci`, then `test`: `npx ng test --watch=false` | Vitest | None, as `cf-ui-win`. A failed `setup` or `npm-ci` ends the container before any test, so the log has no count and the gate fails | Result label `CommunityFinder ui Linux`. The ui folder is mounted read-only. No build step on Linux |

An item's gates are the two above (`gates: cf-item`, OQ-40, plan 6e.2): Linux only. Windows runs once a night instead, below.

### Nightly on Windows

Once a night, on `master`, `workstation_tools\nightly\windows.mts` runs these at priority 5 (Someday), one after another, in the night worktree `C:\Users\mason\wt\cf\night` (group `nightly-win`). A night when `master` hasn't moved since the last one doesn't run and says so in the Night report. A failure becomes a `2 High` work item with the compiler's errors or the failing tests and the commits since the last green night, and is in the 9 AM summary. `gate.ps1 cf` still runs all four by hand.

| Gate | Platform | Steps (in order, each a command) | Count pattern | Floor | Notes |
|---|---|---|---|---|---|
| `cf-win` | Windows: `cmd.exe`, MSVC through VsDevCmd | The script in `#### cf-win`: 1. `configure` (only when needed, see below) 2. build `communityfinder_tests` 3. `tests`: run `communityfinder_tests.exe` 4. to 7. build `communityfinder_database_helper`, `communityfinder_helper`, `communityfinder_test_helper`, `communityfinder_server` 8. print the `HONUWARE` line | gtest | None. A log without a gtest summary fails (`no test count in the log`); a run that finds 0 tests passes | Result label `CommunityFinder Windows`. A failed configure stops the gate; a failed test build skips step 3 but still builds the programs |
| `cf-ui-win` | Windows: `cmd.exe` | The script in `#### cf-ui-win`: 1. `test`: `npx ng test --watch=false` (Vitest) 2. `build`: `npx ng build` | Vitest | None. A log without a Vitest `Tests` line fails | Result label `CommunityFinder ui Windows`. Runs in `{repo_folder}\ui` (this note's `ui_folder`). No lint step |

Every step prints `STEP {name} exit={code}`, and every step runs even when one before it failed, except where noted.

#### cf-win

```bat
@echo off
call "{vsdevcmd}" -arch=x64 -host_arch=x64 >nul 2>&1
set FAILED=0
cd /d "{repo_folder}\server\communityfinder_server"
if exist "{build_folder}\CMakeCache.txt" goto configured
cmake --preset x64-Debug{honuware_define}
set CODE=%ERRORLEVEL%
echo STEP configure exit=%CODE%
if not "%CODE%"=="0" exit /b 1
:configured
cd /d "{build_folder}"
set HW_LOCAL=
for /f "tokens=1* delims==" %%a in ('findstr /b /c:"FETCHCONTENT_SOURCE_DIR_HONUWARE:" "{build_folder}\CMakeCache.txt"') do set HW_LOCAL=%%b
cmake --build . -j {cpus} --target communityfinder_tests
set CODE=%ERRORLEVEL%
echo STEP communityfinder_tests exit=%CODE%
if not "%CODE%"=="0" set FAILED=1
if not "%CODE%"=="0" goto programs
cd /d "{build_folder}\test"
.\communityfinder_tests.exe --gtest_brief=1{filter_arg}
set CODE=%ERRORLEVEL%
echo STEP tests exit=%CODE%
if not "%CODE%"=="0" set FAILED=1
:programs
cd /d "{build_folder}"
cmake --build . -j {cpus} --target communityfinder_database_helper
set CODE=%ERRORLEVEL%
echo STEP communityfinder_database_helper exit=%CODE%
if not "%CODE%"=="0" set FAILED=1
cmake --build . -j {cpus} --target communityfinder_helper
set CODE=%ERRORLEVEL%
echo STEP communityfinder_helper exit=%CODE%
if not "%CODE%"=="0" set FAILED=1
cmake --build . -j {cpus} --target communityfinder_test_helper
set CODE=%ERRORLEVEL%
echo STEP communityfinder_test_helper exit=%CODE%
if not "%CODE%"=="0" set FAILED=1
cmake --build . -j {cpus} --target communityfinder_server
set CODE=%ERRORLEVEL%
echo STEP communityfinder_server exit=%CODE%
if not "%CODE%"=="0" set FAILED=1
if defined HW_LOCAL echo HONUWARE local %HW_LOCAL%
if not defined HW_LOCAL for /f %%s in ('git -C "{build_folder}\_deps\honuware-src" rev-parse --short HEAD 2^>nul') do echo HONUWARE pinned %%s
exit /b %FAILED%
```

Two parts of this script depend on the machine at the moment it's written, not on a placeholder:
- **The `if exist … goto configured` line is left out** in a stream (a stream.json was found) when the `FETCHCONTENT_SOURCE_DIR_HONUWARE` value in `{build_folder}\CMakeCache.txt` differs from the one `{honuware_define}` sets (`{honuware_folder_docker}` for co-dev, empty for the pin), so the build is reconfigured onto the right honuware. Without a stream.json the line is always there: your own checkout is configured only when it has no cache yet.
- **A program that is running from `{build_folder}`** (any process whose program file is under that folder, by name) is not linked: its four lines become one, `echo STEP {program} skipped running from this build folder`, and the result line says `{program} not built (running from this build folder)` without failing.

#### cf-linux

```bat
@echo off
docker run --rm --name {container} --network knotty-net --cpuset-cpus={cpuset} -v "{repo_folder_docker}/server:/src"{codev_mounts} -v honuware-conan2:/root/.conan2 -v {volume}:/build -v wst-ccache:/ccache -v "{tools_folder_docker}/queue/linux:/tools:ro" -e HONUWARE_DB_SSLMODE=disable -e GATE_BUILD_FUNCTION=cf_build -e GATE_TESTS=communityfinder_tests -e "GATE_PROGRAMS=communityfinder_database_helper communityfinder_helper communityfinder_test_helper communityfinder_server" -w /src communityfinder_build:latest bash /tools/app_gate.sh{filter_arg}
```

On a cloud host, which runs Linux, the same command:

```sh
docker run --rm --name {container} --network knotty-net --cpuset-cpus={cpuset} -v "{repo_folder_docker}/server:/src"{codev_mounts} -v honuware-conan2:/root/.conan2 -v {volume}:/build -v wst-ccache:/ccache -v "{tools_folder_docker}/queue/linux:/tools:ro" -e HONUWARE_DB_SSLMODE=disable -e GATE_BUILD_FUNCTION=cf_build -e GATE_TESTS=communityfinder_tests -e "GATE_PROGRAMS=communityfinder_database_helper communityfinder_helper communityfinder_test_helper communityfinder_server" -w /src communityfinder_build:latest bash /tools/app_gate.sh{filter_arg}
```

`app_gate.sh` (in `workstation_tools\queue\linux`) also relinks the test program and the four programs when the last gate on `{volume}` was stopped part-way (its `/build/.gate_running` marker is still there), and prints `HONUWARE local /honuware` in co-dev, else `HONUWARE pinned` and the short commit of each `honuware-src` under `/build`.

#### cf-ui-win

```bat
@echo off
set FAILED=0
cd /d "{repo_folder}\ui"
call npx ng test --watch=false
set CODE=%ERRORLEVEL%
echo STEP test exit=%CODE%
if not "%CODE%"=="0" set FAILED=1
call npx ng build
set CODE=%ERRORLEVEL%
echo STEP build exit=%CODE%
if not "%CODE%"=="0" set FAILED=1
exit /b %FAILED%
```

#### cf-ui-linux

```bat
@echo off
docker run --rm --name {container} --cpuset-cpus={cpuset} -v "{repo_folder_docker}/ui:/src:ro" -v "{tools_folder_docker}/queue/linux:/tools:ro" -v {npm_cache_volume}:/root/.npm{karma_filter} -e GATE_CHROMIUM=0 -e "GATE_STEP_1=test=npx ng test --watch=false" node:22-bookworm bash /tools/angular_gate.sh
```

On a cloud host:

```sh
docker run --rm --name {container} --cpuset-cpus={cpuset} -v "{repo_folder_docker}/ui:/src:ro" -v "{tools_folder_docker}/queue/linux:/tools:ro" -v {npm_cache_volume}:/root/.npm{karma_filter} -e GATE_CHROMIUM=0 -e "GATE_STEP_1=test=npx ng test --watch=false" node:22-bookworm bash /tools/angular_gate.sh
```

### Replays

| Gate | Platform | Steps (in order, each a command) | Count pattern | Floor | Notes |
|---|---|---|---|---|---|
| `cf-replay` | Windows: `cmd.exe`, the slot's Linux build and server | The script in `#### cf-replay`: `checks\replay\run.mts` builds the slot's programs (at `{replay_commit}` when one is given, then back), starts its server on a fresh `stream_*` database, runs each script in `{replay_scripts}` and prints `REPLAY reproduced` (the script failed: the bug is there) or `REPLAY not reproduced` | none | None | Result label `CommunityFinder replay`. Only `wst replay` and the fix checks run it (Workflow.md § Findings) |

#### cf-replay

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

### Count patterns

Read by `core\src\gatelog.ts` (`readGateLog`); `tests\fixtures\*.log` are real logs they're tested on. Colour codes are removed from the log first. The kinds are tried in this order and the first one found decides: gtest, then Vitest (Karma's patterns, tried between them, never match here). Each count is the **last** match in the log; failed-test names are every match, without repeats.

```yaml
ansi: '\x1b\[[0-9;?]*[A-Za-z]'                                    # removed before anything is read
gtest_total: '(?m)^\[==========\] (\d+) tests? from \d+ test (?:suites?|cases?) ran'   # 1 = total
gtest_passed: '(?m)^\[  PASSED  \] (\d+) tests?\.'                 # 1 = passed (0 when absent)
gtest_failed: '(?m)^\[  FAILED  \] (\d+) tests?, listed below'     # 1 = failed (0 when absent)
gtest_skipped: '(?m)^\[  SKIPPED \] (\d+) tests?,'                 # 1 = skipped (0 when absent)
gtest_failed_names: '(?m)^\[  FAILED  \] ([A-Za-z_][\w/.]*)(?:, where .*)?\r?$'   # 1 = test name
vitest_tests: '(?m)^\s*Tests\s+(?:(\d+) failed \| )?(\d+) passed(?: \| (\d+) skipped)? \((\d+)\)'
  # 1 = failed (0 when absent), 2 = passed, 3 = skipped (0 when absent), 4 = total. Vitest names no failed tests.
step: '(?m)^STEP (\S+) (exit=(-?\d+)|skipped (.*?))\r?$'          # every match: 1 = step, 3 = exit code, 4 = why it was skipped
honuware: '(?m)^HONUWARE (pinned \w+|local .+?)\r?$'               # last match, 1 = "pinned" and the commit, or "local" and the path
honuware_fallback_pinned: 'honuware : pinned SHA'                  # build_common.sh's line, when there's no HONUWARE line
honuware_fallback_local: 'honuware : .*local override'
```

The result line is `gate.ps1`'s (`Format-GateResult`): the label, the honuware in brackets (`pinned a3fd7ef`, or `local honuware`), then the counts, any failed step other than `tests`, and any skipped step; `FAILED: ` goes before the counts when anything failed, including a non-zero exit code that nothing else explains.

### Groups

| Group | Gates, in order |
|---|---|
| `cf` | `cf-win`, `cf-linux`, `cf-ui-win`, `cf-ui-linux` |
| `cf-item` | `cf-linux`, `cf-ui-linux`: an item's gates (this note's `gates`) |
| `nightly-win` | `hw-win`, `ky-win`, `ky-ui-win`, `cf-win`, `cf-ui-win`, `hwui-win`, `obs-win`, `cs-win`, `tools-core-win`: the nightly Windows run |

A group's gates run one at a time, in this order. There is no C++-only or ui-only group for this repo; name the gates instead (`cf-win,cf-linux`).

## Git

| Rule | communityfinder |
|---|---|
| **What Claude may do in git** | In a slot's worktree: commit on `claude/...` branches as each step lands, rebase them onto `master` and rerun the gates; merge into `master` only after you tick `signed_off`, with the gates rerun on the merged tree; delete a merged `claude/...` branch. **Push `master` after sign-off** (OQ-27): done by the kernel's `submitMerge` only, never by a session, never forced. No tags and no other branch pushed. In this repo's own folder Claude only reads git; you commit and push. |
| **What a push to `master` starts** | Nothing (no CI configured). Checked 12/9/2026: no `.github\workflows\` folder and no `.gitlab-ci.yml` in `C:\Users\mason\source\repos\communityfinder`, though this note's `ci` property says GitHub Actions. |
