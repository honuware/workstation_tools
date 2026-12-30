---
fileClass: Repo
project: "[[Video platform]]"
short_name: cs
folder: C:\Users\mason\source\repos\creator_studio
remote: https://github.com/honuware/creator_studio.git
host: GitHub
production: false
main_branch: master
git_access: commit
ci:
gates: cs-item
slots: 4
server_port: 18082
ng_serve_port: 4202
walkthrough_port: 4302
walkthrough: app
database: creator_studio
database_prefix: stream_cs
linux_volumes:
  - creator-server-pinned
  - creator-server-codev
  - creator_app
  - obs_probe
ui_folder: ui
migrations:
server_program:
database_helper:
claude_md: CLAUDE.md
cloud_images:
  - creator_studio_app_build:latest=docker/Dockerfile
  - creator_studio_qt_build:latest=tools/obs_probe/docker/Dockerfile
setup: npm ci --no-audit --no-fund
make_database: node --no-warnings --experimental-strip-types {tools}\streams\slot-server.mts database {folder}
start: node --no-warnings --experimental-strip-types {tools}\streams\slot-server.mts start {folder}
stop: node --no-warnings --experimental-strip-types {tools}\streams\slot-server.mts stop {folder}
server_log: node --experimental-strip-types {tools}\streams\slot-server.mts logs {folder}
test_helper: node --experimental-strip-types {tools}\streams\slot-server.mts helper {folder}
database_host_variable: HONUWARE_DB_HOST
build_app: node --no-warnings --experimental-strip-types {tools}\streams\slot-app.mts build {folder}
volume_names:
  - creator-server-pinned=creator-studio-server-linux-build-pinned
  - creator-server-codev=creator-studio-server-linux-build
  - creator_app=creator-studio-app-linux-build
  - obs_probe=creator-studio-obs-probe-linux-build
