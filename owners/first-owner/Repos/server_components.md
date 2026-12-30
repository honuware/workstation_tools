---
fileClass: Repo
project: "[[honuware]]"
short_name: hw
folder: C:\Users\mason\source\repos\server_components
remote: https://github.com/honuware/server_components.git
host: GitHub
production: false
main_branch: master
git_access: commit-and-push
ci: GitHub Actions
gates: hw-item
slots: 4
server_port:
ng_serve_port:
walkthrough_port:
database:
database_prefix:
linux_volumes:
  - honuware
ui_folder:
migrations: components/platform/business_logic/migration/framework_migrations.cpp
server_program:
database_helper:
claude_md: CLAUDE.md
setup: npm ci --no-audit --no-fund
library: true
used_by:
  - knottyyoga
  - communityfinder
  - creator_studio
library_label: honuware
unmerged_define: FETCHCONTENT_SOURCE_DIR_HONUWARE
unmerged_mount: /honuware
unmerged_variable: HONUWARE_SRC_DIR
pin_pattern: (GIT_TAG|_PIN)
pin_files: '*CMakeLists.txt'
database_host_variable: HONUWARE_DB_HOST
volume_names:
  - honuware=honuware-linux-build
  - honuware-asan=honuware-linux-build-asan
---
An app item that depends on an unmerged honuware item builds against its branch in the same slot's `wt\hw\<slot>` (co-dev); once honuware is pushed, the app's pin moves (D15).

## Gates

The build queue (`wst gate`, plan 8.3) reads this section: it fills in the placeholders, runs each gate's script, and reads the counts from the log with the patterns below. This section is the only definition of the gates; `gate.ps1` is a one-line shim for `wst gate`.

These gates build honuware on its own. An app's gates build it too, at the app's pinned commit, or in co-dev from this repo's checkout (`{honuware_folder_docker}` in the `knottyyoga` and `communityfinder` notes).

### Placeholders

| Placeholder | Filled with | Comes from |
|---|---|---|
| `{repo_folder}` | The server_components checkout being built | stream.json `repos.server_components` in a slot; without a stream.json, this note's `folder` |
| `{repo_folder_docker}` | `{repo_folder}` with each `\` turned into `/` and no trailing slash | Derived |
| `{build_folder}` | `{repo_folder}\out\build\x64-Debug` | Derived |
| `{volume}` | The Linux build volume: the `honuware` entry (this note's `linux_volumes`) | stream.json `linuxVolumes`; default `honuware-linux-build` |
| `{cpus}` | How many CPUs a build may use | stream.json `cpus`; default `12` (machine setting, measured in the plan's 0.2) |
| `{cpuset}` | `0-` followed by `{cpus}` minus one (`0-11`) | Derived |
| `{stream}` | The stream's name | stream.json `name`; without a stream.json, `master` |
| `{container}` | `wq-{gate}-{stream}`, lower-cased, each run of characters other than `a-z`, `0-9`, `_`, `.` and `-` turned into one `-` (`wq-hw-linux-master`) | Derived |
| `{vsdevcmd}` | `C:\Program Files\Microsoft Visual Studio\18\Community\Common7\Tools\VsDevCmd.bat` | Machine setting |
| `{filter_arg}` | With a test filter: a space, then `--gtest_filter=` and the filter. Otherwise nothing | The caller (`gate.ps1 -Filter`) |

### Gates

| Gate | Platform | Steps (in order, each a command) | Count pattern | Floor | Notes |
|---|---|---|---|---|---|
| `hw-linux` | Linux: Docker, image `honuware_build:latest` | The `docker run` in `#### hw-linux`: this repo's own `docker/build_and_test.sh` (build, then `honuware_test_runner`) | gtest | 1700: `MIN_EXPECTED_TESTS` in `docker/build_and_test.sh`, checked inside the container against gtest's `[==========] Running N tests` line, skipped with a filter. Below it the script exits 1 and the result line ends `exit code 1` | Result label `honuware Linux`. Network `knotty-net` (the Postgres container). Prints no `STEP` lines; the Conan volume `honuware-conan2` is shared with the app gates |

An item's gate is the one above (`gates: hw-item`, OQ-40, plan 6e.2): Linux only. Windows runs once a night instead, below.

### Nightly on Windows

Once a night, on `master`, `workstation_tools\nightly\windows.mts` runs this first, at priority 5 (Someday), in the night worktree `C:\Users\mason\wt\hw\night` (group `nightly-win`). A night when `master` hasn't moved doesn't run and says so in the Night report; a failure becomes a `2 High` work item with the compiler's errors or the failing tests and the commits since the last green night, and is in the 9 AM summary. `gate.ps1 hw` still runs both by hand.

| Gate | Platform | Steps (in order, each a command) | Count pattern | Floor | Notes |
|---|---|---|---|---|---|
| `hw-win` | Windows: `cmd.exe`, MSVC through VsDevCmd | The script in `#### hw-win`: 1. `configure` (only when `{build_folder}` has no `CMakeCache.txt`) 2. `build`: everything (no target) 3. `tests`: run `honuware_test_runner.exe` | gtest | None. A log without a gtest summary fails (`no test count in the log`); a run that finds 0 tests passes | Result label `honuware Windows`. A failed configure stops the gate; a failed build skips the tests. No programs, no `HONUWARE` line. Never reconfigured, in a stream or not |

#### hw-win

