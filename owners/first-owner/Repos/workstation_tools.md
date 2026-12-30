---
fileClass: Repo
project: "[[workstation_tools]]"
short_name: tools
folder: C:\Users\mason\source\repos\workstation_tools
remote: https://github.com/honuware/workstation_tools.git
host: GitHub
production: false
main_branch: master
git_access: commit
ci: none (wst gate tools-item)
gates: tools-item
slots: 4
server_port:
ng_serve_port:
walkthrough_port:
database:
database_prefix:
linux_volumes:
ui_folder:
migrations:
server_program:
database_helper:
claude_md: CLAUDE.md
setup: npm ci --no-audit --no-fund
---
## Gates

The kernel's two gates (plan 7.1, added 12/11/2026). `wst gate` runs them from the scripts below (plan 8.3); `gate.ps1` is a one-line shim for it. The Windows one also runs the node tests outside the kernel (`packet`, `checks`, `nightly`, `streams`, `dev`), which the retired Pester runner used to run (plan 10.2). They stay off Linux: four of them check Windows paths, and these tools only run on Windows.

### Placeholders

| Placeholder | Filled with | Comes from |
|---|---|---|
| `{repo_folder}` | The workstation_tools checkout being checked | stream.json `repos.workstation_tools` in a slot; without a stream.json, this note's `folder` |
| `{repo_folder_docker}` | `{repo_folder}` with each `\` turned into `/` and no trailing slash | Derived |
| `{tools_linux_docker}` | `workstation_tools\queue\linux`, the same way | Derived |
| `{npm_cache}` | The npm cache volume | stream.json `linuxVolumes.npm-cache`; default `workstation-tools-npm-cache` |
| `{cpuset}` | `0-` followed by the CPUs minus one (`0-11`) | stream.json `cpus`; default 12 |
| `{container}` | `wq-{gate}-{stream}`, lower-cased (`wq-tools-core-linux-master`) | Derived |

### Gates

| Gate | Platform | Steps (in order, each a command) | Count pattern | Floor | Notes |
|---|---|---|---|---|---|
| `tools-core-linux` | Linux: Docker, image `node:22-bookworm` | The `docker run` in `#### tools-core-linux`: `queue\linux\tools_core_gate.sh` copies the repo to `/work` (no `node_modules`, `.venv` or `.git`), then 1. `setup` 2. `npm-ci` in `core` 3. `tsc` 4. `vitest` | vitest | None | Result label `workstation_tools kernel Linux`. The repo is mounted read-only. No database or network needed: the tests make their own scratch vault and bare remote |
| `tools-core-win` | Windows: `cmd.exe` | 0. `copy`: `{repo_folder}` to a new folder under `%TEMP%` (no `node_modules`, `.venv` or `.vs`, whose files Visual Studio keeps locked; a locked file is retried 3 times, then the gate fails); in its `core`: 1. `npm-ci`: `npm ci --no-audit --no-fund` 2. `tsc`: `npx tsc -p tsconfig.json` 3. `vitest`: `npx vitest run`; then in the copy: 4. `npm-ci-fuzzer`: `npm ci` in `checks\api-fuzzer`, which has its own packages 5. `node-tests`: `node --test` on the tests outside `core`; the copy is removed | vitest | None | Result label `workstation_tools kernel Windows`. The count is vitest's; a failing node test shows as the step `node-tests` failing. *In a copy since 12/14:* `npm ci` in the checkout itself replaced `node_modules` under the tick, the stages' `wst` calls and the safety scenarios, which run from it (six of nine scenarios stopped with "Cannot find package") |

#### tools-core-win

```bat
@echo off
set FAILED=0
set WORK=%TEMP%\wst-tools-gate-%RANDOM%%RANDOM%
robocopy "{repo_folder}" "%WORK%" /E /XD node_modules .venv .vs /R:3 /W:2 /NFL /NDL /NJH /NJS /NP
set CODE=%ERRORLEVEL%
if %CODE% GEQ 8 (
  echo STEP copy exit=%CODE%
  exit /b 1
)
echo STEP copy exit=0
cd /d "%WORK%\core"
call npm ci --no-audit --no-fund
set CODE=%ERRORLEVEL%
echo STEP npm-ci exit=%CODE%
if not "%CODE%"=="0" set FAILED=1
call npx tsc -p tsconfig.json
set CODE=%ERRORLEVEL%
echo STEP tsc exit=%CODE%
if not "%CODE%"=="0" set FAILED=1
call npx vitest run
set CODE=%ERRORLEVEL%
echo STEP vitest exit=%CODE%
if not "%CODE%"=="0" set FAILED=1
cd /d "%WORK%\checks\api-fuzzer"
call npm ci --no-audit --no-fund
set CODE=%ERRORLEVEL%
echo STEP npm-ci-fuzzer exit=%CODE%
if not "%CODE%"=="0" set FAILED=1
cd /d "%WORK%"
call node --no-warnings --experimental-strip-types --test --test-force-exit --test-reporter=dot "packet/tests/*.test.mts" "packet/tests/kit.test.mjs" "checks/*/tests/*.test.mts" "nightly/tests/*.test.mts" "streams/tests/*.test.mts" "dev/tests/*.test.mts"
set CODE=%ERRORLEVEL%
echo STEP node-tests exit=%CODE%
if not "%CODE%"=="0" set FAILED=1
cd /d "%TEMP%"
rmdir /s /q "%WORK%"
exit /b %FAILED%
```

#### tools-core-linux

```bat
@echo off
docker run --rm --name {container} --cpuset-cpus={cpuset} -v "{repo_folder_docker}:/src:ro" -v "{tools_linux_docker}:/tools:ro" -v {npm_cache}:/root/.npm node:22-bookworm bash /tools/tools_core_gate.sh
```

### Groups

| Group | Gates, in order |
|---|---|
| `tools-core` | `tools-core-win`, `tools-core-linux` |
| `tools-item` | `tools-core-linux`: the gate for every change, an item's, the hourly checkup's or by hand (this note's `gates`, OQ-40: Linux only). `tools-core-win` runs once a night on `master` (`nightly\windows.mts`; you asked for it on 12/16/2026) |

## Git

| Rule | workstation_tools |
|---|---|
| **What Claude may do in git** | In a slot's worktree: commit on `claude/...` branches as each step lands, rebase them onto `master` and rerun the tests; merge into `master` only after you tick `signed_off`; delete a merged `claude/...` branch. **Push `master` after sign-off** (OQ-27): done by the kernel's `submitMerge` only, never by a session, never forced. No tags and no other branch pushed. |
| **What a push to `master` starts** | Nothing (no CI configured). Checked 12/9/2026: no `.github\workflows\` folder and no `.gitlab-ci.yml` in `C:\Users\mason\source\repos\workstation_tools`. |