---
Four parts, each with its own gate: the creator app (`creator_app\`, a Qt desktop program), its demo server (`server\`), its demo site (`ui\`) and the OBS probe (`tools\obs_probe\`).

**`walkthrough: app`** (12/23/2026): most items here are pages of the desktop app, so each gets a recorded walkthrough of the app on its made-up data, and skips break it and the design check, which only work on web pages. The demo site's items (W6 and W16) say `walkthrough: website` in their own notes and get all three.

## Gates

The build queue (`wst gate`, plan 8.3) reads this section: it fills in the placeholders, runs each gate's script, and reads the counts from the log with the patterns below. This section is the only definition of the gates; `gate.ps1` is a one-line shim for `wst gate`.

**A part that doesn't exist yet passes with `0 passed`,** and its result line says so (`creator_app not built (no creator_app folder yet)`). The first three parts are made by the plan's W4 (the app) and W6 (the server and site), in either order.

The Linux scripts are in the repo's `docker\` folder, and each says at its top what it expects of its part.

**On the AWS hosts** (12/22/2026) each Linux gate runs from its `sh` block. The app's and the probe's images are built there from the repo (`cloud_images`), again when their Dockerfile changes. The demo server uses `knottyyoga_build`, which is the same image as `communityfinder_build`.

### Placeholders

| Placeholder | Filled with | Comes from |
|---|---|---|
| `{repo_folder}` | The creator_studio checkout being built | stream.json `repos.creator_studio` in a slot; without a stream.json, this note's `folder` |
| `{repo_folder_docker}` | `{repo_folder}` with each `\` turned into `/` and no trailing slash | Derived |
| `{build_folder}` | `{repo_folder}\tools\obs_probe\out\build\x64-Debug` | Derived |
| `{app_build_folder}` | `{repo_folder}\creator_app\out\build\x64-Debug` | Derived |
| `{honuware_folder_docker}` | The honuware checkout a co-dev build uses, slash form as above | stream.json `repos.server_components`; else the `server_components` note's `folder` |
| `{codev_mounts}` | With `honuwareCoDev: true`: a space, then `-v "{honuware_folder_docker}:/honuware" -e HONUWARE_SRC_DIR=/honuware`. Otherwise nothing | stream.json `honuwareCoDev` |
| `{volume}` | The demo server's Linux build volume: the `creator-server-codev` entry with `honuwareCoDev: true`, else the `creator-server-pinned` entry (two of this note's `linux_volumes`) | stream.json `linuxVolumes`; defaults `creator-studio-server-linux-build` (codev) and `creator-studio-server-linux-build-pinned` (pinned). A slot's are the same names ending `-a` or `-b` |
| `{volume_creator_app}` | The creator app's Linux build volume: the `creator_app` entry | stream.json `linuxVolumes`; default `creator-studio-app-linux-build` |
| `{volume_obs_probe}` | The OBS probe's Linux build volume: the `obs_probe` entry | stream.json `linuxVolumes`; default `creator-studio-obs-probe-linux-build` |
| `{npm_cache_volume}` | The npm cache volume | stream.json `linuxVolumes.npm-cache`; default `workstation-tools-npm-cache` (machine-wide) |
| `{tools_folder_docker}` | workstation_tools' folder, slash form | The folder `wst` runs from |
| `{karma_filter}` | With a test filter on the UI gate: a space, then `-e "GATE_INCLUDE=` and the filter and `"`; only the `test` step then runs, on those specs. Otherwise nothing | The caller (`wst gate --filter`) |
| `{cpus}` | How many CPUs a build may use | stream.json `cpus`; default `12` (machine setting, measured in the plan's 0.2) |
| `{cpuset}` | `0-` followed by `{cpus}` minus one (`0-11`) | Derived |
| `{stream}` | The stream's name | stream.json `name`; without a stream.json, `master` |
| `{container}` | `wq-{gate}-{stream}`, lower-cased, each run of characters other than `a-z`, `0-9`, `_`, `.` and `-` turned into one `-` (`wq-obs-linux-master`) | Derived |
| `{vsdevcmd}` | `C:\Program Files\Microsoft Visual Studio\18\Community\Common7\Tools\VsDevCmd.bat` | Machine setting |
| `{filter_arg}` | With a test filter: a space, then `--gtest_filter=` and the filter. Otherwise nothing | The caller (`wst gate --filter`); every C++ gate but `obs-linux` |

### Gates

| Gate | Platform | Steps (in order, each a command) | Count pattern | Floor | Notes |
|---|---|---|---|---|---|
| `cs-app-linux` | Linux: Docker, image `creator_studio_app_build:latest` (built from the repo's `docker\Dockerfile`: Qt 6.8, FFmpeg, libmpv) | The `docker run` in `#### cs-app-linux`. Inside it `docker/app_gate.sh` runs: `configure`, `build` (everything), then `tests`: `creator_tests` | gtest | At least one test, once `creator_app` exists | Result label `creator_app Linux`. **No network,** so a test that reaches for a real address fails. The repo is mounted read-only |
| `cs-server-linux` | Linux: Docker, image `communityfinder_build:latest` (the same toolchain as honuware; it holds no CommunityFinder code) | The `docker run` in `#### cs-server-linux`. Inside it `docker/server_gate.sh` hands over to `app_gate.sh`, as `cf-linux` does: `tests` (`server/docker/build_and_test.sh`), then the three programs built with `cs_build`, then the `HONUWARE` line | gtest | `MIN_EXPECTED_TESTS` in `server/docker/build_and_test.sh`, once it exists | Result label `creator_server Linux`. Network `knotty-net` (the Postgres container) and the shared Conan volume `honuware-conan2` |
| `cs-ui-linux` | Linux: Docker, image `node:22-bookworm` | The `docker run` in `#### cs-ui-linux`. Inside it `docker/ui_gate.sh` hands over to `angular_gate.sh`, as `cf-ui-linux` does: `setup`, `npm-ci`, `test` (Vitest), then `build` | Vitest | None | Result label `creator_studio ui Linux`. The repo is mounted read-only |
| `obs-linux` | Linux: Docker, image `creator_studio_qt_build:latest` | The `docker run` in `#### obs-linux`: `tools/obs_probe/docker/build_and_test.sh` (CMake with Ninja, build, run `/build/bin/obs_probe_tests`) | gtest | None: the script has no floor. A log without a gtest summary fails; a run that finds 0 tests passes | Result label `obs_probe Linux`. No network, no Conan volume, prints no `STEP` lines. **A test filter is not passed on** |

### Nightly on Windows

Once a night, on `master`, `workstation_tools\nightly\windows.mts` runs these at priority 5 (Someday), in the night worktree `C:\Users\mason\wt\cs\night` (group `nightly-win`). The creator app is a Windows program whose items are tested on Linux, so this is where a Windows-only problem shows. A failure becomes a `2 High` work item. The demo server and site aren't built on Windows: honuware's and `@honuware/ui`'s own nightly gates cover what they're made of.

| Gate | Platform | Steps (in order, each a command) | Count pattern | Floor | Notes |
|---|---|---|---|---|---|
| `obs-win` | Windows: `cmd.exe`, MSVC through VsDevCmd | The script in `#### obs-win`: 1. `configure` (only when `{build_folder}` has no `CMakeCache.txt`) 2. `build`: everything (no target) 3. `tests`: run `bin\obs_probe_tests.exe` | gtest | None. A log without a gtest summary fails (`no test count in the log`); a run that finds 0 tests passes | Result label `obs_probe Windows`. A failed configure stops the gate; a failed build skips the tests. No programs, no `HONUWARE` line |
| `cs-win` | Windows: `cmd.exe`, MSVC through VsDevCmd | The script in `#### cs-win`: 1. `configure`: `cmake --preset x64-Debug` in `creator_app` (only when `{app_build_folder}` has no `CMakeCache.txt`) 2. `build`: everything 3. `tests`: run `bin\creator_tests.exe` | gtest | None. A log without a gtest summary fails | Result label `creator_app Windows`. Without a `creator_app` folder it passes with `0 passed` and says so |

#### obs-win

```bat
@echo off
call "{vsdevcmd}" -arch=x64 -host_arch=x64 >nul 2>&1
set FAILED=0
cd /d "{repo_folder}\tools\obs_probe"
if exist "{build_folder}\CMakeCache.txt" goto configured
cmake --preset x64-Debug
set CODE=%ERRORLEVEL%
echo STEP configure exit=%CODE%
if not "%CODE%"=="0" exit /b 1
:configured
cd /d "{build_folder}"
cmake --build . -j {cpus}
set CODE=%ERRORLEVEL%
echo STEP build exit=%CODE%
if not "%CODE%"=="0" set FAILED=1
if not "%CODE%"=="0" goto programs
cd /d "{build_folder}\bin"
.\obs_probe_tests.exe --gtest_brief=1{filter_arg}
set CODE=%ERRORLEVEL%
echo STEP tests exit=%CODE%
if not "%CODE%"=="0" set FAILED=1
:programs
cd /d "{build_folder}"
exit /b %FAILED%
```

#### obs-linux

```bat
@echo off
docker run --rm --name {container} --cpuset-cpus={cpuset} -v "{repo_folder_docker}/tools/obs_probe:/src" -v {volume_obs_probe}:/build creator_studio_qt_build:latest bash /src/docker/build_and_test.sh
```
```sh
docker image inspect creator_studio_qt_build:latest > /dev/null 2>&1 || docker build -q -t creator_studio_qt_build:latest "{repo_folder_docker}/tools/obs_probe/docker" > /dev/null
docker run --rm --name {container} --cpuset-cpus={cpuset} -v "{repo_folder_docker}/tools/obs_probe:/src" -v {volume_obs_probe}:/build creator_studio_qt_build:latest bash /src/docker/build_and_test.sh
```

#### cs-win

```bat
@echo off
if exist "{repo_folder}\creator_app\CMakeLists.txt" goto found
echo There is no creator_app\CMakeLists.txt, so there is nothing to build or test.
echo [==========] 0 tests from 0 test suites ran.
echo STEP creator_app skipped no creator_app folder yet
exit /b 0
:found
call "{vsdevcmd}" -arch=x64 -host_arch=x64 >nul 2>&1
set QT_QPA_PLATFORM=offscreen
cd /d "{repo_folder}\creator_app"
if exist "{app_build_folder}\CMakeCache.txt" goto configured
cmake --preset x64-Debug
set CODE=%ERRORLEVEL%
echo STEP configure exit=%CODE%
if not "%CODE%"=="0" exit /b 1
:configured
cd /d "{app_build_folder}"
cmake --build . -j {cpus}
set CODE=%ERRORLEVEL%
echo STEP build exit=%CODE%
if not "%CODE%"=="0" exit /b 1
cd /d "{app_build_folder}\bin"
.\creator_tests.exe --gtest_brief=1{filter_arg}
set CODE=%ERRORLEVEL%
echo STEP tests exit=%CODE%
if not "%CODE%"=="0" exit /b 1
exit /b 0
```

#### cs-app-linux

```bat
@echo off
docker run --rm --name {container} --network none --cpuset-cpus={cpuset} -v "{repo_folder_docker}:/src:ro" -v {volume_creator_app}:/build creator_studio_app_build:latest bash /src/docker/app_gate.sh{filter_arg}
```
```sh
docker image inspect creator_studio_app_build:latest > /dev/null 2>&1 || docker build -q -t creator_studio_app_build:latest "{repo_folder_docker}/docker" > /dev/null
docker run --rm --name {container} --network none --cpuset-cpus={cpuset} -v "{repo_folder_docker}:/src:ro" -v {volume_creator_app}:/build creator_studio_app_build:latest bash /src/docker/app_gate.sh{filter_arg}
```

#### cs-server-linux

```bat
@echo off
docker run --rm --name {container} --network knotty-net --cpuset-cpus={cpuset} -v "{repo_folder_docker}:/repo"{codev_mounts} -v honuware-conan2:/root/.conan2 -v {volume}:/build -v wst-ccache:/ccache -v "{tools_folder_docker}/queue/linux:/tools:ro" -e HONUWARE_DB_SSLMODE=disable -e GATE_BUILD_FUNCTION=cs_build -e GATE_TESTS=creator_server_tests -e "GATE_PROGRAMS=creator_database_helper creator_test_helper creator_server" -w / communityfinder_build:latest bash /repo/docker/server_gate.sh{filter_arg}
```
```sh
docker run --rm --name {container} --network knotty-net --cpuset-cpus={cpuset} -v "{repo_folder_docker}:/repo"{codev_mounts} -v honuware-conan2:/root/.conan2 -v {volume}:/build -v wst-ccache:/ccache -v "{tools_folder_docker}/queue/linux:/tools:ro" -e HONUWARE_DB_SSLMODE=disable -e GATE_BUILD_FUNCTION=cs_build -e GATE_TESTS=creator_server_tests -e "GATE_PROGRAMS=creator_database_helper creator_test_helper creator_server" -w / knottyyoga_build:latest bash /repo/docker/server_gate.sh{filter_arg}
```

#### cs-ui-linux

```bat
@echo off
docker run --rm --name {container} --cpuset-cpus={cpuset} -v "{repo_folder_docker}:/repo:ro" -v "{tools_folder_docker}/queue/linux:/tools:ro" -v {npm_cache_volume}:/root/.npm{karma_filter} -e GATE_CHROMIUM=0 -e "GATE_STEP_1=test=npx ng test --watch=false" -e "GATE_STEP_2=build=npx ng build" node:22-bookworm bash /repo/docker/ui_gate.sh
```
```sh
docker run --rm --name {container} --cpuset-cpus={cpuset} -v "{repo_folder_docker}:/repo:ro" -v "{tools_folder_docker}/queue/linux:/tools:ro" -v {npm_cache_volume}:/root/.npm{karma_filter} -e GATE_CHROMIUM=0 -e "GATE_STEP_1=test=npx ng test --watch=false" -e "GATE_STEP_2=build=npx ng build" node:22-bookworm bash /repo/docker/ui_gate.sh
```

### Replays

| Gate | Platform | Steps (in order, each a command) | Count pattern | Floor | Notes |
|---|---|---|---|---|---|
| `cs-replay` | Windows: `cmd.exe`, the slot's Linux build and server | The script in `#### cs-replay`: `checks\replay\run.mts` builds the slot's programs (at `{replay_commit}` when one is given, then back), starts its server on a fresh `stream_*` database, runs each script in `{replay_scripts}` and prints `REPLAY reproduced` (the script failed: the bug is there) or `REPLAY not reproduced` | none | None | Result label `creator_studio demo site replay`. Only `wst replay` and the fix checks run it (Workflow.md § Findings) |

#### cs-replay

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

Read by `core\src\gatelog.ts` (`readGateLog`); `tests\fixtures\*.log` are real logs they're tested on. Colour codes are removed from the log first. Each count is the **last** match in the log; failed-test names are every match, without repeats.

```yaml
ansi: '\x1b\[[0-9;?]*[A-Za-z]'                                    # removed before anything is read
gtest_total: '(?m)^\[==========\] (\d+) tests? from \d+ test (?:suites?|cases?) ran'   # 1 = total
gtest_passed: '(?m)^\[  PASSED  \] (\d+) tests?\.'                 # 1 = passed (0 when absent)
gtest_failed: '(?m)^\[  FAILED  \] (\d+) tests?, listed below'     # 1 = failed (0 when absent)
gtest_skipped: '(?m)^\[  SKIPPED \] (\d+) tests?,'                 # 1 = skipped (0 when absent)
gtest_failed_names: '(?m)^\[  FAILED  \] ([A-Za-z_][\w/.]*)(?:, where .*)?\r?$'   # 1 = test name
vitest_tests: '(?m)^\s*Tests\s+(?:(\d+) failed \| )?(\d+) passed(?: \| (\d+) skipped)? \((\d+)\)'
  # 1 = failed (0 when absent), 2 = passed, 3 = skipped (0 when absent), 4 = total. Vitest names no failed tests.
honuware: '(?m)^HONUWARE (pinned \w+|local .+?)\r?$'               # last match, 1 = "pinned" and the commit, or "local" and the path
step: '(?m)^STEP (\S+) (exit=(-?\d+)|skipped (.*?))\r?$'          # every match: 1 = step, 3 = exit code, 4 = why it was skipped
```

The result line is `gate.ps1`'s (`Format-GateResult`): the label, then the counts and any failed step other than `tests`; `FAILED: ` goes before the counts when anything failed, including a non-zero exit code that nothing else explains.

### Groups

| Group | Gates, in order |
|---|---|
| `obs` | `obs-win`, `obs-linux` |
| `cs-item` | `cs-app-linux`, `cs-server-linux`, `cs-ui-linux`, `obs-linux`: an item's gates (this note's `gates`), Linux only |
| `nightly-win` | `hw-win`, `ky-win`, `ky-ui-win`, `cf-win`, `cf-ui-win`, `hwui-win`, `obs-win`, `cs-win`, `tools-core-win`: the nightly Windows run |

A group's gates run one at a time, in this order.

## Git

| Rule | creator_studio |
|---|---|
| **What Claude may do in git** | In a slot's worktree: commit on `claude/...` branches as each step lands, rebase them onto `master` and rerun the gates; merge into `master` only after you tick `signed_off`, with the gates rerun on the merged tree; delete a merged `claude/...` branch. **Push `master` after sign-off** (OQ-27): done by the kernel's `submitMerge` only, never by a session, never forced. No tags and no other branch pushed. |
| **What a push to `master` starts** | Nothing (no CI configured). Checked 12/9/2026: no `.github\workflows\` folder and no `.gitlab-ci.yml` in `C:\Users\mason\source\repos\creator_studio`. |
