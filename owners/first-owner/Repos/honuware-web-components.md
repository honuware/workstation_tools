---
fileClass: Repo
project: "[[honuware ui]]"
short_name: hwui
folder: C:\Users\mason\source\repos\honuware-web-components
remote: https://github.com/honuware/web_components.git
host: GitHub
production: false
main_branch: master
git_access: commit-and-push
ci: GitHub Actions
gates: hwui-item
slots: 3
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
library: true
used_by:
  - knottyyoga
  - communityfinder
  - creator_studio
---
## Gates

The build queue (`wst gate`, plan 8.3) reads this section: it fills in the placeholders, runs each gate's script, and reads the counts from the log with the patterns below. This section is the only definition of the gates; `gate.ps1` is a one-line shim for `wst gate`.

### Placeholders

| Placeholder | Filled with | Comes from |
|---|---|---|
| `{repo_folder}` | The honuware-web-components checkout being built (the Angular workspace is the repo's root) | stream.json `repos.honuware-web-components` in a slot; without a stream.json, this note's `folder` |
| `{repo_folder_docker}` | `{repo_folder}` with each `\` turned into `/` and no trailing slash | Derived |
| `{npm_cache_volume}` | The npm cache volume | stream.json `linuxVolumes.npm-cache`; default `workstation-tools-npm-cache` (machine-wide) |
| `{karma_filter}` | With a test filter (`wst gate <ui gate> --filter <spec file or glob>`): a space, then `-e "GATE_INCLUDE=` and the filter and `"`; `angular_gate.sh` then runs only the `test` step, on those specs. Otherwise nothing | The caller (`wst gate --filter`) |
| `{cpus}` | How many CPUs a build may use | stream.json `cpus`; default `12` (machine setting, measured in the plan's 0.2) |
| `{cpuset}` | `0-` followed by `{cpus}` minus one (`0-11`) | Derived |
| `{stream}` | The stream's name | stream.json `name`; without a stream.json, `master` |
| `{container}` | `wq-{gate}-{stream}`, lower-cased, each run of characters other than `a-z`, `0-9`, `_`, `.` and `-` turned into one `-` (`wq-hwui-linux-master`) | Derived |
| `{tools_folder_docker}` | workstation_tools' folder, slash form (`C:/Users/mason/source/repos/workstation_tools`) | The folder `gate.ps1` runs from (the `workstation_tools` note's `folder`) |

### Gates

| Gate | Platform | Steps (in order, each a command) | Count pattern | Floor | Notes |
|---|---|---|---|---|---|
| `hwui-linux` | Linux: Docker, image `node:22-bookworm` | The `docker run` in `#### hwui-linux`. Inside it `angular_gate.sh` runs: `setup` (apt: `rsync`, `chromium`), a copy of `/src` to `/work` without `node_modules` and build output, `npm-ci`, then `test`: `npm test`, `lint`: `npm run lint`, `build`: `npm run build` | Karma | None, as `hwui-win`. A failed `setup` or `npm-ci` ends the container before any test, so the log has no count and the gate fails | Result label `@honuware/ui Linux`. The repo is mounted read-only |

An item's gate is the one above (`gates: hwui-item`, OQ-40, plan 6e.2): Linux only. Windows runs once a night instead, below.

### Nightly on Windows

Once a night, on `master`, `workstation_tools\nightly\windows.mts` runs this last, at priority 5 (Someday), in the night worktree `C:\Users\mason\wt\hwui\night` (group `nightly-win`). A night when `master` hasn't moved doesn't run and says so in the Night report; a failure becomes a `2 High` work item with the failing specs or steps and the commits since the last green night, and is in the 9 AM summary. `gate.ps1 hwui` still runs both by hand.

| Gate | Platform | Steps (in order, each a command) | Count pattern | Floor | Notes |
|---|---|---|---|---|---|
| `hwui-win` | Windows: `cmd.exe` | The script in `#### hwui-win`: 1. `test`: `npm test` 2. `lint`: `npm run lint` 3. `build`: `npm run build` | Karma | None. A log without a Karma count fails; a Karma run that stopped part-way counts the specs it never ran as failed | Result label `@honuware/ui Windows`. `npm test` is `ng test honuware-ui --watch=false --browsers=ChromeHeadlessNoSandbox` (package.json). A test filter is ignored |

Every step prints `STEP {name} exit={code}`, and every step runs even when one before it failed, except where noted.

#### hwui-win

```bat
@echo off
set FAILED=0
cd /d "{repo_folder}"
call npm test
set CODE=%ERRORLEVEL%
echo STEP test exit=%CODE%
if not "%CODE%"=="0" set FAILED=1
call npm run lint
set CODE=%ERRORLEVEL%
echo STEP lint exit=%CODE%
if not "%CODE%"=="0" set FAILED=1
call npm run build
set CODE=%ERRORLEVEL%
echo STEP build exit=%CODE%
if not "%CODE%"=="0" set FAILED=1
exit /b %FAILED%
```

#### hwui-linux

```bat
@echo off
docker run --rm --name {container} --cpuset-cpus={cpuset} -v "{repo_folder_docker}:/src:ro" -v "{tools_folder_docker}/queue/linux:/tools:ro" -v {npm_cache_volume}:/root/.npm{karma_filter} -e GATE_CHROMIUM=1 -e "GATE_STEP_1=test=npm test" -e "GATE_STEP_2=lint=npm run lint" -e "GATE_STEP_3=build=npm run build" node:22-bookworm bash /tools/angular_gate.sh
```

### Count patterns

Read by `core\src\gatelog.ts` (`readGateLog`); `tests\fixtures\*.log` are real logs they're tested on. Colour codes are removed from the log first. Karma's `TOTAL` line gives the counts when there is one, else the last `Executed` line does. Each count is the **last** match in the log; failed-spec names are every match, without repeats.

```yaml
ansi: '\x1b\[[0-9;?]*[A-Za-z]'                                    # removed before anything is read
karma_total: 'TOTAL: (?:(\d+) FAILED, )?(\d+) SUCCESS'             # 1 = failed (0 when absent), 2 = passed; total = 1 + 2
karma_executed: 'Executed (\d+) of (\d+)(?: \((\d+) FAILED\))?(?: \(skipped (\d+)\))?'
  # 4 = skipped. Without a TOTAL line it gives the counts: 2 = total, 3 = failed (0 when absent),
  # passed = 1 - failed; when 1 + skipped is under the total, the rest count as failed and the
  # result says "stopped after (1) of (2)".
karma_failed_names: '(?m)^\S.*?\) (.+?) FAILED\r?$'                # 1 = spec name, trimmed; names starting "Executed " are dropped
step: '(?m)^STEP (\S+) (exit=(-?\d+)|skipped (.*?))\r?$'          # every match: 1 = step, 3 = exit code, 4 = why it was skipped
```

The result line is `gate.ps1`'s (`Format-GateResult`): the label, then the counts and any failed step other than `tests`; `FAILED: ` goes before the counts when anything failed, including a non-zero exit code that nothing else explains.

### Groups

| Group | Gates, in order |
|---|---|
| `hwui` | `hwui-win`, `hwui-linux` |
| `hwui-item` | `hwui-linux`: an item's gate (this note's `gates`) |
| `nightly-win` | `hw-win`, `ky-win`, `ky-ui-win`, `cf-win`, `cf-ui-win`, `hwui-win`, `obs-win`, `cs-win`, `tools-core-win`: the nightly Windows run |

