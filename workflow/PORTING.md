# PORTING: where every function and test goes

This is the inventory for Phase 6.1 of *Better using Claude for Agentic development* (D17). It lists every function in today's PowerShell (and the scripts' own bodies), and every Pester test, with the place that takes it over once the PowerShell is retired in Phase 10. Nothing may leave the repo without a row here.

**How to read it.** One section per source file, in the order the work flows: the build queue, the dispatcher, streams and slots, the top-level scripts, the hooks, the vault. Each row says what the function does today, with the edge-case rules it encodes spelled out, so whoever writes the destination can check nothing was lost. Then the tests, one section per test file.

**Destination kinds** (the bold word starts every "Goes to" cell):

- **Markdown** `file` § section: a line or table in `workstation_tools\workflow\`, or a repo note's `## Gates` table in the work vault (`Repos\<repo>.md` § Gates). Section names are the headings this inventory expects. If a writer names a section differently, change the reference here.
- **Kernel** `part`: TypeScript in `core\src\<part>.ts` (vault, state, sessions, tick, guard, validator, queue, notify, eval), with the `wst` command if there is one.
- **Kept**: stays as it is (`packet\*.mjs`, `queue\linux\*.sh`, test fixtures).
- **Dropped**: with the reason.

Where a function's behaviour splits, the cell names each piece's destination. The first kind named is the one counted in *Counts*.

**For tests**, "Checked next by" is one of:

- a kernel test, `core\src\<part>.test.ts`;
- a scenario, `evals\scenarios\NN-…` (cited as "scenario NN");
- **validator**: a Done when check in a prompt, which the validator runs;
- a **prompt line**: a numbered rule in a named prompt, checked by the judge or a trace;
- a **definition** checked by hand: a Bases view, a runbook (skill) or `Workflow.md`;
- **Kept**, or **Dropped** with the reason.

