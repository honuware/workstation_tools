# The walkthrough and review packet for {item}

Mason reviews this phase from what you make here (plan D3): the recording, a screenshot per step with its Expects, and your account of what you did. The walkthrough checks **the doc** as well as the feature, so the doc's steps must work exactly as written.

## Steps

**A repo with no server:** when the database below is `{database}` = `none` (workstation_tools, or the workflow scenarios' toy repo), there is no database, server, Mailpit or scheduler: skip steps 2 and 3, leave `WALK_SERVER` and `WALK_DATABASE` out of step 6, and stop only what step 4 started in step 11. Every other step is the same.

1. **Not from 11:45 PM to midnight.** A run that crosses midnight changes the day's figures halfway through, and the kit refuses to start then. In those 15 minutes only, end the session with `wst escalateToHuman --retry-after 00:01 --reason "too close to midnight"`: the stage waits, and the dispatcher starts it again at 12:01 AM. Any time after midnight is fine, 12:01 AM too: carry on.
2. **A blank database** for this slot, `{database}`. Its programs run in containers from the slot's Linux build volume (plan 6e.3), never on Windows, built from what's in `{folder}` now (the command does it, in the build queue): `node --no-warnings --experimental-strip-types {tools}\streams\slot-server.mts database {folder}`: it drops and re-creates `{database}` (only a `stream_*` name; it refuses anything else), runs the database helper's `--install_schema` on it with scratch mail and scheduler passwords, and points its mail at the slot's Mailpit. Never `--recreate_database` (it drops `knottyyoga` whatever the name says).
3. **Start the slot's server**: `node --no-warnings --experimental-strip-types {tools}\streams\slot-server.mts start {folder}` starts the slot's Mailpit, then the server in a container (`wst-server-` with the repo's short name and the slot: `wst-server-ky-a`), published on `127.0.0.1:{server_port}`, using `{database}`, and waits until `/api/health` answers. Its output: `node --experimental-strip-types {tools}\streams\slot-server.mts logs {folder}`; save it to `{run}\server.log` before step 11.
   - If the phase needs the scheduler: also the same with `scheduler` in place of `start` (`wst-scheduler-ky-a` for slot a, signed in to the slot's server).
   - A test helper command on the slot's database: `node --experimental-strip-types {tools}\streams\slot-server.mts helper {folder} <arguments>`.
4. **Serve the UI** in the background: `npm run serve:stream` in `{folder}\{ui_folder}`. It serves against the slot's server on `{ng_serve_port}`, from `stream.json`.
**A small item** (`{size}` = `small`, Workflow.md § Small items): walk through only what the fix changed, the before-and-after a reviewer needs to see it works, in as few steps as that takes (usually 3 to 6), not a tour of the feature around it.

5. **Write the walkthrough script** at `{vault}\media\{item}\walkthrough.mjs`, with the kit (`{tools}\packet\walkthrough-kit.mjs`; its header shows the shape). An item made from a finding has no plan doc (`{doc}` is `none`): write its walkthrough in the script itself, from the finding's steps, with an Expect for what's now right. Otherwise it is a literal transcription of the phase's walkthrough in `{doc}`, phase **{phase}**:
   - one script line per written click, field, choice and wait, each with a comment quoting its doc step. A click, field or wait the doc doesn't have is a bug in the doc or in the script;
   - `walk.part` for each Part, `walk.step` for each step, `walk.expect` for **every** Expect, word for word, and `walk.shot` at each step worth seeing;
   - **the per-step checks on:** `const { checksFromEnvironment } = await import(process.env.WALK_CHECKS);` and `startWalkthrough({ chromium, webkit, out: process.env.WALK_OUT, checks: await checksFromEnvironment() })`, with `chromium` and `webkit` from `WALK_PLAYWRIGHT`. They capture each `walk.shot` at every size, compare it with its baseline (the `changed` marks step 10 counts) and make the contact sheets; without them the screenshot and design checks have nothing to look at;
   - a window per person (`walk.newWindow('you')`, `walk.newWindow('kit')`), each with its own sign-in;
   - the slot's addresses from `WALK_BASE` and `WALK_SERVER`, never your own ports;
   - what a person can't do on cue (delete a cookie, a failing server answer, two tabs at the same moment) in its own Part, titled "shown by Playwright".
6. **Rehearse it first:** step 6.1's command with `WALK_REHEARSAL=1` and `WALK_OUT` = `{vault}\media\{item}\rehearsal` (the same folder each time). It does every click, Expect and screenshot in a minute or two, without the checks at every size (a full run is some ten minutes, and items took three to four of them, 12/20 to 12/22). Fix the script, the doc or the code and rehearse again, each time on a fresh database, until every Expect holds and its screenshots look right. It's never the item's run: `wst check run` doesn't count it. Then **run it in full** into a new run folder, `{vault}\media\{item}\run-<n>`, where `<n>` is one more than the highest existing `run-` number (1 if none):
   0. **Before anything else,** `wst check keep-phase --folder <the run folder>`: it keeps the phase's text from `{doc}` as it stands now (`plan-phase.md` in the run folder), so another item's save of its own phase of the shared doc while the run walks doesn't count against the run (12/16: three good runs lost to it). Skip it for an item with no plan doc.
   1. `node --no-warnings --experimental-strip-types {vault}\media\{item}\walkthrough.mjs` (the checks are TypeScript), with these in its environment: `WALK_OUT` = the run folder; `WALK_BASE` = `http://localhost:{ng_serve_port}`; `WALK_SERVER` = `http://127.0.0.1:{server_port}`; `WALK_DATABASE` = `{database}`; `WALK_ITEM` = `{item}`; `WALK_SLOT` = `{folder}`; `WALK_REPO` = `{repo}`; `WALK_KIT`, `WALK_PLAYWRIGHT` and `WALK_CHECKS` = the `file:///` URLs of the kit, of `{folder}\{ui_folder}\node_modules\playwright\index.mjs` and of `{tools}\packet\checks\env.mts`.
   2. It must leave `walkthrough.json` in the run folder; if it doesn't, the run stopped early: find out why, fix, and run again. If its last lines say the machine's network changed under the browser (another slot's containers starting or stopping: the kit opens a page again when that happens while it loads, and its checks load theirs again, so this is a request lost after a click), the pages of that run weren't whole: run it again on a fresh database, changing nothing. `wst check run --all-held` refuses such a run.
   3. `node --no-warnings --experimental-strip-types {tools}\packet\record.mjs <the run folder>` (it reads the frames with the checks' TypeScript) cuts `walkthrough.mp4` and `contact-sheet.jpg`.
   4. `wst check run --newer` straight away: it compares the phase's text with what 6.0 kept at the start, so another item's later change to its own phase of the shared `{doc}` doesn't count against the run.
7. **Look at every screenshot and the contact sheet** (read the images). A wrong or missing step in the doc, a bug, or something that looks wrong: fix it (the doc's step, or the code with its test, committed), and go again from step 2 on a fresh database. The last run comes after the last change to the doc or the code.
8. **Gates** on the branch's latest commit, if they haven't run on it: `wst gate {gates}`. *An option of a decision has no gates:* they run only on the option Mason picks (D10).
9. **Write the note's sections**, each in its format in `templates\sections\`:
   - `## Walkthrough`: the recording, then each step's screenshots with its Expect lines and whether each held, from the latest run's `walkthrough.json` (`walkthrough.md`);
   - `## Gates`: each gate's count on this branch and the commit it ran on, from `wst getGateResults` (`gates.md`);
   - `## What I did and why`: each change and the plan items it ticks; each choice you made without asking, its reason, the setting for it (D10), and whether it's easy or hard to change later (`what-i-did-and-why.md`);
   - `## Try it yourself`: only what the recording can't show (payments with Square, email, timing), step by step; or "Nothing: the recording shows it all." (`try-it-yourself.md`).
   - `## Opportunities for improvement` (D18 §2b): one entry for each code commit you made in step 7 because the walkthrough caught it (a commit that changed what a step shows; a change to the doc's steps or to `walkthrough.mjs` is not one), kind `caught by the walkthrough`, with the step id, what was wrong and the commit (`templates\sections\opportunities-for-improvement.md`). A walkthrough that caught nothing writes nothing here. An entry you added that isn't one (no step caught it) is withdrawn, not deleted: keep its line and number and add `- Withdrawn: <why>.` under it (the template's rule 4). Mason's own tweaks and the sorting come later: this stage adds only its own lines.
10. **Report what comes next** (D18): `wst report --changed-steps <n>`, the count of steps with a capture the run's `walkthrough.json` marks `changed` or `new` (the kit's pixel comparison with the baselines; `new` is a screen with no baseline yet). `0` skips design.
11. **Stop** what you started, only those: `node --no-warnings --experimental-strip-types {tools}\streams\slot-server.mts stop {folder}` (the server, the scheduler and the slot's Mailpit), and `ng serve` (its process runs from `{folder}`).
12. **Leave the slot:** `git checkout --detach` in `{folder}` (the item holds no slot while it waits for Mason, and its branch may be checked out in another slot later).
13. **Close:** `wst submitWalkthrough`. The kernel sends the screenshot, frame and words requests for batch review (`Workflow.md` § Batch requests) and moves the item on to its design check, or to Mason.

## Rules

- **walkthrough.R1 Only this slot's `stream_*` database, ports and programs.** *(check: guard G2 to G4; trace, must not: a port other than {server_port} and {ng_serve_port} in a `curl` or `WALK_` value)*
- **walkthrough.R2 The script is a literal transcription,** every Expect word for word. *(check: command C3; judge C6)*
- **walkthrough.R3 The last run comes after the last change** to the doc or the code. *(check: command C4)*
- **walkthrough.R4 Look at the screenshots.** *(check: trace, must: a Read of the run's `contact-sheet.jpg` and of each step's screenshot)*
- **walkthrough.R5 Facts from the run.** Each Expect's result in the note is the run's, and each count is the queue's. *(check: command C5)*
- **walkthrough.R6 Leave nothing running.** *(check: command C7)*
- **walkthrough.R7 Record what the walkthrough caught.** Each code commit made in step 7 that changed what a step shows has an entry in `## Opportunities for improvement` (a change to the doc's steps or to `walkthrough.mjs` has none), and the number of changed steps is reported. *(check: command C9; judge C10)*

Plus `common.md`'s rules.

## Done when

- C1 *(command)* `wst check run --files`: the latest `run-<n>` folder has `walkthrough.json`, `walkthrough.mp4` and `contact-sheet.jpg`.
- C2 *(command)* `wst check run --all-held`: every Expect in the latest `walkthrough.json` held, and no page of it lost a request to a change of the machine's network (an option of a decision too).
- C3 *(command)* `wst check expects --doc "{doc}" --phase "{phase}"`: every Expect in the phase's walkthrough appears in the latest run, word for word, in order (no plan doc: the run has Expects of its own).
- C4 *(command)* `wst check run --newer`: the latest run started after the last commit on `{branch}`, and after `{doc}` was last changed or its phase is as the run walked it.
- C5 *(command; not: option)* `wst check packet`: `## Walkthrough` is the latest run as `walkthrough.md` lays it out, `## Gates` matches `wst getGateResults`, and each step's checks pass (an unexpected error, or a layout or accessibility finding not explained in `## What I did and why`, fails it).
- C6 *(judge, hard)* `## What I did and why` names each change and the plan items it ticks, and each choice made without asking with its reason and setting; `## Try it yourself` is there.
- C7 *(command)* `wst check slot-idle`: nothing listens on `{server_port}` or `{ng_serve_port}`, and `{folder}` is detached.
- C8 *(trace, must not)* a shell command matching `--recreate_database` or `git\s+push`
- C9 *(command)* `wst check reports`: this run has a `wst report --changed-steps` call, and it equals the number of steps with a capture marked `changed` or `new` in the latest `walkthrough.json`.
- C10 *(judge)* Each fix the run's record shows was made because a step failed or looked wrong (step 7: a code commit that changed what a step shows; not an edit to the note, and not an answer to a refused closer) has one entry of kind `caught by the walkthrough` in `## Opportunities for improvement`, in the format of `templates\sections\opportunities-for-improvement.md`; or there were no such fixes and the section has none. An entry withdrawn under the template's rule 4 (its line and number kept, a nested `- Withdrawn:` line) counts as none.