A group's gates run one at a time, in this order.

## Git

| Rule | honuware-web-components |
|---|---|
| **What Claude may do in git** | In a slot's worktree: commit on `claude/...` branches as each step lands, rebase them onto `master` and rerun the gates; merge into `master` only after you tick `signed_off`, with the gates rerun on the merged tree; delete a merged `claude/...` branch. **Push `master` after sign-off** (OQ-27): done by the kernel's `submitMerge` only, never by a session, never forced. **Tags: `v*` release tags for `@honuware/ui` only**, as in today's release steps (bump, commit, push, tag, then the apps install the exact version); a `v*` tag is what publishes to npm. No other tags, no other branch pushed. Outside streams, today's rule stands: Claude commits, pushes and tags releases here from its own folder and waits for CI. |
| **What a push to `master` starts** | GitHub Actions, `.github\workflows\ci.yml`: `on: push: branches: [master]` and `tags: ['v*']` (lines 13–19; also pull requests to `master`, and by hand). A push to `master` runs only `verify` ("Lint · Test · Build · Pack", lines 31–64): `npm ci`, lint, `npm test` in headless Chrome, build, `npm pack`, and the tarball uploaded as a run artifact (lines 59–64). **Nothing is published:** `publish` (lines 66–101, `npm publish ./dist/honuware-ui --provenance --access public`) runs only for a `v*` tag (line 69). A newer push cancels a run in progress (lines 26–28). |