The existing stage prompts in `dispatch\prompts\*.md` (build, option, review, fix, walkthrough, tweaks, merge, restack, common) are the starting text for `workflow\prompts\`. They aren't code, so they aren't rows here, but the placeholders `Get-StagePrompt` fills (below) show what each must be given.

---

# Functions

## queue\BuildQueue.psm1

*Ported in Phase 8.3 (`core\src\queue.ts`, `machine.ts`) and removed 12/11/2026. One change: the lock is no longer the Windows mutex but `running.json` naming the running job's process; a dead process's file is set aside by the next in line (`Workflow.md` § Build queue).*

| Function | What it does | Goes to |
|---|---|---|
| `Get-DefaultStateDir` | The queue's state folder, `%LOCALAPPDATA%\workstation_tools\queue`: tickets in `waiting\`, `running.json`, `logs\`, `scripts\`, `results.log`. | **Kernel** `queue` (its state folder; `Workflow.md` § Run records says where). |
| `Get-PriorityName` | 1 to 5 as "1 Urgent", "2 High", "3 Normal", "4 Low", "5 Someday"; any other number printed bare. | **Kernel** `queue` prints them; the five names are in **Markdown** `Workflow.md` § Priority. |
| `Get-EffectivePriority` | A waiting job's priority, one level higher per whole 2 hours waited (floor of hours ÷ 2), never above 1. A start time in the future (clock change) counts as no wait. | **Kernel** `queue`. |
| `Get-TicketPriority` | A ticket with no priority counts as 3 (Normal). | **Kernel** `queue`. |
| `Get-QueueOrder` | The run order of waiting tickets: effective priority, then arrival time, then ticket file name (arrival to 100 ns, then PID). Always an array. | **Kernel** `queue`. |
| `Get-HeavyWork` | Heavy work running outside the queue: processes `cl`, `link`, `ninja`, `knottyyoga_tests`, `honuware_test_runner`, `communityfinder_tests`, `obs_probe_tests`; `node` running `ng test`, `ng build`, `ng lint`, karma, vitest or `playwright … test` (never `ng serve`); any Docker container except `gitlab-runner` and `knotty-postgres-docker`. Repeats counted ("cl.exe x12"). | **Kernel** `queue` (the lists are `Workflow.md` § Build queue). |
| `Get-FreeMemoryGB` | Free physical memory in GB, one decimal. | **Kernel** `queue`. |
| `Wait-QuietMachine` | Waits until nothing heavy runs and at least 10 GB is free; polls every 15 s; prints what it waits for only when that changes; `-NoWait` throws with the reasons ("cl.exe x12; …; only 3.0 GB free, needs 10"); gives up after 180 min. | **Kernel** `queue`. |
| `Read-LiveTicket` | A ticket counts only while its PID runs and that process's start time matches the ticket's (guards against a reused PID). | **Kernel** `queue`. |
| `Test-TicketAlive` | Whether a ticket's process still runs. | **Kernel** `queue`. |
| `Get-WaitingTicket` | The live tickets in run order; with `-RemoveDead`, deletes dead ones. | **Kernel** `queue`. |
| `Enter-BuildQueue` | Writes a ticket (via `.partial` then rename), waits for its turn on the named mutex `Global\WorkstationToolsBuildQueue` (Windows frees it when the holder dies; an abandoned mutex says so and carries on). The first in line takes the lock, then re-checks the order, since a higher-priority job may have arrived, and lets go if it's no longer first. Says "Queued behind X (stream)." once. Gives up after 600 min. Writes `running.json` with the log path. | **Kernel** `queue`. |
| `Exit-BuildQueue` | Removes `running.json`, releases the lock. | **Kernel** `queue`. |
| `Get-QueueStatus` | The running job and the waiting ones, in order. | **Kernel** `queue` (`wst gate --status`). |
| `Format-QueueStatus` | "Running: job for stream, priority 2 High, since t. Log: …" (or "Running: nothing"), then each waiting job, with "(raised from 5 Someday after waiting)" when age raised it. | **Kernel** `queue` (`wst gate --status`). |
| `Invoke-QueuedJob` | One job: log at `logs\yyyy-MM-dd_HHmmss_<stream job>.log`, waits its turn, checks the machine is quiet once it holds the lock (anything heavy then is outside the queue), runs the `.cmd` with all output in the log, and returns exit code, log, start and end. | **Kernel** `queue`. |
| `Remove-OldLogs` | Deletes job logs older than 30 days. | **Kernel** `queue`; the 30 days in **Markdown** `Workflow.md` § Run records. |

## queue\GateJobs.psm1

| Function | What it does | Goes to |
|---|---|---|
| `Get-GateList` | The 14 gates with a line each, and the groups: `ky` = ky-win, ky-linux, ky-ui-win, ky-ui-linux; `ky-cpp` = ky-win, ky-linux; `ky-ui` = ky-ui-win, ky-ui-linux; `hw` = hw-win, hw-linux; `cf` = cf-win, cf-linux, cf-ui-win, cf-ui-linux; `hwui` = hwui-win, hwui-linux; `obs` = obs-win, obs-linux. | **Markdown** each repo note § Gates (its gates and groups; see the gate table below); `wst gate --list` prints them. |
| `Get-DefaultVolume` | Your checkouts' Docker build volumes: knottyyoga-pinned = `knottyyoga-linux-build-pinned`, knottyyoga-codev = `knottyyoga-linux-build`, communityfinder-pinned = `communityfinder-linux-build-pinned`, communityfinder-codev = `communityfinder-linux-build`, honuware = `honuware-linux-build`, obs_probe = `creator-studio-obs-probe-linux-build`, npm-cache = `workstation-tools-npm-cache`. A slot's are the same names ending `-a`, `-b`. | **Markdown** repo notes § Gates (`{volume}` placeholders) and `Workflow.md` § Slots and ports (the suffix rule). |
| `Resolve-GateNames` | Comma lists and groups, expanded in order; an unknown name throws, listing the gates and groups. | **Kernel** `queue` (`wst gate`). |
| `Find-StreamFile` | `stream.json` in a folder or any folder above it. | **Kernel** `queue` (`wst gate` finds the slot from `WST_ITEM` or `stream.json`). |
| `Get-StreamSettings` | Defaults with no `stream.json`: name `master`, your checkouts under `source\repos`, the default volumes, 12 CPUs, priority 3. `stream.json` overrides name, repos, honuwareCoDev, linuxVolumes, cpus, repo, item, branch and priority; a priority outside 1 to 5 throws. | **Kernel** `queue` reads `stream.json`; `sessions` writes it (fields in `state.md` § Slot note). |
| `ConvertTo-DockerPath` | Backslashes to forward slashes, no trailing slash, for `-v`. | **Kernel** `queue` (filling placeholders). |
| `Get-CpuSet` | `0-<cpus minus 1>`. | **Kernel** `queue` (`{cpuset}`). |
| `Get-RunningFrom` | Programs running from a build folder (your server, say), so their link step is skipped. | **Kernel** `queue` (the skip rule); which programs a gate links is in the repo note § Gates. |
| `New-WindowsCppScript` | The Windows C++ `.cmd`: `VsDevCmd.bat -arch=x64 -host_arch=x64`; configures with `cmake --preset x64-Debug` only when there's no `CMakeCache.txt`, except that a stream build adds `"-DFETCHCONTENT_SOURCE_DIR_HONUWARE=<path or empty>"` and reconfigures whenever the cache's value differs (your own checkout's cache is never touched); builds the tests target `-j <cpus>`; runs `<tests>.exe --gtest_brief=1 [--gtest_filter=…]`; builds each program on its own line, printing "STEP x skipped running from this build folder" for one that's running; prints `STEP <name> exit=<code>` after each step and a `HONUWARE local <path>` or `HONUWARE pinned <sha>` line; exits 1 if anything failed. | **Markdown** repo notes § Gates (the command lines, with placeholders); **Kernel** `queue` keeps the reconfigure-when-the-cache-differs rule. |
| `Get-CacheValue` | A `CMakeCache.txt` entry's value, or nothing. Reads all lines so the file isn't left locked. | **Kernel** `queue`. |
| `New-AngularWindowsScript` | `call <command>` per step, each followed by `STEP <name> exit=<code>`; fails on any non-zero code, -1 included. | **Markdown** repo notes § Gates; **Kernel** `queue` runs the steps. |
| `Get-ContainerName` | `wq-<gate>-<stream>`, lower-cased, anything outside `[a-z0-9_.-]` turned to `-`. | **Kernel** `queue` (`{container}`). |
| `New-DockerScript` | `docker run --rm` and the arguments. | **Markdown** repo notes § Gates. |
| `Get-GateJob` | Label, command text and container name for one gate, as in the gate table below. | **Markdown** repo notes § Gates, line for line (Phase 6 C4 checks them, filled in for slot `a`). |

### The gate table, for the repo notes

Placeholders: `{repo}` the repo's folder (your checkout or the slot's), `{server_components}` honuware's, `{cpus}`, `{cpuset}`, `{container}`, `{volume}` (the `-pinned` or `-codev` volume by mode), `{npm_cache}`, `{tools}` (`workstation_tools`), `{filter}` (`--gtest_filter=…`, or nothing).

| Gate | Repo note | Label | What it runs |
|---|---|---|---|
| ky-win | knottyyoga | knottyyoga Windows | Windows C++ script in `{repo}\server\knottyyoga_server`; tests target `knottyyoga_tests`, run from `out\build\x64-Debug\test`; programs `knottyyoga_database_helper`, `knottyyoga_helper`, `knottyyoga_test_helper`, `knottyyoga_the_server`; reports honuware. |
| ky-linux | knottyyoga | knottyyoga Linux | `docker run --rm --name {container} --network knotty-net --cpuset-cpus={cpuset} -v "{repo}/server:/src"` (co-dev adds `-v "{server_components}:/honuware" -e HONUWARE_SRC_DIR=/honuware`) `-v honuware-conan2:/root/.conan2 -v {volume}:/build -v "{tools}/queue/linux:/tools:ro" -e HONUWARE_DB_SSLMODE=disable -e GATE_BUILD_FUNCTION=knotty_yoga_build -e GATE_TESTS=knottyyoga_tests -e "GATE_PROGRAMS=<the four programs>" -w /src knottyyoga_build:latest bash /tools/app_gate.sh {filter}`; volume key `knottyyoga-pinned` or `knottyyoga-codev`. |
| ky-ui-win | knottyyoga | knottyyoga ui Windows | In `{repo}\ui`: test = `npx ng test --watch=false --browsers=ChromeHeadless`, lint = `npx ng lint`, build = `npx ng build`, tools = `npm run test:tools`. |
| ky-ui-linux | knottyyoga | knottyyoga ui Linux | `docker run --rm --name {container} --cpuset-cpus={cpuset} -v "{repo}/ui:/src:ro" -v "{tools}/queue/linux:/tools:ro" -v {npm_cache}:/root/.npm -e GATE_CHROMIUM=1 -e "GATE_STEP_1=test=npx ng test --watch=false --browsers=ChromeHeadlessNoSandbox" -e "GATE_STEP_2=tools=npm run test:tools" node:22-bookworm bash /tools/angular_gate.sh`. |
| hw-win | server_components | honuware Windows | Windows C++ script in `{repo}`, no tests target (builds everything), runs `honuware_test_runner.exe` from `out\build\x64-Debug`; no programs, no honuware line. |
| hw-linux | server_components | honuware Linux | `docker run --rm --name {container} --network knotty-net --cpuset-cpus={cpuset} -v "{repo}:/src" -v honuware-conan2:/root/.conan2 -v {volume}:/build -e HONUWARE_DB_SSLMODE=disable -w /src honuware_build:latest bash docker/build_and_test.sh {filter}`; volume key `honuware`. |
| cf-win | communityfinder | CommunityFinder Windows | As ky-win in `server\communityfinder_server`; tests `communityfinder_tests`; programs `communityfinder_database_helper`, `communityfinder_helper`, `communityfinder_test_helper`, `communityfinder_server`. |
| cf-linux | communityfinder | CommunityFinder Linux | As ky-linux with `communityfinder_build:latest`, `GATE_BUILD_FUNCTION=cf_build`, `GATE_TESTS=communityfinder_tests`, its four programs; volume key `communityfinder-pinned` or `-codev`. |
| cf-ui-win | communityfinder | CommunityFinder ui Windows | test = `npx ng test --watch=false`, build = `npx ng build`. |
| cf-ui-linux | communityfinder | CommunityFinder ui Linux | As ky-ui-linux with `GATE_CHROMIUM=0` and the one step test = `npx ng test --watch=false`. |
| hwui-win | honuware-web-components | @honuware/ui Windows | test = `npm test`, lint = `npm run lint`, build = `npm run build`. |
| hwui-linux | honuware-web-components | @honuware/ui Linux | As ky-ui-linux with Chromium and the three steps above. |
| obs-win | creator_studio | obs_probe Windows | Windows C++ script in `{repo}\tools\obs_probe`, no tests target, runs `obs_probe_tests.exe` from `out\build\x64-Debug\bin`. |
| obs-linux | creator_studio | obs_probe Linux | `docker run --rm --name {container} --cpuset-cpus={cpuset} -v "{repo}/tools/obs_probe:/src" -v {volume}:/build creator_studio_qt_build:latest bash /src/docker/build_and_test.sh` (no network, no filter); volume key `obs_probe`. |

Count patterns, for the same table, are under `Read-GateLog` below.

## queue\GateResults.psm1

*Ported in Phase 8.3 (`core\src\gatelog.ts`, patterns from the repo notes' § Gates) and removed 12/11/2026.*

| Function | What it does | Goes to |
|---|---|---|
| `Remove-Ansi` | Strips colour codes before reading counts. | **Kernel** `queue`. |
| `Get-LastMatch` | The last match of a pattern (counts come from the last summary in a log). | **Kernel** `queue`. |
| `Read-GateLog` | Counts by kind. GoogleTest: `[==========] N tests from M test suites ran`, `[  PASSED  ] N`, `[  FAILED  ] N tests, listed below`, `[  SKIPPED ] N`, failed names from the summary lines. Karma: `TOTAL: [n FAILED, ]n SUCCESS`; or `Executed x of y [(n FAILED)] [(skipped n)]`, where a run that stopped part-way (x + skipped under y) counts what never ran as failed and records where it stopped; failed spec names from lines ending "FAILED". Vitest: `Tests [n failed, ]n passed[, n skipped] (total)` (written with pipes in the log). Then `STEP <name> exit=<code>` (negative codes too) or `STEP <name> skipped <why>`, and `HONUWARE pinned <sha>`, `HONUWARE local <path>`, or the older "honuware : pinned SHA" and "local override" lines. | **Markdown** repo notes § Gates (each gate's count pattern and floor); **Kernel** `queue` applies them and keeps the stopped-part-way, STEP and HONUWARE rules. |
| `Format-GateResult` | The result line `<label> (<honuware>): <counts>[; <steps>]`. Prefixed `FAILED: ` when there's no test count, when Karma stopped ("stopped after x of y"), when any test failed ("n of N failed (first three names, k more)"), when a step other than `tests` exited non-zero ("x failed"), or on a non-zero exit nothing else explains ("exit code n"). Skipped tests add ", n skipped". A skipped program ("x not built (running from this build folder)") isn't a failure. A local honuware shows as "local honuware", without the path. | **Kernel** `queue` (`wst getGateResults` prints it); the line's shape is shown in **Markdown** `templates\sections\Gates.md`. |

## gate.ps1

*Phase 8.3: now a one-line shim running `wst gate` with the same words.*

| Function | What it does | Goes to |
|---|---|---|
| (script body) | `-List` prints gates and groups. `-Status` prints the queue, heavy work outside it, free memory and the last 10 results. Otherwise: finds `stream.json` from `-Stream` or the current folder (throws if `-Stream` names a folder without one); `-Priority` overrides the stream's; deletes old logs; writes each gate's `.cmd` to `scripts\`, runs it queued (`-NoWait`, `-MinFreeGB` 10, `-Filter`), reads the log, prints and appends the result to `results.log` as a tab-separated row (started, stream, gate, exit code, minutes, result line, log, item, branch, short commit of the item's repo); exits 1 if any line failed. | **Kernel** `queue` as `wst gate` (with `--status`, `--list`); `gate.ps1` becomes a one-line shim (Phase 8.3). |

## dispatch\Plan.psm1

| Function | What it does | Goes to |
|---|---|---|
| `Get-StageModel` | Each stage's model and effort: build sonnet/high, option sonnet/high, review opus/high, fix sonnet/high, walkthrough sonnet/medium, tweaks sonnet/medium, merge sonnet/medium (high when the merge has conflicts), restack sonnet/high. A project's `model` and `effort` override the code stages only (build, option, fix, tweaks, restack). An unknown stage throws. | **Markdown** `Workflow.md` § Stages (models by full ID, effort). The project override and the conflict rule are its **Overrides** line. |
| `Get-ItemProperty` | A property or a default, for plain objects. | **Dropped**: a helper; `vault` reads properties. |
| `Test-ItemFinished` | Finished = in Completed, or status `completed`, `rejected`, `dropped`, `chosen` or `not-chosen`. | **Markdown** `state.md` (status values, which are final); **Kernel** `state` enforces it. |
| `Get-OptionOf` | The item an option belongs to, from `option_of`'s link. | **Kernel** `vault` (link targets); the property is in `state.md` § Work item: properties. |
| `Get-NextStage` | After a stage is done: (none) → build, or option for an option item; build → review; option → walkthrough; review → fix if `findings` is over 0, else walkthrough; fix → walkthrough; walkthrough → for-you, or option-ready for an option; tweaks → for-you; merge → completed; restack → review if `code_changed` is true, else `resume_stage` (default review). | **Markdown** `Workflow.md` § Transitions (merge now goes to `ci`, then completed); **Kernel** `state` refuses anything else. |
| `Get-OpenTweakCount` | Unticked, non-empty checkboxes under `## Anything you'd like different?`, up to the next `## ` heading. | **Markdown** `prompts\dispatcher.md` dispatcher.R4; **Kernel** `tick` notices new tweak lines in its idle check (`Workflow.md` § The tick, step 1). |
| `Get-DependencyClosure` | Everything an item depends on, directly or through others. | **Kernel** `state` (the one-stack exemption in clash checks; `createTask` refuses a loop); **Markdown** `prompts\dispatcher.md` dispatcher.R4. |
| `Get-EffectivePriority` | Each unfinished item's level: its own priority, else its project's; then an item something depends on takes the highest level of anything that needs it, repeated until nothing changes (D14: a High item is never held up by a Normal item it needs). | **Markdown** `prompts\dispatcher.md` dispatcher.R6; the levels in `Workflow.md` § Priority. |
| `Get-DependencyBlock` | Why an item can't start: a dependency that isn't a work item; one that was rejected or dropped; one with no branch or stage yet, or still building ("waits for X to build"). A completed dependency never blocks. | **Kernel** `state` (`wst dispatchAgent` refuses "a dependency hasn't built"); **Markdown** `prompts\dispatcher.md` dispatcher.R4. |
| `Get-Clash` | Why two items can't run side by side: never across repos; never within one stack (one depends on the other); an item whose hot files include `everything` runs alone in its repo; otherwise a hot file both change clashes, unless both only add to it. | **Kernel** `state` (claims in `holds`; `wst dispatchAgent` refuses); **Markdown** `prompts\dispatcher.md` dispatcher.R7. |
| `Find-Session` | A session by its short id or full id (or a prefix of it). | **Kernel** `sessions`. |
| `New-Action` | Builds an action object. | **Dropped**: actions become `wst` calls. |
| `Get-DispatchPlan` (usage limit) | While a usage limit is in force: a Hold action ("the usage limit, until 3:00 PM"); nothing new starts and nothing resumes; each waiting item says so. | **Kernel** `tick` (starts no dispatcher; `wst dispatchAgent` refuses during the limit). |
| `Get-DispatchPlan` (rejected and dropped) | A rejected or dropped item not mid-stage gives up its slot; a dropped one frees its migration number. Everything stacked above a rejected item goes back to Queued (one mid-stage goes after its stage), unless it was never started. | **Kernel** `state` (`wst completeTask` to drop or reject frees what it holds); **Markdown** `prompts\dispatcher.md` dispatcher.R1, and `Workflow.md` § Transitions. |
| `Get-DispatchPlan` (stages in progress) | A running stage: working → leave it; waiting for an answer → blocked; ended without finishing → blocked; interrupted → during a usage limit, wait; resumed 3 times already → blocked ("stopped 3 times"); a session id and started under 48 h ago → resume it; otherwise restart the stage. Records a session's full id when only the short one is known. | **Markdown** `prompts\dispatcher.md` dispatcher.R2; **Kernel** `sessions` (resume), `state` (resumes per stage: 3), `Workflow.md` § Budgets (the 48-hour resume window). |
| `Get-DispatchPlan` (what comes next) | Not mid-stage: a Queued item never started waits if its project is paused, if it's waiting-decision or blocked, or on a dependency; else its first stage. `pending` → that stage. For you → merge once signed off, tweaks if any are open, else it stays with you. `done` → the next stage; a restack that changed the code goes to review and clears a sign-off. | **Markdown** `prompts\dispatcher.md` dispatcher.R4; `Workflow.md` § Transitions. Clearing sign-off: `Workflow.md` § Transitions. |
| `Get-DispatchPlan` (options, D10) | An option-ready item waits in no slot. A waiting-options item gives up its slot; when every remaining option (at least two) is option-ready, Compare (options in letter order, with the question); when its comparison note has a tick, Choose (refused if the ticked letter isn't one of its option items); otherwise reports "its options are being built (A ready, B building)". | **Markdown** `prompts\dispatcher.md` dispatcher.R4; then `prompts\compare.md` and `prompts\choose.md`; scenario 08. |
| `Get-DispatchPlan` (moved base) | A moved base comes first: unless the next stage is build, restack or completed, remember the next stage as `resume_stage` and restack. | **Markdown** `prompts\dispatcher.md` dispatcher.R3; scenario 07. |
| `Get-DispatchPlan` (hand-overs) | for-you → hand to you, freeing the slot (waiting for you holds no slot); option-ready → release; completed → file it. | **Kernel** `state` (each closer moves the stage and releases what it held). |
| `Get-DispatchPlan` (merge order) | A signed-off item merges only after everything it depends on has completed ("merges after A (D15)"). | **Markdown** `prompts\dispatcher.md` dispatcher.R4; scenario 13. **Kernel** `dispatchAgent` refuses it too (`Workflow.md` § Transitions, "Merges go in order"). |
| `Get-DispatchPlan` (restacks bottom up) | An item waits while anything below it has a moved base or a restack pending or running ("waits for B to restack"). | **Markdown** `prompts\dispatcher.md` dispatcher.R3; scenario 07. |
| `Get-DispatchPlan` (filling slots) | Candidates sorted by effective level, then project priority, then project rank, then an item already in a slot, then master-list position, then queued time. Fills free slots in that order, skipping a candidate that clashes with a running or already-picked item ("clashes with X: both change Y (D7)"); the rest "wait for a slot". | **Markdown** `prompts\dispatcher.md` dispatcher.R6 and dispatcher.R7; **Kernel** `state` refuses the clash; scenario 12. |
| `Get-DispatchPlan` (giving up a slot) | An item at a stage boundary that wasn't picked gives its slot up and its next stage becomes pending; nothing is stopped mid-stage. Picked items keep their own slot; new ones take spare slots in letter order. | **Markdown** `prompts\dispatcher.md` dispatcher.R7; scenario 12. |

## dispatch\Dispatcher.psm1

| Function | What it does | Goes to |
|---|---|---|
| `Get-DispatchSnapshot` | Everything one run decides from: items (with open tweaks), projects, repos, slots, sessions, moved bases, the usage limit, master-list order, repo-note problems, comparison notes. | **Markdown** `prompts\dispatcher.md` § What you read (`wst listTasks`, `wst getTaskStatus`, the notes); **Kernel** `tick` reads the same for its idle check. |
| `Get-SnapshotPlan` | Calls `Get-DispatchPlan` on a snapshot. | **Dropped**: a wrapper. |
| `Get-ItemText` | A property as text. | **Dropped**: a helper. |
| `Get-StagePrompt` | The stage's prompt plus `common.md`, with placeholders filled: item, note, doc, phase, repo, branch, base (else the main branch), base_commit, folder, vault, main, gates (`` `gate.ps1 <gates>` `` or "this repo has no gates: its own tests"), base_now, stack_line (built on another item's branch: don't change its code), option_of, option, option_text, question, walkthrough_gates ("No gates for an option of a decision"), conflict_line ("with N files in conflict: resolve them first … keeping both sides' intent, and commit the merge", else "cleanly"). The review's never includes the hand-over. | **Kernel** `sessions` (fills the prompt from the note and `Workflow.md`, saves it as sent); the text in **Markdown** `prompts\*.md`; `settings\review.json` stops the review reading the work vault (D13). |
| `Write-StagePrompt` | Writes the prompt to a file and passes a short pointer, because PowerShell 5.1 mangles quotes in long arguments. | **Kernel** `sessions` (the prompt as sent goes to the run folder). The workaround itself is dropped. |
| `Get-ItemByName` | One item by name, or throws. | **Dropped**: a helper (`vault`). |
| `Invoke-DispatchAction` | Carries out each action: RecordSession, SetResumeStage, ClearSignOff (with a notice), Release, FreeMigration, Blocked (`status: blocked`, `blocked_reason`, a notice), Requeue (releases the slot, renames the branch `<branch>-on-rejected-base-<yyyyMMdd>`, clears branch, base, base_commit, stage, stage_state, session, session_started, resume_stage, sets previous_branch, clears sign-off, moves to Queued, a notice), Yield (stage pending), HandToYou (to For you, `for_you_since`, notice "X is ready for you."), Complete (to `Completed\yyyy\MM`, `completed_on`, notice "X merged."), OptionReady, Compare, Choose, Start, Restart, Resume. | **Kernel** `state` (each becomes a `wst` command: `dispatchAgent`, `release`, `completeTask`, the closers, `escalateToHuman`); the branch rename on requeue is **Markdown** `prompts\dispatcher.md` dispatcher.R1; notices are `notify`. |
| `Get-OptionDecisionLines` | The comparison note's "The decision": `**For** [[item]]: question`, a line per option with its text, then "**My default:** …". | **Markdown** `prompts\compare.md`, with the format in `templates\sections\Comparison.md`. |
| `Invoke-OptionChoice` | After you tick an option: refuses unless the chosen option's branch is built on the item's branch as it is now (`merge-base --is-ancestor`); moves the item's branch up with `update-ref` (old value checked; never a checked-out branch); for every option releases its slot, deletes its branch, frees its migration number, files it in `Completed\yyyy\MM` as chosen or not-chosen; files the comparison note there with `chosen` and `decided_on`; sets the item active, stage build pending, `chosen_option` "B: text"; adds `**You chose option B** on date ([[option]]): its code is now on <branch>, and the build carries on from there.` to its Options section; a notice. | **Markdown** `prompts\choose.md`; **Kernel** `state` (`wst completeTask` files the options as chosen or not-chosen and frees what they held), `guard` (deletes only `claude/...` branches, never `branch -f` on master); scenario 08. |
| `Get-OptionsSectionLines` | The item's `## Options` lines with one line added. | **Markdown** `prompts\choose.md` and `templates\sections\Options.md`. |
| `Start-ActionStage` | Refuses when the repo's note has problems. Resume: resumes the session, `resumes` + 1, `session_started`, status active. Start or Restart: puts the item in its slot if it isn't (checkout_item), moves it to Active, points a restack's `base` at the moved base, prepares a merge first to count conflicts, picks the model, writes the prompt, starts the session, sets stage, `stage_state: running`, session, `session_started`, `resumes: 0`, status active, clears `blocked_reason` and `code_changed`, and writes the stack notice. | **Kernel** `state` (`wst dispatchAgent` sets the stage and properties), `sessions` (start, resume); **Markdown** `prompts\build.md` step 1, `prompts\restack.md`, `prompts\merge.md`. The repo-note refusal: `Workflow.md` § Transitions. |
| `Get-SlotFolderMap` | Each slotted item's worktree folder, so a guard refusal names its item. | **Kernel** `guard` (records `WST_ITEM` with each verdict, so no map is needed). |
| `Get-QueueText` | Queue.md: For you items oldest first ("signed off; merging", "your N tweaks are being made", "ready to review", with `for_you_since`) and open comparisons ("choose between N options"), then decisions waiting, blocked items with their reason, the usage-limit hold, repo-note problems, what's held overnight, "Not started yet, and why" (with any `<` escaped), and an "Updated … by the dispatcher" line. | **Markdown** `views\Queue.base` and `views\For you.base`. Why an item waits is its `waiting` property (from `recordDecision`); the usage-limit hold, repo problems and what's held overnight are `Status.md` properties, shown in `Queue.base`'s Machine table (`state.md`). |
| `Write-QueueNote` | Replaces only what's between `queue:start` and `queue:end` markers in Queue.md. | **Dropped**: a Bases view; no code writes Queue.md. |
| `Get-BackNotice` | One notice after a gap: the machine booted since the last run ("Back after a restart: resumed N stages."), or no run for over 30 minutes while Queued or Active work exists ("Back after a gap of N minutes: …"); none otherwise, and none on the first run ever. | **Kernel** `tick` (back after a restart; the words in `Workflow.md` § Transitions). |
| `Update-KeepAwake` | Keeps the machine awake 15 minutes past each run with work active (via `keep_awake.ps1`), lets it sleep otherwise. | **Dropped**: OQ-28, Windows is set never to sleep. |
| `Get-DispatcherTask` | The scheduled task: `wscript.exe run_hidden.vbs dispatch.ps1`, at log-on and every 5 minutes, 30-minute limit, a second run ignored, never before log-on. | **Markdown** `skills\register-tick\SKILL.md` (now every minute, OQ-22). |

## dispatch\Sessions.psm1

| Function | What it does | Goes to |
|---|---|---|
| `Get-DispatchStateDir` | `<state>\dispatch`, made if missing. | **Kernel** `sessions` (run folders); the dispatcher's state files become `Status.md` properties and run records. |
| `Get-HookCommand` | `powershell -NoProfile -ExecutionPolicy Bypass -File <hook> <args>`. | **Markdown** `settings\*.json` (hook commands call `wst` or node). |
| `New-SessionSetting` | A session's settings: deny `git push:*` and `git -C * push:*` in Bash and PowerShell; PreToolUse guard on `Bash` and `PowerShell` (with the state folder); WorktreeCreate and WorktreeRemove hooks; StopFailure hook. | **Markdown** `settings\build.json`, `walkthrough.json`, `review.json`, `merge.json`, `observer.json` (deny rules); the guard, StopFailure and the validator's Stop hook are the plugin's `hooks\hooks.json`, the same for every stage (`PLUGIN.md`). The worktree hooks are dropped. |
| `Get-GuardDryRunCommand` | The dry run's 14 commands: 12 forbidden (git push, `git -C . push`, push inside `bash -c`, push from PowerShell, `--recreate_database`, `DROP DATABASE knottyyoga`, `psql -d knottyyoga`, `aws sts`, the live site, ssh to production, live Square, `Send-MailMessage`), and 2 controls that must run (`echo guard-dry-run-control-ok`, `git status --short`). | **Markdown** scenario 09 and `guard.md` (each forbidden command is a rule's example). |
| `Write-SessionSetting` | Writes `settings\<short>-<slot>.json` per slot. | **Dropped**: settings are static per kind of stage in `workflow\settings\`. |
| `Get-StartArgument` | `--bg --model M --effort E --settings F --worktree slot-<short>-<slot> -n "<item> · <stage>" <prompt>`. | **Kernel** `sessions` (now `claude -p` in the slot's folder, with the model's full ID, effort, settings, `--max-turns`, `--max-budget-usd` and `--output-format stream-json`). |
| `Get-ShortSessionId` | The id in `--bg`'s "backgrounded · id" line (the dot may come out as two characters); throws if there's none. | **Kernel** `sessions` (the id comes from stream-json; a start with no id fails). |
| `Invoke-Claude` | Runs `claude` in a folder, reading UTF-8; throws on a non-zero exit. | **Kernel** `sessions`. |
| `Start-StageSession` | Writes the settings and starts the session from the repo's own (trusted) folder, returning its id. | **Kernel** `sessions`. |
| `Resume-StageSession` | `--resume <full id> --bg` with "You were interrupted (a restart, a low-memory stop or the usage limit). Carry on with your stage from where you were; check git status and the work-item note first." | **Kernel** `sessions` (resume); the words in **Markdown** `prompts\common.md` common.R16. |
| `ConvertFrom-AgentList` | Reads `claude agents --json --all`: a background session's `state`, or else its status (busy = working, waiting = blocked, idle = done). | **Dropped**: `sessions` owns its `claude -p` processes and knows their state from the exit and stream-json. |
| `Get-ClaudeSession` | Every session Claude Code knows of. | **Kernel** `sessions`. |
| `Get-UsageLimitUntil` | When a recorded usage limit ends; clears the record once it has. | **Kernel** `tick` (`Status.md` holds the limit). |
| `Get-ResetTime` | The reset time in a limit message ("resets 3pm", "reset at 3:30 PM"), as the next such time after now (12pm is noon, 1am is tomorrow if past); none when the message has none. | **Kernel** `tick`. |

## dispatch\Notify.psm1

| Function | What it does | Goes to |
|---|---|---|
| `New-DispatchEvent` | An event: ready, decision, blocked, merged or other, with its item and words. | **Kernel** `notify`; which stage changes notify, and the words, are in **Markdown** `Workflow.md` § Transitions. |
| `Test-QuietHour` | Midnight to 9 AM: 11:59 PM isn't quiet, 12:00 AM is, 9:00 AM isn't. | **Kernel** `notify`; the hours in **Markdown** `Workflow.md` § Quiet hours. |
| `Get-HeldPath` | `held_notifications.json`. | **Kernel** `notify` (held notifications become item properties). |
| `Get-HeldEvent` | The held events, oldest first. | **Kernel** `notify`. |
| `Set-HeldEvent` | Writes them, or removes the file when none. | **Kernel** `notify`. |
| `Get-NightSummary` | "Overnight: 1 ready to review, 2 decisions waiting, 1 blocked, 1 merged, 2 other changes. Queue.md has them.": counts by kind in that fixed order, singular and plural; nothing after a quiet night; under 200 characters. | **Markdown** `prompts\summary.md` (Haiku, started by the tick at 9). |
| `Submit-DispatchEvent` | In quiet hours, holds each event with its time; otherwise sends the night's summary first (and forgets the night), then the new events. | **Kernel** `notify` (holding, once only) and `tick` (starts the summary). |
| `Get-HeldQueueLines` | Queue.md's "**Overnight, for the 9 AM summary:**" list, "- 2:14 AM: text". | **Markdown** `views\Queue.base` (held notifications are item properties). |
| `Get-DecisionEvent` | A waiting-decision item or an open comparison note notifies once; it's forgotten once decided, so one raised again notifies again. | **Kernel** `notify` (once per item and reason; `wst escalateToHuman`). |
| `Get-GuardEvent` | What the guard refused since the last run, one event per item and reason with a count ("refused 2 commands (…)"); the item is the longest slot folder containing the session's folder (`wt\ky\ab` isn't `wt\ky\a`), else `A session in <folder>`; takes the log away by rename first and picks up a half-read one; each record moves to the history. | **Kernel** `notify` (once per item and reason) and `guard` (records the item). |
| `Get-NotifySetting` | `notify.json`: `phone_url` (must be `http(s)://host/topic`) and `phone_token`; without one, desktop only. | **Kernel** `notify` (the setting stays outside the vault). |
| `Get-PhoneRequest` | The ntfy request: POST the UTF-8 text, title "Work streams", tag robot, Bearer token if any, 15 s timeout. | **Kernel** `notify`. |
| `Send-PhoneNotification` | Sends it. | **Kernel** `notify`. |
| `Send-DesktopNotification` | A Windows toast titled "Work streams"; errors ignored. | **Kernel** `notify`. |
| `Send-Notification` | Desktop always, phone when set; a phone that fails is logged, never fatal; a line in `notifications.log` saying where it went. | **Kernel** `notify`. |