```bat
@echo off
call "{vsdevcmd}" -arch=x64 -host_arch=x64 >nul 2>&1
set FAILED=0
cd /d "{repo_folder}"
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
cd /d "{build_folder}"
.\honuware_test_runner.exe --gtest_brief=1{filter_arg}
set CODE=%ERRORLEVEL%
echo STEP tests exit=%CODE%
if not "%CODE%"=="0" set FAILED=1
:programs
cd /d "{build_folder}"
exit /b %FAILED%
```

#### hw-linux

```bat
@echo off
docker run --rm --name {container} --network knotty-net --cpuset-cpus={cpuset} -v "{repo_folder_docker}:/src" -v honuware-conan2:/root/.conan2 -v {volume}:/build -v wst-ccache:/ccache -v "{tools_folder_docker}/queue/linux:/tools:ro" -e HONUWARE_DB_SSLMODE=disable -w /src honuware_build:latest bash /tools/with_cache.sh docker/build_and_test.sh{filter_arg}
```
```sh
docker image inspect honuware_build:latest > /dev/null 2>&1 || docker build -q -t honuware_build:latest "{repo_folder_docker}/docker" > /dev/null
docker run --rm --name {container} --network knotty-net --cpuset-cpus={cpuset} -v "{repo_folder_docker}:/src" -v honuware-conan2:/root/.conan2 -v {volume}:/build -v wst-ccache:/ccache -v "{tools_folder_docker}/queue/linux:/tools:ro" -e HONUWARE_DB_SSLMODE=disable -w /src honuware_build:latest bash /tools/with_cache.sh docker/build_and_test.sh{filter_arg}
```

The `sh` block is the cloud slots' (12/22/2026): the first run on a machine builds the image.

### Sanitizers

| Gate | Platform | Steps (in order, each a command) | Count pattern | Floor | Notes |
|---|---|---|---|---|---|
| `hw-asan` | Linux: Docker, image `honuware_sanitizer_build:latest` (built from `workstation_tools\queue\linux\sanitizer.Dockerfile`, cached) | The script in `#### hw-asan`: `image`, then `sanitizer_gate.sh`: the tests built with clang, ASan and UBSan and run, then each fuzzer for 60 s | gtest | None | Result label `honuware sanitizers`. Its own volume (`{asan_volume}`: `honuware-linux-build-asan`, or stream.json `linuxVolumes.honuware-asan`) |

#### hw-asan

```bat
@echo off
docker build -q -t honuware_sanitizer_build:latest -f "{tools_folder}\queue\linux\sanitizer.Dockerfile" "{tools_folder}\queue\linux" >nul
if errorlevel 1 (echo STEP image exit=1& exit /b 1)
docker run --rm --name {container} --network knotty-net --cpuset-cpus={cpuset} -v "{repo_folder_docker}:/src" -v honuware-conan2:/root/.conan2 -v {asan_volume}:/build -v "{tools_folder_docker}/queue/linux:/tools:ro" -e HONUWARE_DB_SSLMODE=disable -e GATE_PROJECT=honuware -w /src honuware_sanitizer_build:latest bash /tools/sanitizer_gate.sh{filter_arg}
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
step: '(?m)^STEP (\S+) (exit=(-?\d+)|skipped (.*?))\r?$'          # every match: 1 = step, 3 = exit code, 4 = why it was skipped
```

The result line is `gate.ps1`'s (`Format-GateResult`): the label, then the counts and any failed step other than `tests`; `FAILED: ` goes before the counts when anything failed, including a non-zero exit code that nothing else explains.

### Groups

| Group | Gates, in order |
|---|---|
| `hw` | `hw-win`, `hw-linux` |
| `hw-item` | `hw-linux`: an item's gate (this note's `gates`) |
| `nightly-win` | `hw-win`, `ky-win`, `ky-ui-win`, `cf-win`, `cf-ui-win`, `hwui-win`, `obs-win`, `cs-win`, `tools-core-win`: the nightly Windows run |

A group's gates run one at a time, in this order. A honuware change an app needs is usually checked with `hw,ky-cpp` (or `hw,cf-win,cf-linux`) from the app's stream.

## Git

| Rule | server_components |
|---|---|
| **What Claude may do in git** | In a slot's worktree: commit on `claude/...` branches as each step lands, rebase them onto `master` and rerun the gates; merge into `master` only after you tick `signed_off`, with the gates rerun on the merged tree; delete a merged `claude/...` branch. **Push `master` after sign-off** (OQ-27): done by the kernel's `submitMerge` only, never by a session, never forced. No tags and no other branch pushed. Outside streams, today's rule stands: Claude commits and pushes this repo from its own folder and waits for CI. |
| **What a push to `master` starts** | *Since 12/21/2026:* one quick job, `push` ("Push to master (full run is nightly)"), which only prints a line and passes in seconds; the full `linux` job's own `if:` skips it on a push (conclusion `skipped`, in a run that reports `success`: green, per ci.R3). The full run happens on pull requests, nightly at 10:00 UTC on `master`, on a tag, and by hand: each pushed commit already passed the same suite in the local Linux gate. *The full run:* GitHub Actions, `.github\workflows\ci.yml`. One job, `linux` ("Linux build + component tests", lines 31–41), on GitHub's `ubuntu-latest` in `gcc:14.2.0` with a `postgres:13.1` service: Conan install, CMake configure, build, then `honuware_test_runner` with a floor of 1700 (`MIN_EXPECTED_TESTS`, line 113; checked at lines 250–273), uploading `test-output.txt` (lines 275–281). A newer push cancels a run in progress (lines 26–28). **Nothing is published or deployed**, and the apps don't move: they build honuware at their pinned commit until the pin is bumped. |