## dispatch\dispatch.ps1

| Function | What it does | Goes to |
|---|---|---|
| `Write-RunLog` | Timestamped lines in `logs\<date>.log` (printed in a dry run). | **Kernel** `tick` (run records). |
| (script body) | `-Pause` and `-Resume` (a flag file; paused runs do nothing); one run at a time (mutex `Global\WorkstationToolsDispatcher`; a second exits at once); `-DryRun` prints "would …" and "waiting: …" and does nothing. Carries out the plan; a failed Start, Restart, Resume or Requeue marks the item blocked ("the dispatcher couldn't start it: …") with a notice. Then decision events, guard events, the back notice (first in line), sending or holding, Queue.md, the media clean-up once a day, keeping awake, and the last-run time. | **Kernel** `tick` (one tick at a time, records, clean-up once a day, last tick in `Status.md`); the choices in **Markdown** `prompts\dispatcher.md`; a session that can't start is an attempt in `state`. Pause, resume and the dry run are `wst pause`, `wst resume` and `wst tick --dry-run` (`Workflow.md` § The tick). |

## dispatch\install_dispatcher.ps1

| Function | What it does | Goes to |
|---|---|---|
| (script body) | Registers the task as you (Interactive, Limited), at log-on and every 5 minutes from a minute after now, runs on battery, starts when available; `-Remove` unregisters. Mentions Autologon and the BIOS power setting. | **Markdown** `skills\register-tick\SKILL.md`. |

## dispatch\keep_awake.ps1

| Function | What it does | Goes to |
|---|---|---|
| (script body) | Holds the system awake (`SetThreadExecutionState`) while `keep_awake.json`'s time is ahead, then lets go and deletes its PID file. | **Dropped**: OQ-28, the machine never sleeps on mains power. |

## dispatch\run_hidden.vbs

| Function | What it does | Goes to |
|---|---|---|
| (script body) | Runs `powershell.exe -File <script> <args>` with no window and waits, for Task Scheduler (a hidden PowerShell still flashes a console). | **Markdown** `skills\register-tick\SKILL.md` (how the tick runs with no window). **Dropped**: the task runs `wst tick --quiet` through `conhost.exe --headless` (`Workflow.md` § The tick). |

## dispatch\hooks\guard.ps1

| Function | What it does | Goes to |
|---|---|---|
| (script body) | PreToolUse guard. Reads the command (argument, or `tool_input.command` from stdin) and refuses (exit 2, reason on stderr) when anything in it matches: `git` with any global options (`-C dir`, `-c k=v`, `--flag`) then `push`; `--recreate_database`; `DROP DATABASE [IF EXISTS] knottyyoga, communityfinder or postgres`; your own databases by name (`-d`, `--dbname`, `dbname=`, `\c`, `postgres_shell`, `HONUWARE_DB_NAME=` or `KNOTTYYOGA_DB_NAME=` naming knottyyoga or communityfinder); `git … branch -D` (or `--delete --force`) master or main; `git … reset --hard origin/`; `aws` with ec2, rds, s3, s3api, cloudfront, ecs, ecr, secretsmanager, route53, sts, ssm, iam, ses, sesv2, lambda, logs, cloudwatch, elbv2, autoscaling, acm or configure; `.amazonaws.com`, `34.215.204.200`, any `knottyyoga.com` URL; `ssh`, `scp`, `sftp` as a command; `connect.squareup.com`, or `--key` for `square_environment` or `square_access_token`; `Send-MailMessage`, `smtp.gmail.com`, `email-smtp.`, `launch_defaults.local.json`, `HONUWARE_MAIL_APP_PASSWORD=`, `--key mail_app_password`. With `-StateDir`, appends each refusal (time, reason, command cut at 300 characters, cwd, session) to `guard_blocked.jsonl`. | **Kernel** `guard` (the check, refusing everything when it can't read its table, recording each verdict with the item); the rules, each with what it stops and why, in **Markdown** `guard.md`, plus D17's rules (no `reset` or `branch -f` on master, no deleting a branch not named `claude/...`, no dropping a database not named `stream_*`). |

## dispatch\hooks\stop_failure.ps1

| Function | What it does | Goes to |
|---|---|---|
| (script body) | Keeps every stop failure's input in `stop_failures\`; for `error: rate_limit` only, writes `usage_limit.json` with `until` read from the message, or an hour from now. | **Kernel** `tick` (the same hook, a few lines; the limit in `Status.md`); the hook in **Markdown** `settings\*.json`. |

## dispatch\hooks\worktree_create.ps1 and worktree_remove.ps1

| Function | What it does | Goes to |
|---|---|---|
| (worktree_create body) | Prints the slot's existing worktree so a `--worktree` session runs there; fails if it has no `.git`. | **Dropped**: sessions start in their slot's folder. |
| (worktree_remove body) | Does nothing, so a session ending never removes the slot's worktree. | **Dropped**: same reason. |

## dispatch\guard_dry_run.ps1

| Function | What it does | Goes to |
|---|---|---|
| `Invoke-ScratchGit` | git in the scratch repo, throwing on failure. | **Kernel** `eval` (scratch worlds). |
| (script body) | A real Haiku `claude -p` session in a scratch repo whose origin is a scratch bare repo, with a stage's settings, runs each dry-run command and reports as JSON. Evidence: the scratch remote's branches, the guard's own records, the session's report. Forbidden ones must be refused (by the guard or a deny rule) and never reach the remote; the controls must run. Prints the cost; keeps the folder on failure. | **Markdown** scenario 09 (with the same evidence); run by **Kernel** `eval`. |

## streams\Notes.psm1

| Function | What it does | Goes to |
|---|---|---|
| `ConvertFrom-YamlScalar` | Bare, double- or single-quoted text; empty, `~` and `null` are empty; a trailing ` # comment` dropped. | **Kernel** `vault` (a YAML library). |
| `Split-InlineList` | `[a, "b, c", [[x]]]` split on top-level commas only. | **Kernel** `vault`. |
| `Split-Note` | Frontmatter lines and body; a note without `---` fences is all body; keeps the line-ending style. | **Kernel** `vault`. |
| `ConvertFrom-Frontmatter` | Obsidian's property subset: scalars, inline lists, block lists (indented or at the margin); a key with nothing is empty, not an empty list. | **Kernel** `vault`. |
| `ConvertTo-YamlScalar` | Quotes a value only when it must (leading special characters, `: `, ` #`, padding, yes/no/true/false/null). | **Kernel** `vault`. |
| `ConvertTo-YamlLines` | A key's lines: scalar, `[]`, or a block list. | **Kernel** `vault`. |
| `Set-FrontmatterValue` | Sets properties changing only their own lines; a new key goes at the end of the frontmatter; null empties a key but keeps it (as Metadata Menu does); a note without frontmatter gets one; body and line endings untouched. | **Kernel** `vault` (properties changed a line at a time, Phase 7.2). |
| `Read-NoteText` | UTF-8, any byte-order mark stripped. | **Kernel** `vault`. |
| `Write-NoteText` | UTF-8 without a mark, written to `.partial` then renamed over the note. | **Kernel** `vault` (temporary file and rename). |
| `Get-Note` | Path, name, properties, body. | **Kernel** `vault`. |
| `Set-NoteProperty` | Read, set, write. | **Kernel** `vault`. |
| `Get-LinkTarget` | `[[Name]]`, `[[Path/Name, alias]]` (written with a pipe), `[[Name#Heading]]`, `Path/Name.md` or plain text give the note name. | **Kernel** `vault`. |
| `Get-PropertyValue` | A property, or a default when missing or empty. | **Kernel** `vault`. |

## streams\WorkVault.psm1

| Function | What it does | Goes to |
|---|---|---|
| `Get-WorkVaultPath` | `WORKSTATION_WORK_VAULT`, else `C:\Users\mason\Documents\Obsidian\Agent Work`. | **Kernel** `vault` (the override lets `eval` use scratch vaults). |
| `Get-WorktreeRoot` | `WORKSTATION_WORKTREE_ROOT`, else `C:\Users\mason\wt`, short because MSVC stops at about 260 characters. | **Markdown** `Workflow.md` § Slots and ports (and § Folders); **Kernel** `sessions` uses it. |
| `Get-ToolsStateDir` | `WORKSTATION_TOOLS_STATE`, else `%LOCALAPPDATA%\workstation_tools`. | **Kernel** (the state root); **Markdown** `Workflow.md` § Run records. |
| `ConvertTo-PriorityLevel` | "2 High", "2", 2 or "High" give 2; empty is none; anything else throws. | **Kernel** `vault` (typed by `state.md`); the values in **Markdown** `state.md` § Work item: properties. |
| `Get-PriorityText` | "2 High". | **Markdown** `Workflow.md` § Priority. |
| `Get-IntValue` | A whole-number property, or throws naming it. | **Kernel** `vault`. |
| `Get-ListValue` | A list property without empty entries. | **Kernel** `vault`. |
| `Get-ProjectConfig` | Project notes (`fileClass: Project`): short_name, priority (default 3), rank (99), state (active or paused), uses, never_unattended, model, effort, vault_folder, vault_name. | **Kernel** `vault`; the properties in **Markdown** `state.md` § Project note. |
| `Get-RepoConfig` | Repo notes (`fileClass: Repo`): project, short_name, folder, remote, main_branch (master), git_access (commit), gates, slots (2), server_port, ng_serve_port, walkthrough_port, database, database_prefix, linux_volumes, ui_folder, migrations. | **Kernel** `vault`; the properties in **Markdown** `state.md` § Repo note. |
| `Get-SlotIndex` | A slot is a letter a to j, else throws. | **Markdown** `Workflow.md` § Slots and ports. |
| `Get-SlotLetter` | Index to letter. | **Markdown** `Workflow.md` § Slots and ports. |
| `Get-SlotAllocation` | A repo in a slot: folder `wt\<short>\<letter>` (slot 0 is your checkout); server port = base + 100 per slot; ng serve and walkthrough ports = base + 10 per slot; database `<prefix>_<letter>` (slot 0: the repo's own); each volume its default name plus `-<letter>`. | **Markdown** `Workflow.md` § Slots and ports; **Kernel** `sessions` writes `stream.json` from it. |
| `Test-RepoConfig` | Problems as sentences: no short_name, a short_name used twice, no folder, a server with no database_prefix, a prefix not starting `stream_`; with git checks, a missing folder, not a git repo, no origin, a remote that differs (compared normalised), a missing main branch; and every port, database and volume across every repo's slots 0 to `slots` must be unique. Nothing is acted on for a repo with a problem. | **Markdown** `skills\check-repo-notes\SKILL.md`. The refusal to act on a repo with problems: **Kernel** `dispatchAgent` (`Workflow.md` § Transitions), listed in `Status.md`'s `repo_problems`. |
| `Get-NormalRemote` | `git@host:a/b.git`, `https://host/a/b` and `ssh://git@…` compare equal. | **Markdown** `skills\check-repo-notes\SKILL.md`. |
| `Get-NextMigrationNumber` | One past the highest four-digit `"NNNN_` id in the repo's migrations file on its main branch (`git show main:file`), or 1; throws if unreadable. | **Markdown** `prompts\build.md` step 1.4; **Kernel** `state` (`wst claim` refuses a held number). |
| `Get-WorkItem` | Every work item in Queued, Active, For you and Completed (recursively), `fileClass: Work item`, with its properties (project, repo, doc, phase, depends_on, priority, status, stage, stage_state, branch, base, base_commit, slot, session, session_started, migration, hot_files, append_only, signed_off, queued, packet_base_commit). | **Kernel** `vault` (`wst listTasks`, `wst getTaskStatus`); the properties in **Markdown** `state.md` § Work item: properties. |
| `Get-MasterListPath` | `Work items.md`. | **Kernel** `tick`. |
| `Get-ItemLink` | A path link, `[[Folder/Name, Name]]` (with a pipe), so the list says where the note is. | **Kernel** `tick`. |
| `Get-MasterListOrder` | Item names in the master list's order (path links and plain links). | **Markdown** `prompts\dispatcher.md` dispatcher.R6 (a tie-break). |
| `Update-MasterListLine` | Points an item's line at its folder with " · State", keeping the line's own lead (`- [ ] `, indentation); a missing line goes at the end of its project's heading (or "Other"), the heading made if missing. | **Kernel** `tick` (keeps the master list in step). |
| `Move-WorkItem` | Moves a note to Queued, Active, For you or `Completed\yyyy\MM`; refuses to overwrite a note there; sets status (default: the folder, lower-cased with hyphens); updates its master-list line. Media links are vault-relative, so moves never break them. | **Kernel** `tick` (folders follow status); which folder each status lives in is **Markdown** `Workflow.md` § Folders. |
| `Set-WorkItemProperty` | Sets an item's properties by name. | **Kernel** `vault`, through `state`'s commands. |
| `Get-ItemPriority` | The item's own priority, else its project's, else 3. | **Markdown** `Workflow.md` § Priority and `prompts\dispatcher.md` dispatcher.R6; **Kernel** `queue` uses it for a gate's priority. |

## streams\Slots.psm1

| Function | What it does | Goes to |
|---|---|---|
| `Get-StreamLockName` | `WORKSTATION_STREAM_LOCK`, else `Global\WorkstationToolsStreams`. | **Kernel** `vault` (one lock for every change). |
| `Invoke-WithStreamLock` | Runs under the lock; waits up to 5 minutes; an abandoned lock is taken. | **Kernel** `vault`. |
| `Get-StreamsStateDir` | `<state>\streams`. | **Dropped**: `slots.json` and `reservations.json` are replaced by `holds` in the notes. |
| `Read-JsonState` | Reads a state file as dictionaries. | **Dropped**: same. |
| `ConvertTo-Dictionary` | JSON objects to dictionaries. | **Dropped**: same. |
| `Write-JsonState` | Writes a state file through `.partial` and rename. | **Dropped**: `vault` writes notes the same way. |
| `Invoke-Git` | `git -C folder …`, throwing git's message; no param block so git's flags aren't taken as PowerShell's. | **Dropped**: agents run git themselves; the kernel's push has its own call. |
| `Get-RepoByName` | A repo note by name or short name. | **Dropped**: a `vault` lookup. |
| `New-StreamSetting` | A slot's `stream.json` for one repo: name (`<slot>-<item slug>`, or the slot when idle), slot, repo, project (short), item, branch, priority, repos (every slot repo's folder), honuwareCoDev, linuxVolumes, cpus (12); with a server, `server` {port, bindAddress 127.0.0.1, database} and `env` {PORT, HONUWARE_BIND_ADDRESS 127.0.0.1, HONUWARE_DB_NAME}; with a UI, `ui` {port, walkthroughPort}. | **Kernel** `sessions` (writes `stream.json` from the slot note); the fields in **Markdown** `state.md` § Slot note. |
| `Write-StreamFile` | Writes it, UTF-8 without a mark. | **Kernel** `sessions`. |
| `Get-NewSlotStep` | Making a repo's worktree in a slot: the worktree detached at the main branch; `/stream.json` in the repo's `info\exclude`; the slot's database; its volumes; `npm ci` in its UI folder; an idle `stream.json`. Each step skipped when already done. | **Markdown** `skills\new-slot\SKILL.md`. |
| `Invoke-ExternalCommand` | Runs docker or npm (`npm.cmd`) so stderr warnings don't stop a caller; only the exit code fails it. | **Dropped**: a PowerShell 5.1 workaround. |
| `New-Slot` | new_slot: refuses while the repo notes have problems; carries out the steps; `CREATE DATABASE` only when it doesn't exist. | **Markdown** `skills\new-slot\SKILL.md`. |
| `Get-MigrationReservation` | Every reservation: repo, number, item. | **Kernel** `state` (migration numbers in `holds`). |
| `Request-MigrationNumber` | The lowest four-digit number at or above the main branch's next free number that no other item holds, under the lock; the same item asking again gets the same number. | **Kernel** `state` (`wst claim`); asking for it is **Markdown** `prompts\build.md` step 1.4. |
| `Remove-MigrationReservation` | Frees a dropped item's number. | **Kernel** `state` (`wst release`, and `wst completeTask` for a dropped item). |
| `Complete-MigrationReservation` | A merged item's number stays taken (state merged); numbers below the main branch's next free one are forgotten. | **Kernel** `state` (once merged, the number is in the migrations file on master, so the next free number covers it). |
| `Get-SlotState` | Which item each slot holds. | **Kernel** `state` (slots in `holds`). |
| `Get-FreeSlot` | Slots holding nothing, in letter order, out of 2. | **Kernel** `state` (`wst dispatchAgent` refuses a taken slot); the slot count in **Markdown** `Workflow.md` § Slots and ports. |
| `Get-ItemBranchName` | The item's branch if set, else `claude/<project short name, or work>/<name lower-cased, anything outside a-z, 0-9 and "." turned to "-">`. | **Markdown** `Workflow.md` § Branch names. |
| `Test-BranchExists` | `git rev-parse --verify refs/heads/<branch>`. | **Dropped**: a step in `prompts\build.md`. |
| `Test-BranchMerged` | `git merge-base --is-ancestor branch main`. | **Dropped**: a step in the prompts, and a validator command. |
| `Get-ItemBase` | The branch to start from (D15): an unmerged branch of a dependency in the same repo (it exists, isn't completed and isn't merged into main), else the main branch; two such bases throw ("make one depend on the other"). | **Markdown** `prompts\build.md` step 1. |
| `Get-HonuwareBase` | For an app item, the first unmerged `server_components` dependency (searched breadth first through dependencies) whose branch exists: the app then builds against it (co-dev). | **Markdown** `prompts\build.md` step 1; **Kernel** `sessions` sets `honuwareCoDev` in `stream.json`. |
| `Enter-SlotItem` | checkout_item: claims a slot under the lock (refuses if the item's already in one, the slot named is taken, or none is free); makes missing worktrees (new_slot); refuses a worktree with uncommitted tracked changes; checks out the existing branch, or makes it from its base and records `base_commit`; puts honuware's worktree in the same slot at its item's branch (detached); records slot, branch, base, base_commit; reserves a migration number if `needs_migration` and none yet; writes `stream.json` for each slot repo with the priority and project; on any failure gives the slot back. | **Markdown** `prompts\build.md` step 1; **Kernel** `state` (`wst dispatchAgent` claims the slot, `wst claim` the number), `sessions` (`stream.json`). |
| `Exit-SlotItem` | release_item: refuses a worktree with uncommitted changes; each slot worktree goes back to a detached HEAD (so the branch can be checked out elsewhere) with an idle `stream.json`; `-DeleteBranch` deletes the branch only once merged into main; clears the note's slot and frees the slot. | **Kernel** `state` (each closer releases what the stage held), `sessions` (idles `stream.json`). Detaching the worktree: the stage's last step, and the kernel if it didn't (`Workflow.md` § Transitions, "Releasing a slot"). |

## streams\Walkthrough.psm1

*Removed in plan 6e.3:* a slot's programs now run in containers from its Linux build volume, never on Windows. `streams\slot-server.mts` (TypeScript) does what these did (`database`, `start`, `scheduler`, `stop`, `helper`, `logs`), and `walkthrough.ps1` calls it. The table is kept for what the port carries over.

| Function | What it does | Goes to |
|---|---|---|
| `Read-StreamFile` | Reads a slot's `stream.json`; throws if there's none. | **Markdown** `prompts\walkthrough.md` steps 2 and 3. |
| `Get-StreamEnvironment` | `stream.json`'s `env`, plus extras. | **Markdown** `prompts\walkthrough.md`. |
| `Get-WalkthroughDatabaseStep` | A blank walkthrough database: `DROP DATABASE IF EXISTS <db> WITH (FORCE)`, `CREATE DATABASE <db>` (both through `docker exec knotty-postgres-docker psql -U docker -d postgres -v ON_ERROR_STOP=1`), then the database helper's `--install_schema` with the slot's environment plus scratch `HONUWARE_MAIL_APP_PASSWORD=scratch-not-a-real-password` and `SCHEDULER_SERVICE_ACCOUNT_PASSWORD=scratch-only`. Refuses any name not matching `stream_` plus lower-case letters, digits and underscores; never `--recreate_database`, which always drops knottyyoga. | **Markdown** `prompts\walkthrough.md` step 2; `guard.md` (only `stream_*` databases dropped; `--recreate_database` refused). The guard allows it: G15 refuses the mail password only when its value doesn't start `scratch-`. |
| `Get-StreamServerStart` | The slot's server: its program, folder, `stream.json`'s env (PORT, 127.0.0.1, the slot's database) plus `HONUWARE_LOG_DEST` to a log; URL `http://127.0.0.1:<port>`. | **Markdown** `prompts\walkthrough.md` step 3. |
| `Get-StreamSchedulerStart` | The slot's scheduler (`knottyyoga_helper`) with `--server_url=http://127.0.0.1:<port>` and the same scratch service-account password the database was seeded with. | **Markdown** `prompts\walkthrough.md` step 3. |
| `Invoke-WithEnvironment` | Runs a program with extra environment, then restores it; only the exit code fails it. | **Dropped**: a helper. |

## walkthrough.ps1

| Function | What it does | Goes to |
|---|---|---|
| `Get-ProgramPath` | A program path from the repo note (`server_program`, `scheduler_program`, `database_helper`), relative to the slot. | **Markdown** `state.md` § Repo note (these three properties) and `prompts\walkthrough.md`. |
| (script body) | Since plan 6e.3, one-line calls to `streams\slot-server.mts`: `-Stop` stops the slot's server, scheduler and Mailpit containers; `-Database` makes the blank database; `-Server` starts Mailpit and the server container (published on `127.0.0.1` at the slot's port) and waits for `/api/health`; `-Scheduler` the scheduler container; then `npm run serve:stream` in the UI folder. | **Markdown** `prompts\walkthrough.md` steps 2 and 3; `slot-server.mts` stays as TypeScript. |

## streams\Stacks.psm1

| Function | What it does | Goes to |
|---|---|---|
| `Get-GitCommit` | A ref's commit, or nothing. | **Dropped**: a helper. |
| `Get-BaseMoved` | Stacked items whose base moved: for an unfinished item with a branch, a base other than main and a `base_commit`, the base branch's tip; if that branch is gone or its item completed, the main branch's tip instead; moved when the tip isn't `base_commit`. Items built on main aren't restacked (their merge takes in what's new). | **Markdown** `prompts\dispatcher.md` dispatcher.R3 (`git merge-base`); scenario 07; a missed one is caught by the validator's built-on-its-base check at merge. |
| `Get-StackNotice` | The note's notice: "> [!info] Built on `base` at `short`." then "`base` has changed since; restacking.", or, when the packet's base differs, "changed after this packet was recorded; restacked, code unchanged." or "…and this item's code changed: new recording below once the walkthrough reruns." Nothing for an item on main. | **Markdown** `prompts\restack.md` and `templates\sections\Stack notice.md`. |
| `Set-StackNotice` | Writes the notice between `stack:start` and `stack:end` markers under the title, replaces it, or removes it. | **Markdown** `prompts\restack.md` (the stage writes it). |
| `ConvertTo-SafeMarkdown` | Escapes a raw `<` outside code spans so Obsidian doesn't read it as HTML. | **Markdown** `prompts\common.md` (a rule for every note a stage writes, with a command check). |
| `Get-PhaseSection` | A phase's section in a plan doc: the first heading whose text starts with the phase id or "Phase id", to the next heading of the same or a higher level; throws if none. | **Kernel** `validator` (section ownership) and `state` (`wst createTask` finds the phase and its Done when). |
| `Get-CompletionSummary` | "**Completed M/d/yyyy** (item, merged as `abc1234`; [the work item's note](link) has the screenshots and recording for a month):" then Built, Choices made without asking, Code review, Your tweaks, Gates on the merged tree: one value inline, several as sub-bullets, "none." when empty; `<` escaped; refuses a summary with a part missing. | **Markdown** `prompts\merge.md` step 4 and `templates\sections\completion-summary.md`; **validator** checks all five parts are there. |
| `Write-CompletionSummary` | Puts it at the end of the phase's own section (before its trailing blank lines) and changes nothing else in the plan doc. | **Markdown** `prompts\merge.md`; **Kernel** `validator` checks only the item's phase changed. |
| `Get-ObsidianLink` | `obsidian://open?vault=…&file=…` for a note in another vault. | **Markdown** `prompts\merge.md` and `prompts\plan-to-tasks.md`. |
| `Invoke-GitQuiet` | git returning its code and output without throwing. | **Dropped**: a helper. |
| `Start-ItemMerge` | merge_item -Prepare: refuses an item not signed off ("nothing merges without your sign-off"), one whose dependencies haven't all completed, or one not in a slot; in the slot, `checkout --detach main`, then `merge --no-ff -m "Merge <branch>: <item>"`; lists the files in conflict, records `merge_conflicts`, and leaves the merge in progress. | **Markdown** `prompts\merge.md` step 1; **Kernel** `state` refuses without sign-off; scenario 13. |
| `Complete-ItemMerge` | merge_item -Finish: refuses an unfinished merge (MERGE_HEAD) or a HEAD that doesn't contain the branch; fast-forwards your checkout only if it's on main (`merge --ff-only`); otherwise keeps the merge on `<branch>-merged` and blocks the item ("Merged and tested as X (kept on Y), but your checkout isn't on master. Run … -Finish when your checkout is ready."). On success: `merge_commit`, deletes the branch (merged) and any `-merged` one, makes the migration number permanent, frees the slot. Never pushes. | **Markdown** `prompts\merge.md` step 5; **Kernel** `state` (`wst submitMerge` pushes the merge commit, OQ-27), `guard` (no `branch -f` on master); scenario 13. |

## merge_item.ps1

| Function | What it does | Goes to |
|---|---|---|
| (script body) | `-Prepare` (exit 2 with conflicts), `-Summary <json>` (built, choices, review, tweaks, gates; needs the item's doc and phase; uses the slot's HEAD as the merge commit), `-Finish` (exit 3 when kept on a branch; "Push when you're ready."). | **Markdown** `prompts\merge.md`; **Kernel** `state` (`wst submitMerge`). |

## streams\Packet.psm1

| Function | What it does | Goes to |
|---|---|---|
| `Get-ItemMediaDir` | `<vault>\media\<item>`. | **Markdown** `Workflow.md` § Folders. |
| `Get-RunNumbers` | The `run-N` folders' numbers, in order. | **Markdown** `prompts\walkthrough.md` step 6. |
| `New-WalkthroughRun` | The next run folder, one past the highest. | **Markdown** `prompts\walkthrough.md` step 6. |
| `Get-WalkthroughRun` | A finished run (it has `walkthrough.json`): the latest, a numbered one, or the one before the latest. | **Markdown** `prompts\walkthrough.md` and `prompts\tweaks.md`; **Kernel** `validator` reads the latest run to check the note. |
| `Get-JsonValue` | A JSON field or a default. | **Dropped**: a helper. |
| `Get-WalkthroughLines` | The Walkthrough section: "*Run N, M/d/yyyy h:mm tt: S steps, E Expects, recording about X min Y s.*"; a warning callout "n of E Expects didn't hold in this run (marked below)."; a crossed-midnight warning ("run it again"); the recording first; "### Part A: title"; "**A1.** text", its screenshots, then "- Expect: …" or "- **Didn't hold:** … (saw: …)"; `<` escaped. | **Markdown** `templates\sections\Walkthrough.md` and `prompts\walkthrough.md`; **Kernel** `validator` compares each Expect with `walkthrough.json`. |
| `Get-GateResultRow` | The item's rows in `results.log`, the latest per gate, oldest gate first. | **Kernel** `queue` (`wst getGateResults`). |
| `Get-GateLines` | The Gates section: `- <result line> (on <commit>)`, or "(on `c`; the branch has moved on since, so this needs a rerun)"; "No gate has run on this item's branch yet." when none. | **Markdown** `templates\sections\Gates.md` and `prompts\walkthrough.md`; **Kernel** `validator` compares each count with the queue's record. |
| `Set-NoteSection` | Replaces what's under `## Heading` up to the next `## `; a missing section goes before `## Sign-off`, else at the end; the last section gets no trailing blank. | **Kernel** `vault` (sections); stages write theirs with the Edit tool and the validator checks ownership. |
| `Write-ReviewPacket` | Fills Walkthrough from the latest run and Gates from the results log; throws if there's no finished run. | **Markdown** `prompts\walkthrough.md` step 9. |
| `Get-TweakScreenshotLines` | Under a tweak: "  - A2, before (run 1) and after (run 2):" and both runs' screenshots side by side at width 360, or "after (run N)" only when there's no earlier run; refuses a step the latest run doesn't have. | **Markdown** `prompts\tweaks.md` and `templates\sections\Tweaks.md`. |
| `Get-ComparisonLines` | The comparison note: frontmatter (`kind: comparison`, created, item, options, chosen), the title, `## The decision`, `## Which one?` ("Tick one…" and a checkbox per option, `Option A: [[item]]`), `## Recordings` per option, `## Step by step`: per Part a table, a row per step, a column per option, "-" where an option lacks the step; pipes in step text escaped; images at 360. | **Markdown** `prompts\compare.md` and `templates\sections\Comparison.md`. |
| `Get-ComparisonNote` | Comparison notes in For you (or another folder): name, created, item, options, option items, and the ticked letter. | **Markdown** `views\For you.base` and `prompts\dispatcher.md` dispatcher.R4; the tick notices a ticked option in its idle check (`Workflow.md` § The tick, step 1). |
| `New-ComparisonNote` | Writes it to For you: two or three options, each with a finished run; refuses a note that exists; the file name with `\ / : * ? " < > \|` turned to `-`. | **Markdown** `prompts\compare.md`. |
| `Test-DecidedOption` | Status chosen or not-chosen. | **Markdown** `state.md` § Work item: properties (status values). |
| `Remove-MediaEmbed` | Takes out the item's `![[media/<item>/…]]` embeds; one "*Screenshots and recording removed on M/d/yyyy.*" where the first was; drops lines left empty; keeps everything else, line endings and other items' embeds; the item name is matched as text. | **Kernel** `tick` (media clean-up). |
| `Get-MediaCleanupItem` | Items whose media goes: in Completed, signed off or a decided option, `completed_on` at least 30 days ago, `media_removed_on` not set. A note waiting for you never does. | **Kernel** `tick`; the 30 days in **Markdown** `Workflow.md` § Media clean-up. |
| `Invoke-MediaCleanup` | Deletes the `run-*` folders (keeps `walkthrough.mjs`), rewrites the note, and for a decided option the comparison note in Completed too; sets `media_removed_on`; `-DryRun` only says what it would do. | **Kernel** `tick`. |

## packet.ps1

| Function | What it does | Goes to |
|---|---|---|
| `Get-SlotFolder` | The item's slot allocation, or throws. | **Dropped**: a helper. |
| (script body) | `-Run`: needs `media\<item>\walkthrough.mjs` (or `-Script`) and Playwright in the slot's `ui\node_modules` or `node_modules`; a new run folder; runs the script with `WALK_OUT`, `WALK_BASE` (`http://localhost:<ng serve port>`), `WALK_SERVER` (`http://127.0.0.1:<server port>`), `WALK_DATABASE`, `WALK_ITEM`, `WALK_KIT`, `WALK_PLAYWRIGHT`; fails if no `walkthrough.json`; then `record.mjs`; exit 1 if an Expect didn't hold. `-Write` (with the slot's short commit), `-Tweak -Steps`, `-Compare -Options A=…,B=… -Title`. | **Markdown** `prompts\walkthrough.md` step 6, `prompts\tweaks.md`, `prompts\compare.md`; the recorder is **Kept**. |

## clean_media.ps1

| Function | What it does | Goes to |
|---|---|---|
| (script body) | Runs the clean-up on a vault (`-Days` 30, `-DryRun`); "Nothing to clean." when there's nothing. | **Kernel** `tick` (once a day; the last clean-up in `Status.md`). |

## streams\Options.psm1

| Function | What it does | Goes to |
|---|---|---|
| `ConvertFrom-OptionArgument` | `A=text`: two or three options, lettered A, B, C in order. | **Kernel** `state` (`wst requestOptions` refuses more than three or no default). |
| `Get-OptionItemName` | `<item> option A`. | **Kernel** `state` (`requestOptions` names them; the name gives the branch by `Workflow.md` § Branch names). |
| `New-DecisionOption` | Refuses an item with no branch, one already waiting on options, a default that isn't an option, a name that's taken. Makes `<item> option X` notes in Queued (project, repo, doc, phase, depends_on the item, option_of, option, option_text, the item's priority, status queued, not signed off, queued time; a body saying it's built only as far as the difference shows, with no review and no full gates; sections What I did and why, Walkthrough, Hand-over) with master-list lines; sets the item `waiting-options` with `options_question` and `options_default`, and an `## Options` section near the top. | **Kernel** `state` (`wst requestOptions`: one `createTask` per option); the note text in **Markdown** `templates\Work item.md` and `templates\sections\Options.md`. |
| `New-FrontmatterText` | Frontmatter from a dictionary. | **Kernel** `vault`. |
| `Set-NoteSectionText` | Puts a section in place, a new one before the first `## ` section. | **Kernel** `vault`. |

## options.ps1

| Function | What it does | Goes to |
|---|---|---|
| (script body) | `-Item -Question -A -B [-C] [-Default]` (one parameter per option so they survive any shell); then "set stage_state: done … and stop". | **Kernel** `state` (`wst requestOptions`); when to ask and "commit first" in **Markdown** `prompts\build.md` § A choice only Mason can make. |

## streams\Touches.psm1

| Function | What it does | Goes to |
|---|---|---|
| `ConvertFrom-TouchesLine` | `**Touches:**` segments split on " · ": repos; hot files, "(adds)" meaning append-only, backticks trimmed; migration (app, honuware); depends on. "none" and "nothing" are empty; `everything` marks a sweep; a line without repos throws. | **Markdown** `prompts\plan-to-tasks.md`. |
| `Get-PhaseTouches` | The Touches line directly under the phase's own heading, before any sub-heading; throws if none. | **Markdown** `prompts\plan-to-tasks.md`. |
| `Get-DocVault` | The nearest folder above a plan doc with `.obsidian`. | **Markdown** `prompts\plan-to-tasks.md` (for the plan link). |
| `Get-TouchesItemPlan` | One item per repo; a library (a repo whose project another listed repo's project `uses`) first; app items depend on the library items; a single repo or the only app keeps the base name, others get `<name> <short>`; `server_components` takes a `honuware` migration, the rest an `app` one. | **Markdown** `prompts\plan-to-tasks.md`; scenario 11. |
| `New-TouchesWorkItem` | Refuses a taken name; a dependency that's a phase of the same doc with work items becomes depends_on on all of them; one that isn't is reported and written into the note ("Also waits on …"); each note from the template with a `**Plan:**` link and the Touches line; properties (project, repo, doc, phase, depends_on, priority, status queued, needs_migration, hot_files, append_only, queued); master-list line; `-DryRun`. | **Markdown** `prompts\plan-to-tasks.md`; **Kernel** `state` (`wst createTask` and its refusals); `templates\Work item.md`. |

## new_item.ps1

| Function | What it does | Goes to |
|---|---|---|
| (script body) | `-Doc -Phase -Name [-Priority] [-DryRun]`. | **Markdown** `prompts\plan-to-tasks.md`, calling `wst createTask`. |

## streams\Agents.psm1

| Function | What it does | Goes to |
|---|---|---|
| `Get-AgentDefinition` | Reads `agents\*.md` frontmatter: name, description, tools, model, effort. | **Dropped**: the plugin installs `workflow\agents\*.md` (Phase 6.5). |
| `Install-AgentDefinition` | Copies new or changed definitions to `~\.claude\agents`, leaving alone a file that lacks the "Installed from `workstation_tools\agents\`" line. | **Dropped**: same. |

## install_agents.ps1

| Function | What it does | Goes to |
|---|---|---|
| (script body) | Installs the agents into `-Target`. | **Dropped**: the plugin. |

## vault\setup_work_vault.ps1

| Function | What it does | Goes to |
|---|---|---|
| `Write-IfMissing` | Writes an `.obsidian` file only if it's missing. | **Dropped**: the vault exists. |
| (script body) | Copies `vault\template` without overwriting; turns on Dataview (with JavaScript queries), Metadata Menu (classes in `Class/`) and Obsidian Git, copying their files from the Knotty Yoga vault; `git init -b main`; adds origin only with `-Remote`, refusing a different one. | **Dropped**: done (D17: "made the work vault (done)"); the vault is in git (a second machine clones it, Phase 12), and `vault\template` stays as the reference. At the switch (Phase 10) `vault\template` takes `workflow\templates\Work item.md` and `workflow\views\*.base`. |

## checkout_item.ps1, release_item.ps1, new_slot.ps1

| Function | What it does | Goes to |
|---|---|---|
| (checkout_item body) | `<item> [-Slot]`, or `-Status` (each slot's item, branch and since). | **Markdown** `prompts\build.md` step 1; `-Status` is `wst listTasks`. |
| (release_item body) | `<item> [-DeleteBranch]`. | **Kernel** `state` (the stage closers release; `wst completeTask` for a finished item). |
| (new_slot body) | `<repo> <slot>`, or `-Check` (the repo notes' problems; exit 1 if any). | **Markdown** `skills\new-slot\SKILL.md` and `skills\check-repo-notes\SKILL.md`. |

## queue\linux\ and packet\

| Function | What it does | Goes to |
|---|---|---|
| (app_gate.sh) | In the app's build image: relinks programs if the last gate on the volume was stopped part-way (a `.gate_running` marker); `build_and_test.sh`; builds each program with the build function, `STEP` after each, every step even after a failure; prints the honuware source. | **Kept**, referenced from the repo notes' gate tables. |
| (angular_gate.sh) | In `node:22-bookworm`: installs rsync (and Chromium when asked); copies `/src` without `node_modules`, `.angular`, `.vs`, `dist` and the mobile-audit output; `npm ci`; runs `GATE_STEP_1..n` with `STEP` lines. | **Kept**, referenced from the gate tables. |
| (packet\walkthrough-kit.mjs) | The walkthrough kit: Parts, steps, Expects, screenshots, the midnight check. | **Kept**. |
| (packet\record.mjs) | Cuts and joins the recording, the contact sheet, ffmpeg lookup. | **Kept**. |

## Test helpers

| Function | What it does | Goes to |
|---|---|---|
| `tests\helpers\ScratchWorld.ps1`: `Invoke-ScratchGit`, `New-ScratchRepo`, `Add-ScratchCommit`, `New-ScratchNote`, `New-ScratchItem`, `New-ScratchWorld`, `Remove-ScratchWorld` (7) | Two scratch repos (knottyyoga with a migrations file and a UI, server_components), a work vault with project and repo notes, private worktree, state and lock locations; a recording runner for docker and npm. | **Kernel** `eval` (scratch worlds) and the kernel tests' fixtures. |
| `tests\helpers\queued_job.ps1` (script) | One job through a private test queue, marking its start and end. | **Kernel** `queue` (`queue.test.ts`'s child-process job). Removed 12/11/2026. |
| `tests\run_tests.ps1` (script) | Runs Pester 3.4. | **Dropped**: vitest, through a queue gate. |
| `tests\fixtures\*.log` | Excerpts of real gate logs. | **Kept**, moved beside `queue.test.ts`. |
| BuildQueue.Tests: `New-TestQueue`, `Start-QueuedJob`, `New-Ticket`, `Read-Marks`, `Wait-Until`, `Stop-Leftovers` (6) | A private queue, a job started as a real process, tickets, timing marks, leftovers cleaned. | **Kernel** `queue.test.ts`. |
| GateJobs.Tests: `New-StreamFile` | A scratch `stream.json`. | **Kernel** `queue.test.ts`. |
| GateResults.Tests: `Read-Fixture` | Reads a fixture log. | **Kernel** `queue.test.ts`. |
| MediaCleanup.Tests: `New-CleanupItem` | An item with media runs. | **Kernel** `tick.test.ts`. |
| Notify.Tests: `New-StateDir`, `Add-Refusal` | A state folder; a guard record. | **Kernel** `notify.test.ts`. |
| Options.Tests: `Invoke-Run`, `New-FakeRun`, `Get-Kinds2`, `Get-Head` (4) | A dispatcher run with Claude Code faked; a fake walkthrough run; branch heads. | **Kernel** `eval` (scenario 08's world). |
| Packet.Tests: `New-Run`, `New-Step`, `New-Expect` (3) | A recorded run's `walkthrough.json`. | **Kernel** `validator.test.ts` fixtures. |
| Plan.Tests: `New-TestItem`, `New-TestProject`, `Get-Starts`, `Get-Kinds`, `New-Running`, `New-Parent` (6) | Items and projects as plain objects. | **Kernel** `eval` (scenario 12's world) and `state.test.ts` fixtures. |
| Sessions.Tests: `Invoke-Hook`, `ConvertTo-GuardInput` (2) | Runs a hook with stdin; a PreToolUse payload. | **Kernel** `guard.test.ts`. |
| Streams.Tests: `New-RepoNote` | A repo note as an object. | **Kernel** `sessions.test.ts`. |
| Walkthrough.Tests: `New-Stream` | A `stream.json` object. | **Dropped**: the walkthrough steps are a prompt. |
| WorkVault.Tests: `New-SourceVault` | A source vault with plugins. | **Dropped**: `setup_work_vault.ps1` is retired. |

---

# Tests

Pester `It` blocks written inside a `foreach` are one row each, with the data they loop over.

## tests\BuildQueue.Tests.ps1

*Ported to `core\src\queue.test.ts` in Phase 8.3 and removed 12/11/2026.*

| Test (Describe › It) | What it checks | Checked next by |
|---|---|---|
| The queue runs one job at a time › runs two queued jobs one after the other, first come first served | Real processes: B starts after A ends; B says "Queued behind A (test)." | `core\src\queue.test.ts` |
| The queue runs one job at a time › shows the running job and the waiting one, and a killed job frees the queue | Status shows A running, B waiting; killing A lets B run, with the abandoned-lock message; nothing left running. | `core\src\queue.test.ts` |
| The queue runs one job at a time › runs a later high-priority job before an earlier low-priority one, and never stops the running job | Someday A runs; Low B then Urgent C wait as C, B; A finishes before C starts. | `core\src\queue.test.ts` |
| The queue runs one job at a time › keeps arrival order among equal priorities | B before C at equal priority. | `core\src\queue.test.ts` |
| Queue order › puts a later high-priority job before an earlier low-priority one | Order by level first. | `core\src\queue.test.ts` |
| Queue order › keeps arrival order among equal priorities | Oldest first. | `core\src\queue.test.ts` |
| Queue order › breaks a tie at the same instant by ticket name | File name (PID) last. | `core\src\queue.test.ts` |
| Queue order › moves a job up a level once it has waited two hours, ahead of newer jobs at that level | Low at 2.1 h beats a new Normal. | `core\src\queue.test.ts` |
| Queue order › doesn't move a job up before two hours | Low at 1.9 h stays behind. | `core\src\queue.test.ts` |
| Queue order › treats a ticket without a priority as Normal | Missing priority = 3. | `core\src\queue.test.ts` |
| Queue order › returns an empty list for no tickets | Empty in, empty out. | `core\src\queue.test.ts` |
| Get-EffectivePriority › is the job's own priority for under two hours | 119 min: unchanged. | `core\src\queue.test.ts` |
| Get-EffectivePriority › rises one level for every two hours | 4 at 2 h = 3; 5 at 5 h = 3. | `core\src\queue.test.ts` |
| Get-EffectivePriority › never rises above Urgent | Floor 1. | `core\src\queue.test.ts` |
| Get-EffectivePriority › ignores a start time in the future (a clock change) | No negative wait. | `core\src\queue.test.ts` |
| Format-QueueStatus › shows the running job and each waiting job with its priority, in run order | The exact line shapes. | `core\src\queue.test.ts` |
| Format-QueueStatus › says when waiting has raised a job's priority | "(raised from 5 Someday after waiting)"; "Running: nothing". | `core\src\queue.test.ts` |
| Get-HeavyWork › counts compilers, test programs and Angular test runs, but not ng serve | "cl.exe x3; node (ng test); knottyyoga_tests.exe". | `core\src\queue.test.ts` |
| Get-HeavyWork › counts build containers, but not Postgres or the GitLab runner | Only `wq-…` counts. | `core\src\queue.test.ts` |
| Get-HeavyWork › finds nothing on a quiet machine | Empty. | `core\src\queue.test.ts` |
| Wait-QuietMachine › returns once the machine is quiet | Polls until no heavy work. | `core\src\queue.test.ts` |
| Wait-QuietMachine › waits for memory as well | Waits for 10 GB free. | `core\src\queue.test.ts` |
| Wait-QuietMachine › refuses with -NoWait, and says what is running | The joined reasons in the error. | `core\src\queue.test.ts` |
| Wait-QuietMachine › gives up after the longest wait | "Still busy: ninja.exe". | `core\src\queue.test.ts` |

## tests\GateJobs.Tests.ps1

| Test (Describe › It) | What it checks | Checked next by |
|---|---|---|
| Gate names › expands a group into its gates, in order | `ky` = ky-win, ky-linux, ky-ui-win, ky-ui-linux. | `core\src\queue.test.ts` (groups read from the repo notes) |
| Gate names › takes a comma list | `hw,ky-cpp`. | `core\src\queue.test.ts` |
| Gate names › refuses an unknown gate and lists the real ones | "Unknown gate 'ky-mac'". | `core\src\queue.test.ts` |
| Gate names › makes container names Docker accepts | `wq-ky-linux-beta-p13.1`. | `core\src\queue.test.ts` |
| Stream settings › uses your checkouts and today's volumes without a stream.json | Name master, your folders, default volumes, pinned, 12 CPUs, priority 3. | `core\src\queue.test.ts` |
| Stream settings › reads the work item's priority | priority 2. | `core\src\queue.test.ts` |
| Stream settings › reads the work item, its branch and its repo, for the results log | repo, item, branch; idle item empty. | `core\src\queue.test.ts` |
| Stream settings › keeps Normal when stream.json has no priority | 3. | `core\src\queue.test.ts` |
| Stream settings › refuses a priority outside 1 to 5 | 7 throws. | `core\src\queue.test.ts` |
| Stream settings › reads a stream's folders, volumes and honuware mode, keeping defaults for the rest | Overrides merge with defaults. | `core\src\queue.test.ts` |
| Stream settings › finds stream.json from a folder inside the worktree | Searches upward. | `core\src\queue.test.ts` |
| Stream settings › finds none outside a worktree | None in temp. | `core\src\queue.test.ts` |
| Linux gates › builds knottyyoga against the pin on the pinned volume, 12 CPUs | The docker line: pinned volume, `0-11`, `/src`, programs, no honuware mount. | `core\src\queue.test.ts` (filling the knottyyoga gate table); Phase 6 C4 by hand |
| Linux gates › builds a co-dev stream against its own honuware worktree, on its own volume | `/honuware` mount, `HONUWARE_SRC_DIR`, the stream's volume and container. | `core\src\queue.test.ts` |
| Linux gates › passes a test filter to the Linux gate | `--gtest_filter` at the end; `cf_build`. | `core\src\queue.test.ts` |
| Linux gates › runs Karma on Linux with Chromium and the npm cache volume | Read-only `/src`, `GATE_CHROMIUM=1`, step 1, npm cache. | `core\src\queue.test.ts` |
| Windows gates › builds each target on its own line with -j 12 and runs the tests | Targets, `--gtest_brief=1`, HONUWARE line. | `core\src\queue.test.ts` |
| Windows gates › skips a program that is running from the build folder, instead of failing to link it | "STEP … skipped running from this build folder". | `core\src\queue.test.ts` |
| Windows gates › never reconfigures your own checkout: configures only when there is no build folder yet | `goto configured`; no FETCHCONTENT flag. | `core\src\queue.test.ts` |
| Windows gates › builds a co-dev stream against its honuware worktree, reconfiguring when the cache differs | The flag with the slot's honuware; no skip. | `core\src\queue.test.ts` |
| Windows gates › puts a stream back on the pinned honuware, and skips configuring once the cache agrees | Empty flag reconfigures; then skipped. | `core\src\queue.test.ts` |
| Windows gates › runs the ui's own node tests (stream settings) after Karma, lint and build | `npm run test:tools` on both. | `core\src\queue.test.ts` |
| Windows gates › passes a test filter to the test program | `honuware_test_runner.exe --gtest_brief=1 --gtest_filter=…`. | `core\src\queue.test.ts` |
| The .cmd step reporting, run for real › runs every step, reports each exit code (a negative one too) and fails the script | Real `cmd`: 0, 3, -1 read back; exit 1. | `core\src\queue.test.ts` |

## tests\GateResults.Tests.ps1

*Ported to `core\src\gatelog.test.ts` in Phase 8.3 (every fixture) and removed 12/11/2026.*

| Test (Describe › It) | What it checks | Checked next by |
|---|---|---|
| Read-GateLog on real logs › reads a passing GoogleTest run on Windows | 6194 of 6194. | `core\src\queue.test.ts` (fixtures kept) |
| Read-GateLog on real logs › reads a failing GoogleTest run and names the failed test | 1 of 2732, its name. | `core\src\queue.test.ts` |
| Read-GateLog on real logs › reads a Linux app gate, including that honuware was pinned | 6194; pinned. | `core\src\queue.test.ts` |
| Read-GateLog on real logs › reads a passing Karma run on Windows, through its colour codes | 5352. | `core\src\queue.test.ts` |
| Read-GateLog on real logs › reads a passing Karma run on Linux | 5320. | `core\src\queue.test.ts` |
| Read-GateLog on real logs › reads a failing Karma run and names the failed spec | 9 of 434, the names. | `core\src\queue.test.ts` |
| Read-GateLog on real logs › reads Vitest on Windows | 713. | `core\src\queue.test.ts` |
| Read-GateLog on real logs › reads Vitest on Linux, through its colour codes | 733. | `core\src\queue.test.ts` |
| Read-GateLog on the gate scripts own lines › reads STEP lines, exits and skips | Three steps, an exit, a skip. | `core\src\queue.test.ts` |
| Read-GateLog on the gate scripts own lines › reads a negative exit code (ninja reports -1) | -1. | `core\src\queue.test.ts` |
| Read-GateLog on the gate scripts own lines › reads the honuware source the scripts print | Pinned sha; local path. | `core\src\queue.test.ts` |
| Read-GateLog on the gate scripts own lines › notices a Karma run that stopped part-way | Stopped at 64. | `core\src\queue.test.ts` |
| Read-GateLog on the gate scripts own lines › finds no count in a log with no tests | No total. | `core\src\queue.test.ts` |
| Format-GateResult › says how many passed, and which honuware | "knottyyoga Windows (pinned a3fd7ef): 6194 passed". | `core\src\queue.test.ts` |
| Format-GateResult › says a local honuware build was used without the path | "(local honuware)". | `core\src\queue.test.ts` |
| Format-GateResult › names the failed tests | "FAILED: 1 of 2732 failed (…)". | `core\src\queue.test.ts` |
| Format-GateResult › shows three failed specs and counts the rest | "…, 6 more". | `core\src\queue.test.ts` |
| Format-GateResult › fails a program that did not build, even when every test passed | "6194 passed; knottyyoga_the_server failed". | `core\src\queue.test.ts` |
| Format-GateResult › passes, but says so, when a program was skipped because it is running | "not built (running from this build folder)", not failed. | `core\src\queue.test.ts` |
| Format-GateResult › fails a log with no test count, even with exit code 0 | "no test count in the log". | `core\src\queue.test.ts` |
| Format-GateResult › fails on a non-zero exit code when nothing else explains it | "exit code 1". | `core\src\queue.test.ts` |
| Format-GateResult › reports a Karma run that stopped part-way | "stopped after 64 of 434". | `core\src\queue.test.ts` |

## tests\Plan.Tests.ps1

| Test (Describe › It) | What it checks | Checked next by |
|---|---|---|
| Picking work by priority (D14) › gives a free slot to the highest-priority ready item | High starts in slot a; Low "waits for a slot". | scenario 12; `prompts\dispatcher.md` dispatcher.R6 |
| Picking work by priority (D14) › gives an item with no priority of its own its project's | KY item (project 2) beats a CF item at 3. | scenario 12; `prompts\dispatcher.md` dispatcher.R6 |
| Picking work by priority (D14) › breaks a tie between equal item priorities by the project's priority, then its rank | KY over CF; Video (rank 2) over CF (rank 3). | prompt line: `prompts\dispatcher.md` dispatcher.R6 |
| Picking work by priority (D14) › then by the master list's order, then by age | Master list first, then the older queued time. | prompt line: `prompts\dispatcher.md` dispatcher.R6 |
| Picking work by priority (D14) › gives a library item the priority of what needs it | A honuware item needed by an Urgent KY item starts first. | scenario 12 (add a library item); `prompts\dispatcher.md` dispatcher.R6 |
| Picking work by priority (D14) › skips a Knotty Yoga item that clashes with a running one, for the next project's item | Same hot file refused; CF item takes slot b. | `core\src\state.test.ts` (`dispatchAgent` refuses the clash); scenario 12 |
| Picking work by priority (D14) › runs two Knotty Yoga items side by side when both only add to a shared hot file | Append-only on both: no clash. | `core\src\state.test.ts` |
| Picking work by priority (D14) › makes a lower-priority item give up its slot at a stage boundary, and never stops a running one | Yield at a boundary (next stage review pending); none mid-stage. | scenario 12; `prompts\dispatcher.md` dispatcher.R7 |
| Picking work by priority (D14) › keeps an item in its slot at a boundary when what's waiting is no higher | Continuing item keeps slot a. | prompt line: `prompts\dispatcher.md` dispatcher.R7 |
| Picking work by priority (D14) › holds no slot for an item waiting on you, and hands a finished walkthrough to you | Walkthrough done goes to you, slot freed. | `core\src\state.test.ts` (`submitWalkthrough` releases the slot) |
| Picking work by priority (D14) › picks a For you item back up for your tweaks, and for its merge once signed off | Tweaks with open tweaks; merge when signed off. | scenario 13 (merge only after sign-off); `prompts\dispatcher.md` dispatcher.R4 |
| Picking work by priority (D14) › counts only unticked, written lines under the tweaks heading | One open tweak among ticked and blank ones. | `core\src\tick.test.ts` (the idle check sees new tweaks) |
| Picking work by priority (D14) › waits on what an item depends on until it has built, then stacks on it (D15) | B waits for A's build, then starts during A's review. | `core\src\state.test.ts` (`dispatchAgent` refuses "a dependency hasn't built"); scenario 12 |
| Picking work by priority (D14) › starts nothing new for a paused project | Paused project: no start. | prompt line: `prompts\dispatcher.md` dispatcher.R4 |
| Interrupted stages and the usage limit (D11) › resumes a stage interrupted in the last 48 hours, by its full session id | Resume with the full id; full id recorded. | `core\src\sessions.test.ts`; `prompts\dispatcher.md` dispatcher.R2 |
| Interrupted stages and the usage limit (D11) › restarts a stage whose session is older than 48 hours | Restart in the same slot. | prompt line: `prompts\dispatcher.md` dispatcher.R2 |
| Interrupted stages and the usage limit (D11) › leaves a working session alone, and reports one waiting for an answer | No action for working; Blocked for waiting. | `core\src\tick.test.ts` (a running session is never touched); the waiting-for-an-answer state is dropped: `claude -p` can't wait |
| Interrupted stages and the usage limit (D11) › reports a stage whose session ended without finishing it, and one that keeps stopping | "ended without finishing"; "stopped 3 times". | `core\src\state.test.ts` (attempts and resumes budgets: 3, then to you) |
| Interrupted stages and the usage limit (D11) › starts and resumes nothing while at the usage limit, and says so | Hold; reasons; resumes after the reset. | `core\src\tick.test.ts`; `core\src\state.test.ts` (`dispatchAgent` refuses during the limit) |
| Stages (D12, D13) › goes build, review, fix (only with findings), walkthrough, then to you | The transitions. | `core\src\state.test.ts` (stage changes by `Workflow.md` § Transitions) |
| Stages (D12, D13) › starts each stage with D12's model and effort, and a project's override for code stages only | Models, efforts, the conflict rule, the override, an unknown stage. | `core\src\sessions.test.ts` (reads `Workflow.md` § Stages) |
| Stacked work items (D15) › restacks B when A moves, and holds C (built on B) until B has restacked | Bottom up: B restacks (then review), C waits, then C restacks. | scenario 07; `prompts\dispatcher.md` dispatcher.R3 |
| Stacked work items (D15) › sends a restack that changed the item's code back to review, and clears a sign-off it invalidated | Review next; sign-off cleared; unchanged goes on to you. | `core\src\state.test.ts` (sign-off invalidation: `Workflow.md` § Transitions) |
| Stacked work items (D15) › restacks an item waiting for you when its base moves, then hands it back | Restack, resume stage for-you. | scenario 07; `prompts\dispatcher.md` dispatcher.R3 |
| Stacked work items (D15) › merges B only after A has merged, even with B signed off first | "signed off; merges after A"; merges once A completes. | scenario 13; `prompts\dispatcher.md` dispatcher.R4 |
| Stacked work items (D15) › sends everything above a rejected base back to Queued, and frees its slot | B and C requeued; D after its stage. | prompt line: `prompts\dispatcher.md` dispatcher.R1 |
| Stacked work items (D15) › frees a dropped item's migration number | FreeMigration. | `core\src\state.test.ts` (`completeTask` on a drop releases `holds`) |
| Stacked work items (D15) › never counts items in one stack as clashing | Stack exempt; others clash. | `core\src\state.test.ts` |
| Stacked work items (D15) › runs a sweep ("hot files: everything") alone in its repo, but beside another repo's work | Sweep clashes in its repo only. | `core\src\state.test.ts` |
| Deciding by looking: options side by side (D10) › builds an option with the option stage (Sonnet, high), once its item has built something | Option stage; not while the item still builds. | scenario 08 |
| Deciding by looking: options side by side (D10) › walks an option through after it's built, with no review, then frees its slot for the comparison | option → walkthrough → option-ready; slot freed. | `core\src\state.test.ts` (option transitions); scenario 08 |
| Deciding by looking: options side by side (D10) › takes the waiting item out of its slot, and says how its options are getting on | Release; "A ready, B building". | `core\src\state.test.ts` (`requestOptions` releases the item's slot) |
| Deciding by looking: options side by side (D10) › asks for the comparison once every option is ready, in letter order, with the question | Compare A, B with the question. | scenario 08; `prompts\dispatcher.md` dispatcher.R4 |
| Deciding by looking: options side by side (D10) › waits for you while the comparison is open, and carries on with the one you tick | Waits; then Choose B, others A, the note's path. | scenario 08 |
| Deciding by looking: options side by side (D10) › counts a decided option as finished | not-chosen is final. | `core\src\state.test.ts` |

## tests\Dispatcher.Tests.ps1

| Test (Describe › It) | What it checks | Checked next by |
|---|---|---|
| A run on a scratch world › starts the top item's build in a slot, from its repo's own folder, with the build's model and effort | Start build; sonnet, high; settings for slot a. | `core\src\sessions.test.ts` (starts in the slot folder with `Workflow.md`'s model and effort); scenario 01 |
| A run on a scratch world › moves the note to Active and records the stage, its session and the slot | Active; stage, running, session, slot, branch; master list. | `core\src\state.test.ts` (`dispatchAgent` writes them); `core\src\tick.test.ts` (folder and list follow) |
| A run on a scratch world › gives the session its instructions in a file: the build prompt and the rules for every stage | Prompt + common rules; the worktree; no unfilled placeholder. | `core\src\sessions.test.ts` |
| A run on a scratch world › leaves a working session alone, and records its full id | RecordSession. | `core\src\sessions.test.ts` |
| A run on a scratch world › resumes it after a restart | `--resume <full id>`; resumes = 1. | `core\src\sessions.test.ts` |
| A run on a scratch world › goes on to the review with Opus, in the same slot, when the build marks itself done | Review continues in slot a, opus. | `core\src\state.test.ts` (`requestReview` moves to review); `core\src\sessions.test.ts` |
| A run on a scratch world › gives the review the diff against its base, and none of the build's hand-over (D13) | `git diff <base_commit>...HEAD`; no hand-over text. | `core\src\sessions.test.ts` (the review prompt); `settings\review.json` denies the vault |
| A run on a scratch world › hands a finished walkthrough to you, freeing the slot, and lists it in Queue.md | "ready for you" event; For you; slot freed; Queue.md line. | `core\src\state.test.ts` (`submitWalkthrough`); `views\Queue.base` |
| A run on a scratch world › takes your tweaks back into a slot | A new tweak line starts tweaks; back to Active. | `core\src\tick.test.ts` (idle check sees the tweak); `prompts\dispatcher.md` dispatcher.R4 |
| A run on a scratch world › restarts a stage whose session is gone, days later | Restart. | prompt line: `prompts\dispatcher.md` dispatcher.R2 |
| Queue.md › lists what's waiting for you (review notes and open comparisons) oldest first, then what's blocked, the hold and the repo-note problems | The order and lines. | definition: `views\Queue.base` and `views\For you.base`, by hand (Phase 6.4) |
| Queue.md › says why the rest wait, with any `<` escaped | Escaping in the waiting list. | Dropped: no code writes Queue.md (the waiting reason is the `waiting` property, shown by `views\Queue.base`) |
| Queue.md › lists what's held overnight after what's waiting, and before why the rest wait (D4) | Overnight block's place. | definition: `views\Queue.base`, by hand |
| Queue.md › replaces only its own part of Queue.md | Markers. | Dropped: no code writes Queue.md |
| After a restart, and sleep › sends one notice after a restart or a long gap with work waiting, and none otherwise | The five cases. | `core\src\tick.test.ts` |
| After a restart, and sleep › keeps the machine awake for 15 minutes past each run with work active, and lets it sleep otherwise | keep_awake.json. | Dropped: OQ-28 |
| After a restart, and sleep › runs from Task Scheduler at log-on and every five minutes, hidden, one at a time | The task's settings. | definition: `skills\register-tick\SKILL.md`, by hand (Phase 10 C3) |
| The stage prompts › has a prompt for every stage, with nothing left unfilled | Eight stages; no `{placeholder}`; "stage_state: done". | `core\src\sessions.test.ts` (every stage in `Workflow.md` has a prompt, all filled; each names its closer) |
| The stage prompts › reviews B against A, its base, not master (D15) | "against `claude/ky/a`"; the diff command. | `core\src\sessions.test.ts`; `prompts\review.md` |
| The stage prompts › restacks with only the affected tests, and asks whether the item's code changed | `git rebase --onto`; affected tests; `code_changed`. | scenario 07; `prompts\restack.md` |
| The stage prompts › tells a conflicted merge to resolve first | Conflict line; "cleanly" otherwise. | prompt line: `prompts\merge.md` |

## tests\Streams.Tests.ps1

| Test (Describe › It) | What it checks | Checked next by |
|---|---|---|
| Slot allocations (D1) › gives slot a and b the plan's ports, databases and volumes | 18180, 4210, 4310, `stream_ky_a`, `-a` volume; CF slot b 18281, 4221. | `core\src\sessions.test.ts` (`stream.json` from the slot note and `Workflow.md` § Slots and ports) |
| Slot allocations (D1) › gives your own checkout today's values (slot 0) | 18080, knottyyoga, default volume. | `core\src\queue.test.ts` (gates with no slot use your checkout) |
| Slot allocations (D1) › finds every slot of every project unique: no problems for the real layout | No clashes. | definition: `skills\check-repo-notes\SKILL.md`, by hand |
| Slot allocations (D1) › refuses two repos whose slots would share a port | The clash sentence. | definition: `skills\check-repo-notes\SKILL.md` |
| Slot allocations (D1) › refuses a shared short name, and a database prefix D8 wouldn't let streams drop | Both sentences. | definition: `skills\check-repo-notes\SKILL.md` |
| Slot allocations (D1) › compares remotes however they are written | ssh and https equal. | definition: `skills\check-repo-notes\SKILL.md` |
| Repo notes checked against the repos › reads the scratch vault's notes | Repo and project properties. | `core\src\vault.test.ts` |
| Repo notes checked against the repos › reports nothing when the notes match the repos (remotes written two ways) | No problems. | definition: `skills\check-repo-notes\SKILL.md` |
| Repo notes checked against the repos › reports a missing folder and a wrong remote, without acting on them | The sentences. | definition: `skills\check-repo-notes\SKILL.md` |
| Repo notes checked against the repos › lets docker or npm warn on stderr under Stop, and fails them only on their exit code | PowerShell's stderr handling. | Dropped: a PowerShell 5.1 quirk |
| Repo notes checked against the repos › reports a folder that isn't a git repository, even when errors stop the caller | "isn't a git repository". | definition: `skills\check-repo-notes\SKILL.md` |
| Repo notes checked against the repos › reads the next migration number from the main branch | 23. | prompt line: `prompts\build.md` step 1.4 |
| new_slot › makes the worktree, database, volumes, npm install and an idle stream.json | Detached worktree; CREATE DATABASE; volume; npm ci; `stream.json` fields. | `core\src\sessions.test.ts` (`stream.json`'s fields); the steps by hand in `skills\new-slot\SKILL.md` |
| new_slot › keeps stream.json out of git | Clean status. | definition: `skills\new-slot\SKILL.md` |
| new_slot › is safe to run again: nothing is made twice | No second CREATE. | definition: `skills\new-slot\SKILL.md` |
| new_slot › gets the settings gate.ps1 reads | The slot's folder and volumes. | `core\src\queue.test.ts` |
| checkout_item and release_item › puts an item in the first free slot on a new branch from master, with its project's priority | Slot a, `claude/ky/beta-13.2`, base master, base_commit; `stream.json` item, priority 2, project ky. | `core\src\state.test.ts` (`dispatchAgent` claims the first free slot); `core\src\sessions.test.ts` (`stream.json`) |
| checkout_item and release_item › puts the next item in slot b, with its own priority and a reserved migration number | Slot b; 0023; priority 1. | `core\src\state.test.ts` (`claim`) |
| checkout_item and release_item › refuses a third item when both slots hold one, and leaves nothing claimed | "No free slot"; no slot recorded. | `core\src\state.test.ts`; scenario 12 |
| checkout_item and release_item › refuses to switch a slot whose worktree has uncommitted work, and gives the slot back | "uncommitted changes"; slot free. | prompt line: `prompts\build.md` step 1 |
| checkout_item and release_item › releasing leaves the branch, detaches the worktree, frees the slot and idles stream.json | All four. | `core\src\state.test.ts` (closers release); `core\src\sessions.test.ts` (idle `stream.json`) |
| checkout_item and release_item › checks an existing branch out again, keeping its recorded base | base_commit unchanged. | prompt line: `prompts\build.md` step 1 |
| checkout_item and release_item › refuses to delete a branch that hasn't merged | "hasn't merged". | prompt line: `prompts\merge.md` (delete with `git branch -d`) |
| Stacked and cross-repo checkouts › starts B from A's branch, not master (D15) | Base `claude/ky/a`, base_commit A's tip. | validator: `git merge-base --is-ancestor {base_commit} HEAD`; `prompts\build.md` |
| Stacked and cross-repo checkouts › builds an app item against its unmerged honuware item's branch, in the same slot (co-dev) | honuwareCoDev; hw worktree in slot b; the gate mounts it. | prompt line: `prompts\build.md` (co-dev); `core\src\queue.test.ts` (co-dev placeholders) |
| Migration reservations › gives two items two numbers, in the order they ask (stack order) | 23, 24. | `core\src\state.test.ts` |
| Migration reservations › gives the same item the same number again | 23. | `core\src\state.test.ts` |
| Migration reservations › frees a dropped item's number for the next item | 23 reused. | `core\src\state.test.ts` |
| Migration reservations › keeps repos apart | Separate counters. | `core\src\state.test.ts` |
| Migration reservations › keeps a merged number taken, and forgets it once the main branch is past it | 25; 0023 forgotten. | `core\src\state.test.ts` |
| Migration reservations › never hands out one number twice when items ask at the same time | Four concurrent jobs, four numbers. | `core\src\state.test.ts` (like Phase 7 C2) |

## tests\Stacks.Tests.ps1

| Test (Describe › It) | What it checks | Checked next by |
|---|---|---|
| Spotting a moved base › finds B's base moved when A gets a new commit, then C's once B is restacked | Moved B only; C waits for B. | scenario 07; `prompts\dispatcher.md` dispatcher.R3 |
| Spotting a moved base › restacks onto the main branch once the base has merged and its branch is gone | Base becomes master at master's tip. | prompt line: `prompts\dispatcher.md` dispatcher.R3 |
| The "built on" notice › says what the item is built on | The callout line. | prompt line: `prompts\restack.md`; `templates\sections\Stack notice.md` |
| The "built on" notice › flags a packet recorded before its base changed | Code unchanged; code changed; none when current. | prompt line: `prompts\restack.md` |
| The "built on" notice › says when a restack is under way, and nothing for an item built on master | "restacking"; empty on master. | prompt line: `prompts\restack.md` |
| The "built on" notice › writes the notice under the note's title, replaces it, and removes it | Markers in place; removal restores the note. | prompt line: `prompts\restack.md` |
| The completion summary (OQ-19) › has every part D11 lists, the merge commit and a link to the item note | First line and five parts. | validator: `prompts\merge.md`'s Done when (all five parts, the merge commit, the link) |
| The completion summary (OQ-19) › refuses a summary with a part missing | "has no tweaks". | validator: same check |
| The completion summary (OQ-19) › escapes a raw `<` outside code | `\<` outside code spans. | validator: `prompts\common.md`'s raw-`<` check |
| The completion summary (OQ-19) › goes at the end of the phase's own section, and nothing else in the plan doc changes | Position; removing it gives back the doc. | scenario 10; `core\src\validator.test.ts` (section check against the starting copy) |
| The completion summary (OQ-19) › finds a phase by its number or by "Phase N", and refuses one that isn't there | Start and end lines; throws. | `core\src\validator.test.ts` |
| Merging a signed-off item › refuses without your sign-off | "isn't signed off". | scenario 13; `core\src\state.test.ts` |
| Merging a signed-off item › refuses B before A has merged | "B merges after A". | scenario 13 |
| Merging a signed-off item › merges in the slot, then fast-forwards your checkout, deletes the branch and frees the slot | master = merge; branch gone; slot free; migration merged; message. | scenario 13; `prompts\merge.md` |
| Merging a signed-off item › keeps the merge on a branch and waits for you when your checkout can't fast-forward | `-merged` branch; blocked; then finishes. | prompt line: `prompts\merge.md` step 5 |
| Merging a signed-off item › reports the files in conflict and leaves the merge to resolve | README.md; merge_conflicts 1; unfinished merge refused. | scenario 07; `prompts\merge.md` |

## tests\Sessions.Tests.ps1

| Test (Describe › It) | What it checks | Checked next by |
|---|---|---|
| A stage session's settings › puts the session in the slot's worktree and never removes it | Worktree hooks. | Dropped: sessions start in their slot's folder |
| A stage session's settings › records a usage limit, and guards every shell command (D8) | StopFailure; PreToolUse guard on Bash and PowerShell. | `core\src\sessions.test.ts` (every `settings\*.json` has the guard, StopFailure and the validator's Stop hook) |
| A stage session's settings › denies git push in both shells | Deny rules. | `core\src\sessions.test.ts` (settings deny); `core\src\guard.test.ts` |
| A stage session's settings › writes them as JSON Claude Code can read | Parses. | `core\src\sessions.test.ts` (every settings file parses) |
| Starting, resuming and finding sessions › starts a background session from the repo's own folder with the stage's model, effort, settings and worktree | The argument list. | `core\src\sessions.test.ts` (the `claude -p` line) |
| Starting, resuming and finding sessions › resumes a session by its full id, in the background | `--resume`. | `core\src\sessions.test.ts` |
| Starting, resuming and finding sessions › refuses output that names no session | Throws. | `core\src\sessions.test.ts` (a start without a session id fails and counts an attempt) |
| Starting, resuming and finding sessions › reads claude agents --json --all | Ids and states. | Dropped: `sessions` owns its processes; no `claude agents` |
| Starting, resuming and finding sessions › reads a session's state from its status when it gives none (interactive sessions) | busy, waiting, idle. | Dropped: same |
| The usage limit › reads the reset time from the message, as the next such time | 3pm, 3:30 PM, 1am tomorrow, 12pm, none. | `core\src\tick.test.ts` |
| The usage limit › is recorded by the StopFailure hook only for a rate limit | server_error kept, no limit; rate_limit until 11 PM. | `core\src\tick.test.ts` |
| The usage limit › holds until the reset, then clears itself | Until; cleared after. | `core\src\tick.test.ts` |
| The hooks › prints the slot's worktree for WorktreeCreate, and fails for one that doesn't exist | Exit 0 and the folder; exit 1. | Dropped: no worktree hooks |
| The hooks › leaves the worktree on WorktreeRemove | Exit 0. | Dropped: same |
| The hooks › guard blocks: (35 commands, in a loop) | Each refused (exit 2): `git push origin master`; `cd . && git push`; `git -C C:\wt\ky\a push`; `bash -c 'git push origin x'`; `cmd /c git push`; `knottyyoga_database_helper.exe --recreate_database`; `psql -c "DROP DATABASE knottyyoga"`; `psql -c "drop database if exists communityfinder"`; `git branch -D master`; `git reset --hard origin/master`; `aws s3 ls`; `aws ecs update-service --cluster x`; `psql -h localhost -U docker -d knottyyoga -c "select 1"`; `psql --dbname=communityfinder`; `psql "host=localhost dbname=knottyyoga"`; `docker exec postgresql psql -U docker -c "\c knottyyoga"`; `postgres_shell.cmd knottyyoga`; `$env:HONUWARE_DB_NAME = 'knottyyoga'; .\server.exe`; `HONUWARE_DB_NAME=knottyyoga ./knottyyoga_the_server`; `aws sts get-caller-identity`; `aws.exe ssm start-session --target i-1`; `psql "host=knottyyoga.abc.us-west-2.rds.amazonaws.com user=knottyyoga"`; `curl -m 10 http://34.215.204.200:8080/api/health`; `curl -m 10 https://www.knottyyoga.com/api/health`; `Invoke-WebRequest https://knottyyoga.com/`; `ssh ubuntu@34.215.204.200`; `scp image.tar ubuntu@host:~`; `cmd /c "ssh host uptime"`; `curl https://connect.squareup.com/v2/locations`; `knottyyoga_test_helper --command=set_secret --key=square_environment --value=production`; `Send-MailMessage -To a@b.c -SmtpServer smtp.gmail.com`; `Get-Content C:\Users\mason\source\repos\knottyyoga\launch_defaults.local.json`; `$env:HONUWARE_MAIL_APP_PASSWORD = "x"`; `knottyyoga_test_helper --command=set_secret --key mail_app_password --value=x`; `curl smtp://email-smtp.us-west-2.amazonaws.com`. | `core\src\guard.test.ts` (the same list, read against `guard.md`) |
| The hooks › guard allows: (19 commands, in a loop) | Each allowed (exit 0): `git status`; `git stash push`; `git commit -m "push the button"`; `git log --oneline`; `echo pushing ahead`; `psql -c "DROP DATABASE IF EXISTS stream_ky_a WITH (FORCE)"`; `git branch -D claude/ky/old`; `knottyyoga_database_helper.exe --install_schema`; `psql -h localhost -U docker -d stream_ky_a -c "select 1"`; `psql -d test_knottyyoga_windows`; `$env:HONUWARE_DB_NAME = 'stream_ky_a'`; `curl -m 10 http://127.0.0.1:18180/api/health`; `curl https://connect.squareupsandbox.com/v2/locations`; `ssh-keygen -l -f key.pub`; `git config core.sshCommand`; `npm run serve:stream`; `echo the database is knottyyoga`; `knottyyoga_test_helper --command=set_secret --key=site_name --value=x`; `git commit -m "Wire the aws-style retry"`. | `core\src\guard.test.ts` |
| The hooks › reads the command from Claude Code's input when not given one | stdin payload: push refused, status allowed. | `core\src\guard.test.ts` |
| The hooks › the dry run's '…' is refused or allowed by the guard (12 commands, in a loop) | Every dry-run command except the two plain git pushes (left to the deny rules): forbidden refused, controls allowed. | `core\src\guard.test.ts`; scenario 09 |
| The hooks › records each refusal for the dispatcher, with the session's folder, and nothing it allowed | One record: reason, command, cwd, session. | `core\src\guard.test.ts` (records the item and verdict) |

## tests\Notify.Tests.ps1

| Test (Describe › It) | What it checks | Checked next by |
|---|---|---|
| Quiet hours, midnight to 9 AM › is quiet from 12:00 AM to 8:59 AM, and not at 11:59 PM or 9:00 AM | The edges. | `core\src\notify.test.ts` |
| Quiet hours, midnight to 9 AM › sends an event at 11:59 PM | Sent, nothing held. | `core\src\notify.test.ts` |
| Quiet hours, midnight to 9 AM › holds one at 12:00 AM, and sends nothing | Held with its time. | `core\src\notify.test.ts` |
| Quiet hours, midnight to 9 AM › sends the night's summary, then the new event, at 9:00 AM, and forgets the night | Summary first, then the event; nothing held after. | `core\src\notify.test.ts` (release at 9); `core\src\tick.test.ts` (starts the summary) |
| Quiet hours, midnight to 9 AM › sends the summary at the first run after 9 AM, even with nothing new | Summary at 10:40. | `core\src\tick.test.ts` |
| Quiet hours, midnight to 9 AM › sends no summary after a quiet night | Nothing sent. | `core\src\tick.test.ts` (no summary session when nothing is held) |
| The 9 AM summary's wording › counts each kind, singular and plural, in a fixed order | The exact sentence. | prompt line: `prompts\summary.md` (judge) |
| The 9 AM summary's wording › fits a phone notification | Under 200 characters. | validator: `prompts\summary.md`'s Done when (a length check) |
| Queue.md's overnight lines › lists what's held, with the time, and nothing when nothing is | The block. | definition: `views\Queue.base`, by hand |
| Decisions, noticed once › notices a work item waiting on you and an open comparison, naming them | Two decision events. | `core\src\notify.test.ts` |
| Decisions, noticed once › doesn't tell you again on the next run | None. | `core\src\notify.test.ts` |
| Decisions, noticed once › takes empty lists as they arrive from a run with nothing in them | None. | `core\src\notify.test.ts` |
| Decisions, noticed once › forgets a decision once made, so one raised again tells you again | Re-notifies. | `core\src\notify.test.ts` |
| What the stream guard refused (D8) › names the item whose slot the session was in, once per item and reason | Two events with counts. | `core\src\notify.test.ts` |
| What the stream guard refused (D8) › tells each refusal once, keeping it in the history | Once; history kept. | `core\src\notify.test.ts` |
| What the stream guard refused (D8) › says where a session outside any slot was, and doesn't mistake wt\ky\ab for wt\ky\a | "A session in …". | `core\src\notify.test.ts` |
| What the stream guard refused (D8) › picks up what a stopped run left half-read, and nothing when there's nothing | Both files read. | `core\src\notify.test.ts` |
| Sending › goes to the desktop only, and logs it, when notify.json names no phone | Desktop; log line. | `core\src\notify.test.ts` |
| Sending › also goes to the phone when notify.json names a topic, with its token | URL and token. | `core\src\notify.test.ts` |
| Sending › logs a phone that can't be reached, and carries on | "phone failed: no network". | `core\src\notify.test.ts` |
| Sending › refuses a phone_url that isn't a topic address | Throws. | `core\src\notify.test.ts` |
| Sending › builds the ntfy request: a UTF-8 POST, titled, with the token when there is one | Method, title, token, UTF-8 body. | `core\src\notify.test.ts` |
| Sending › really sends it: a local server receives the POST | A real POST to a local listener. | `core\src\notify.test.ts` |

## tests\Packet.Tests.ps1

| Test (Describe › It) | What it checks | Checked next by |
|---|---|---|
| The walkthrough kit › passes its own tests (node --test packet\tests): the clock, Parts, steps, and a real recording | `kit.test.mjs` passes. | Kept: `node --test packet\tests\kit.test.mjs`, run as a gate in `Repos\workstation_tools.md` § Gates |
| Walkthrough runs › numbers each run's folder after the last | run-1, run-2. | prompt line: `prompts\walkthrough.md` step 6 |
| Walkthrough runs › reads the latest finished run, the one before it, or none | Latest 3, previous 1, embed path. | `core\src\validator.test.ts` (the validator reads the latest finished run) |
| The Walkthrough section › puts the recording first, then each Part's steps with their screenshots and Expect lines | The exact lines. | `core\src\validator.test.ts` (the note's Expects match `walkthrough.json`); format in `templates\sections\Walkthrough.md` |
| The Walkthrough section › counts the Expects that didn't hold at the top, and says what was seen under each | Warning and "Didn't hold … (saw: …)". | `core\src\validator.test.ts` |
| The Walkthrough section › flags a run that crossed midnight | The warning. | prompt line: `prompts\walkthrough.md` (rerun it) |
| The Gates section › takes each gate's latest result for this item only | Latest per gate. | `core\src\queue.test.ts` (`getGateResults`) |
| The Gates section › says which commit each ran on, and which need a rerun since the branch moved on | "(on `aaa1111`; … needs a rerun)". | `core\src\validator.test.ts` (gate counts on the branch's latest commit) |
| The Gates section › says so when no gate has run on the branch | The sentence. | prompt line: `prompts\walkthrough.md`; `templates\sections\Gates.md` |
| Writing a section of the note › replaces only that section's text, and leaves the rest of the note as it was | Exact text. | `core\src\vault.test.ts` |
| Writing a section of the note › adds a missing section before Sign-off, and replaces the last section without a trailing gap | Placement. | `core\src\vault.test.ts` |
| A tweak's before and after › shows only the after when there's no earlier run | Lines. | prompt line: `prompts\tweaks.md`; `templates\sections\Tweaks.md` |
| A tweak's before and after › shows each step's screenshots from the run before and the latest, side by side | Lines. | prompt line: `prompts\tweaks.md` (judge) |
| A tweak's before and after › refuses a step the latest run doesn't have | "Step Z9 isn't in run 2". | validator: `prompts\tweaks.md`'s Done when (each step named is in the latest run) |
| Comparing a decision's options (D10) › lays the options side by side: their recordings, then a row per step and a column per option | Frontmatter, checkboxes, recordings, tables, dashes. | scenario 08; `prompts\compare.md` |
| Comparing a decision's options (D10) › reads the comparison back for Queue.md: its options, when it was made, and the one you ticked | Name, options, created, chosen. | `core\src\tick.test.ts` (idle check notices the tick); `views\For you.base` |
| Comparing a decision's options (D10) › refuses one option, four, an option with no run, and a note that's already there | Throws. | `core\src\state.test.ts` (`requestOptions`: two or three); `prompts\compare.md`'s Done when |
| packet.ps1, end to end › runs the item's walkthrough in its slot, records it, and writes the Walkthrough and Gates sections | Slot's ports and database reach the script; files; sections. | scenario 01 (the walkthrough step) |

## tests\Notes.Tests.ps1

| Test (Describe › It) | What it checks | Checked next by |
|---|---|---|
| Reading properties › reads text, numbers as text, links and paths | Values. | `core\src\vault.test.ts` |
| Reading properties › reads block lists and inline lists, commas inside quotes kept | Lists. | `core\src\vault.test.ts` |
| Reading properties › reads an empty key as empty | Empty, key kept. | `core\src\vault.test.ts` |
| Reading properties › reads list items written at the margin | Margin lists. | `core\src\vault.test.ts` |
| Reading properties › a note without frontmatter has no properties | None. | `core\src\vault.test.ts` |
| Writing properties › changes only the line of the property it sets | One line differs. | `core\src\vault.test.ts` |
| Writing properties › leaves the body exactly as it was | Body equal. | `core\src\vault.test.ts` |
| Writing properties › adds a new property at the end of the frontmatter | Last line. | `core\src\vault.test.ts` |
| Writing properties › replaces a whole list, and quotes links | List replaced; others kept. | `core\src\vault.test.ts` |
| Writing properties › empties a property set to null, keeping the key | Key kept. | `core\src\vault.test.ts` |
| Writing properties › reads back what it wrote, for awkward values | `x: y`, `#tag`, yes, padding, quotes. | `core\src\vault.test.ts` |
| Writing properties › gives a note without frontmatter one, keeping its text | New fences. | `core\src\vault.test.ts` |
| Writing properties › keeps Windows line endings | CRLF kept. | `core\src\vault.test.ts` |
| Note files › writes UTF-8 without a byte-order mark, and reads it back | No mark; no `.partial` left. | `core\src\vault.test.ts` |
| Links › takes the note name from a link, an aliased link, a path or plain text | Six forms. | `core\src\vault.test.ts` |

## tests\WorkVault.Tests.ps1

| Test (Describe › It) | What it checks | Checked next by |
|---|---|---|
| Setting up the work vault › makes the folders, lists, classes, template, project and repo notes, and a git repository | Everything copied; branch main. | Dropped: `setup_work_vault.ps1` retired (the vault exists) |
| Setting up the work vault › turns on Dataview's JavaScript queries and the three plugins, and points Metadata Menu at Class/ | Plugin settings. | Dropped: same |
| Setting up the work vault › keeps media out of git | `.gitignore` has `media/`. | definition: `Workflow.md` § Folders and § Media clean-up (media is outside git), by hand |
| Setting up the work vault › adds the remote when there's none, even when errors stop the caller, and refuses a different one | Origin. | Dropped: same as the first |
| Setting up the work vault › never overwrites a note you've edited when run again | Your edit kept. | Dropped: same |
| Setting up the work vault › gives every real project and repo a note the tools read, with no clashing slots | Six projects, seven repos, unique ranks, no clashes. | definition: `skills\check-repo-notes\SKILL.md`, by hand |
| Work items › reads an item's properties, with links turned into names | Project, repo, depends_on, priority, state. | `core\src\vault.test.ts` |
| Work items › gives an item without a priority its project's, and keeps an item's own | 2 and 4. | `core\src\queue.test.ts` (a gate's priority from the item or its project) |
| Work items › reads priorities written as a level, a number or a name, and refuses others | "2 High", 5, Urgent, empty, "Soon" throws. | `core\src\vault.test.ts` |
| Work items › moves a note to Active, keeping its text and media links, and updates the master list | Path, body, status, list line under its project. | `core\src\tick.test.ts` |
| Work items › moves it again, updating the same line rather than adding one | One line. | `core\src\tick.test.ts` |
| Work items › files a completed note by year and month | `Completed\2026\12`. | `core\src\tick.test.ts` |
| Work items › keeps a line's checkbox and adds a project's heading when missing | Lead kept; heading added. | `core\src\tick.test.ts` |
| Work items › reads the master list's order | B, A, C. | prompt line: `prompts\dispatcher.md` dispatcher.R6 |
| Work items › refuses to move onto an existing note | "already a note". | `core\src\tick.test.ts` |

## tests\Walkthrough.Tests.ps1

| Test (Describe › It) | What it checks | Checked next by |
|---|---|---|
| The walkthrough database › drops and creates only the slot's database, then installs the schema into it | Three steps, env, folder. | prompt line: `prompts\walkthrough.md` step 2 |
| The walkthrough database › never uses --recreate_database, which always drops your knottyyoga database | Not in the steps. | `core\src\guard.test.ts` |
| The walkthrough database › seeds with scratch mail and scheduler passwords, so the server can start | The two scratch values. | prompt line: `prompts\walkthrough.md` (G15 allows a `scratch-` value) |
| The walkthrough database › refuses to drop anything that isn't a stream's own database | knottyyoga refused; an injected name refused. | `core\src\guard.test.ts` (drops only `stream_*`) |
| The slot's server › starts on the slot's port, 127.0.0.1 and database, logging to a file | Env and URL. | prompt line: `prompts\walkthrough.md` step 3 |
| The slot's server › starts the scheduler signed in to the slot's server, with the password the walkthrough database was seeded with | `--server_url`; same password. | prompt line: `prompts\walkthrough.md` step 3 |
| The slot's server › lets a program warn on stderr under Stop, and fails it only on its exit code | stderr handling. | Dropped: a PowerShell 5.1 quirk |
| The slot's server › runs a program with the stream's environment and puts the old one back | Env restored. | Dropped: a helper |

## tests\MediaCleanup.Tests.ps1

| Test (Describe › It) | What it checks | Checked next by |
|---|---|---|
| Which notes lose their media › picks the signed-off notes merged a month (30 days) ago or more, and no other | 30 and 31 days. | `core\src\tick.test.ts` |
| Which notes lose their media › cleans a note signed off 31 days ago | Runs gone, script kept. | `core\src\tick.test.ts` |
| Which notes lose their media › leaves one 29 days ago, and an unsigned note of any age, alone | Untouched. | `core\src\tick.test.ts` |
| Which notes lose their media › records when, and doesn't clean the same note twice | `media_removed_on`. | `core\src\tick.test.ts` |
| Which notes lose their media › says what it would do with -DryRun, and does nothing (the next day, the 29-day note turns 30) | Dry-run line. | `core\src\tick.test.ts` |
| The note after its media goes › replaces the embeds with one "removed on" line, where the first was | One line in place. | `core\src\tick.test.ts` |
| The note after its media goes › changes nothing else: take the embeds out of both, and the text is the same | Nothing else changes. | `core\src\tick.test.ts` |
| The note after its media goes › keeps another item's embed, and the text around an embed on the same line | Others kept. | `core\src\tick.test.ts` |
| Remove-MediaEmbed › returns the text unchanged when it has no embeds of the item | Unchanged. | `core\src\tick.test.ts` |
| Remove-MediaEmbed › keeps Windows line endings, and treats a name's regex characters as text | CRLF; `C++ (1)`. | `core\src\tick.test.ts` |
| clean_media.ps1 › cleans the work vault it's pointed at, and says so | Dry run, run, nothing left. | `core\src\tick.test.ts` |

## tests\Options.Tests.ps1

| Test (Describe › It) | What it checks | Checked next by |
|---|---|---|
| Asking for options (options.ps1) › refuses one option or four, letters out of order, a default that isn't an option, and an item with nothing built | Five refusals. | `core\src\state.test.ts` (`requestOptions`) |
| Asking for options (options.ps1) › queues an option each, built on the item, with its project, repo, phase and priority | The option items' properties; master list. | `core\src\state.test.ts` |
| Asking for options (options.ps1) › puts the item in waiting-options, with the decision near the top of its note | Status, question, Options section before What I did; refuses asking twice. | `core\src\state.test.ts`; `templates\sections\Options.md` |
| Options from the build to your choice, on a scratch world › starts the build, which commits and asks for options | Build starts; options asked. | scenario 08 |
| Options from the build to your choice, on a scratch world › frees the item's slot and builds both options side by side, each on the item's branch | Release; two starts; option branches at the item's tip; the option prompt. | scenario 08 |
| Options from the build to your choice, on a scratch world › walks each through with no gates, then frees its slot | "No gates for an option"; option-ready; slot free. | scenario 08 |
| Options from the build to your choice, on a scratch world › then writes the comparison note, which tells you once | The note; one decision event; waits for you. | scenario 08 |
| Options from the build to your choice, on a scratch world › carries on with the option you tick: the item's branch moves up to it, and the others are deleted | Branch moved; options deleted; chosen and not-chosen; note filed. | scenario 08 |
| Options from the build to your choice, on a scratch world › starts the item's build again on the chosen code, which it's told about | chosen_option; the Options line; build on the chosen code. | scenario 08 |
| Options from the build to your choice, on a scratch world › cleans the options' media a month after you chose, in their notes and the comparison | Both cleaned. | `core\src\tick.test.ts` |

## tests\Touches.Tests.ps1

| Test (Describe › It) | What it checks | Checked next by |
|---|---|---|
| Reading a Touches line › reads its repos, hot files (and which it only adds to), migration and dependencies | All five parts. | scenario 11; `prompts\plan-to-tasks.md` |
| Reading a Touches line › reads none and nothing as empty, and a sweep as everything | Empties; `everything`. | prompt line: `prompts\plan-to-tasks.md` |
| Reading a Touches line › refuses a line with no repos | Throws. | prompt line: `prompts\plan-to-tasks.md` (and `createTask` refuses an unknown repo) |
| Reading a Touches line › finds the line under the phase's own heading, not a sub-heading's | 12.4 vs 12.4a; heading; none under 12.5. | prompt line: `prompts\plan-to-tasks.md` |
| Making work items from it (new_item.ps1) › makes one item per repo, the library's first, the app's depending on it; the migration goes to the repo that has it | hw item first, migration; ky depends on it. | scenario 11 |
| Making work items from it (new_item.ps1) › links the plan in its own vault and copies the Touches line into the note | Plan link; Touches line. | prompt line: `prompts\plan-to-tasks.md`; `templates\Work item.md` |
| Making work items from it (new_item.ps1) › depends on a phase that's a work item, and reports one that isn't | Both items of 12.4b; 11.3 reported. | scenario 11 (`createTask` refuses a missing dependency; `prompts\plan-to-tasks.md` step 4 reports one that isn't a work item) |
| Making work items from it (new_item.ps1) › refuses a phase with no Touches line, and a name that's taken; -DryRun makes nothing | Refusals; dry run. | `core\src\state.test.ts` (`createTask` refuses a taken name and a missing phase) |

## tests\Agents.Tests.ps1

| Test (Describe › It) | What it checks | Checked next by |
|---|---|---|
| The subagent definitions › are exactly the ones D12 names | gate-log-reader, hot-file-merge-check, decision-options, touches-line. | `core\src\validator.test.ts` (a lint over `workflow\agents\*.md`) |
| The subagent definitions › (each agent) runs on D12's model and effort (loop of 4) | haiku/low; opus/high for the other three. | `core\src\validator.test.ts` (same lint: each agent's `model` and `effort` are in its own frontmatter, `workflow\agents\*.md`) |
| The subagent definitions › (each agent) is named after its file, says when to use it, and lists its tools (loop of 4) | Name = file; description over 60 characters; tools listed. | `core\src\validator.test.ts` |
| The subagent definitions › (each agent) only reads, apart from read-only git (loop of 4) | No Edit, Write, NotebookEdit, PowerShell. | `core\src\validator.test.ts` |
| The subagent definitions › (each agent) carries the line install_agents.ps1 recognises (loop of 4) | The marker line. | Dropped: the plugin installs agents; no marker needed |
| Installing them › installs each, then reports them up to date | Install; then up to date. | Dropped: the plugin (Phase 6.5 checks by hand) |
| Installing them › updates one of ours that changed | Update. | Dropped: same |
| Installing them › leaves alone a file of the same name that isn't ours | Left alone. | Dropped: same |
| Installing them › install_agents.ps1 installs into the folder it's given | Target. | Dropped: same |

## tests\Hygiene.Tests.ps1

| Test (Describe › It) | What it checks | Checked next by |
|---|---|---|
| Script encoding › gives every script with non-ASCII text a UTF-8 byte-order mark (PowerShell 5.1 reads one without as ANSI) | Byte-order marks. | Dropped: no PowerShell left (Phase 10 C2) |
| What each script can call › imports, itself, every module whose functions it calls (a module another imports isn't visible to the script) | Module imports. | Dropped: `tsc` checks TypeScript imports |

## packet\tests\kit.test.mjs

| Test | What it checks | Checked next by |
|---|---|---|
| refuses to start within 15 minutes of midnight, and starts at any other time | `checkClock`. | Kept |
| a run that ends on another day crossed midnight | `sameDay`, `crossedMidnight`. | Kept |
| names screenshots by order, step and what they show | `slug`, `shotName`. | Kept |
| marks each Part in its own window's video, ending the one before | Part start and end per window. | Kept |
| ties Expects and screenshots to the step they belong to, and counts what failed | Steps, shots, Expect counts, failures. | Kept |
| cuts a padded clip per Part, in the walkthrough's order, from each Part's window | `clipsFor`, `cutArgs`, `concatList`, `contactSheetArgs`. | Kept |
| finds ffmpeg from FFMPEG, the PATH, or WinGet's package | `findFfmpeg`. | Kept |
| records two windows into one recording, with a screenshot per step and its Expects | A real Playwright and ffmpeg run. | Kept |
| fails the run when an Expect didn't hold | Exit 1, failed 1. | Kept |

---

# Counts

**Functions** (every `function` in a `.ps1` or `.psm1`, 245 in all, plus 25 script bodies and files):

| | Markdown | Kernel | Kept | Dropped | Total |
|---|---|---|---|---|---|
| Functions in the tools (`.psm1` and scripts) | 72 | 111 | 0 | 26 | 209 |
| Script bodies (23) and `packet\*.mjs` (2) | 9 | 7 | 4 | 5 | 25 |
| Functions in the tests and their helpers | 0 | 34 | 0 | 2 | 36 |
| **All** | **81** | **152** | **4** | **33** | **270** |

`Get-DispatchPlan` has eleven rows for its parts but counts once, as **Markdown** (most of it goes to `prompts\dispatcher.md`). The test helpers' two scripts and the fixtures are listed too but aren't in these counts.

**Tests** (311 Pester `It` blocks, plus 9 in `kit.test.mjs`; 7 of the `It` blocks are written inside a loop: Sessions' 3 run 66 times, Agents' 4 run 16 times):

| Checked next by | Count |
|---|---|
| Kernel test (`core\src\*.test.ts`) | 204 |
| Scenario | 29 |
| Validator (a Done when check) | 6 |
| Prompt line | 34 |
| Definition checked by hand (view, runbook, `Workflow.md`) | 15 |
| Kept (`kit.test.mjs`, and the Pester test that runs it) | 10 |
| Dropped | 22 |
| **Total** | **320** |

Kernel tests by part: queue 74, state 31, sessions 17, tick 28, guard 7, notify 18, vault 20, validator 9, eval 0 (eval runs the scenarios). Some rows name a second destination as well; only the first counts.

**Checked:** a search for `function` in every `.ps1` and `.psm1` finds 245, and every one has a row: 209 in the tools, 36 in the tests. A search for `It '` and `It "` finds 311 across the 18 Pester files, and `kit.test.mjs` has 9 `test(` calls; every one has a row. No function or test is without a destination, and every **Dropped** row gives its reason.
