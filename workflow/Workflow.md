# Workflow

The definitions the kernel enforces and every prompt follows (plan D11 to D17). Change a value here, not in code. A change to this file runs the workflow scenarios that use it (`evals\`).

The kernel reads the tables in this file by their headings, so keep the headings and the column order. A table it can't read stops the kernel, with the line it couldn't read.

## Stages

Each stage of a work item is a new `claude -p` session (D13), started by `wst dispatchAgent` in the item's slot, with these settings. Models are pinned by full ID; to try a new one, `wst eval --model <id>` first (`evals\README.md`).

| Stage | Model | Effort | Settings | Prompt | Closer | Max turns | Max spend (USD) | Needs a slot |
|---|---|---|---|---|---|---|---|---|
| build | claude-sonnet-5-5 | high | build | build | requestReview | 300 | 15 | yes |
| option | claude-sonnet-5-5 | high | build | option | submitOption | 150 | 5 | yes |
| review | claude-opus-5-5 | high | review | review | submitReview | 80 | 5 | yes |
| fix | claude-sonnet-5-5 | high | build | fix | submitFixes | 150 | 5 | yes |
| walkthrough | claude-sonnet-5-5 | medium | walkthrough | walkthrough | submitWalkthrough | 150 | 5 | yes |
| tweaks | claude-sonnet-5-5 | medium | walkthrough | tweaks | submitTweaks | 100 | 5 | yes |
| restack | claude-sonnet-5-5 | high | build | restack | submitRestack | 150 | 5 | yes |
| merge | claude-sonnet-5-5 | medium | merge | merge | submitMerge | 60 | 5 | yes |
| ci | claude-haiku-5-5 | low | observer | ci | submitCi | 30 | 1 | no |
| compare | claude-opus-5-5 | high | observer | compare | submitComparison | 60 | 5 | no |
| choose | claude-sonnet-5-5 | low | merge | choose | submitChoice | 30 | 1 | no |

Sessions that aren't stages of an item:

| Session | Model | Effort | Settings | Prompt | Closer | Max turns | Max spend (USD) |
|---|---|---|---|---|---|---|---|
| dispatcher | claude-sonnet-5-5 | medium | observer | dispatcher | endDispatch | 30 | 1 |
| planner | claude-opus-5-5 | high | observer | plan-to-tasks | endPlanning | 60 | 5 |
| judge | claude-haiku-5-5 | low | observer | judge | (its answer) | 20 | 0.5 |
| judge, hard | claude-sonnet-5-5 | medium | observer | judge | (its answer) | 20 | 1 |
| summary | claude-haiku-5-5 | low | observer | summary | sendSummary | 10 | 0.25 |

- **Overrides.** A project note's `model` and `effort` replace these for its code stages (build, option, fix, tweaks, restack), as today (D16). A merge with conflicts (`merge_conflicts` above 0, set by the merge stage's first `wst` call) runs at effort `high` (D12).
- **Which judge.** Each criterion marked *(judge)* says `hard` if it needs the stronger one; otherwise the plain judge answers.
- **Settings files** are `settings\<name>.json`. `review` can't read the work vault (D13: the review never sees the hand-over).

## Closers

A stage ends by calling its closer. The closers are one command underneath (`wst close`): each runs the stage's **Done when**, refuses with the unmet criteria if any fail, and otherwise records what the stage reported, moves the item on by the next table, and releases what the stage held.

| Closer | Stage | Takes | Also |
|---|---|---|---|
| requestReview | build | | |
| requestOptions | build | `--question`, `--option A=…` two or three times, `--default "A: why"` | Ends the build stage on the options path instead of `requestReview`: one `createTask` per option, the item waits for them (D10) |
| submitOption | option | | |
| submitReview | review | `--findings-file {run}\findings.md` | Counts a review round. The review can't read or write the work vault (D13), so the kernel copies the file into the note's `## Review findings` and sets `findings` to the number of findings in it |
| submitFixes | fix | `--beyond-findings` if the fixes changed more than the findings asked for | |
| submitWalkthrough | walkthrough | | Records `packet_base_commit` |
| submitTweaks | tweaks | | |
| submitRestack | restack | `--code-changed true` or `false` | Counts a restack for the day |
| submitMerge | merge | | Checks sign-off, the merge and its gates, then **pushes** the merge commit (below) |
| submitCi | ci | `--state green`, `running` or `red` | |
| submitComparison | compare | `--note <path>` | |
| submitChoice | choose | `--chosen <letter>` | Files the options as chosen or not |
| endDispatch | dispatcher | | |
| endPlanning | planner | | |
| sendSummary | summary | `--text "…"` | Sends it, once |

**Any stage** may instead call `wst escalateToHuman --reason "…"` (a decision only Mason can make, or something it can't get past). The item stops there, holds no slot, and Mason is told once.

## Transitions

The kernel allows only these. Anything else is refused, with this table's line for the stage named.

| From (status / stage) | Event | To (status / stage) | Tells Mason |
|---|---|---|---|
| queued / (none) | `dispatchAgent` | active / build | |
| queued / (none), an option | `dispatchAgent` | active / option | |
| active / build | requestReview | active / review | |
| active / build | requestOptions | waiting-options / build | |
| active / option | submitOption | active / walkthrough | |
| active / review | submitReview, findings above 0 | active / fix | |
| active / review | submitReview, no findings | active / walkthrough | |
| active / fix | submitFixes | active / walkthrough | |
| active / fix | submitFixes `--beyond-findings` | active / review | |
| active / walkthrough | submitWalkthrough, an option | option-ready / walkthrough | |
| active / walkthrough | submitWalkthrough | for-you / walkthrough | "{item} is ready for you." |
| for-you / any | Mason adds unticked tweaks | for-you, then active / tweaks when dispatched | |
| active / tweaks | submitTweaks | for-you / tweaks | "{item}: your tweaks are made; ready for you again." |
| for-you / any | Mason ticks `signed_off` | for-you, then active / merge when dispatched | |
| active / merge | submitMerge (pushed) | active / ci | |
| active / ci | submitCi `--state running` | active / ci, again in 10 minutes | |
| active / ci | submitCi `--state green` | completed / ci | "{item} merged and pushed: {short_commit}." |
| active / ci | submitCi `--state red` | blocked / ci | "{item}: CI failed on {short_commit} after the push. Merges in {repo} wait for you." |
| any active / any | a moved base, seen by the dispatcher | active / restack | |
| active / restack | submitRestack `--code-changed true` | active / review (sign-off cleared) | "{item}: its restack changed its code, so it goes back through review; your sign-off is cleared." (only if it was signed off) |
| active / restack | submitRestack `--code-changed false` | the stage it was going to next (`resume_stage`) | |
| waiting-options / build | every option is option-ready | waiting-options / compare when dispatched | |
| waiting-options / compare | submitComparison | waiting-choice / compare | "{item}: choose between {n} options." |
| waiting-choice / compare | Mason ticks an option | waiting-choice / choose when dispatched | |
| waiting-choice / choose | submitChoice | active / build (`stage_state: pending`) | "{item}: you chose option {letter}; it carries on." |
| any / any | escalateToHuman, a decision | waiting-decision / same | "{item} needs a decision only you can make (its note's Decision needed)." |
| any / any | escalateToHuman, anything else; a budget runs out | blocked / same | "{item} is blocked: {reason}." |
| any / any | the guard refuses a command | unchanged | "{item}: the stream guard refused {n} command(s) ({reason})." (once per item and reason) |
| waiting-decision or blocked / any | Mason sets `status` back to `active` (or `queued`) | that | |
| any unfinished / any | Mason sets `status: rejected` or `dropped` | rejected or dropped / same | |
| any unfinished / any | an item it's built on was rejected | queued / (none), branch kept | "{item} went back to Queued: {base} was rejected. Its branch is kept as {kept}." |

- **`stage_state`** is `pending` (dispatched next), `running` (a session is on it) or `done` (its closer ran). A stage's closer sets `done`; `dispatchAgent` sets `running`.
- **An item that's for-you, waiting-decision, waiting-options, waiting-choice, option-ready or blocked holds no slot** (D14). Its closer released it.
- **Signed off with open tweaks:** the tweaks go first, then the merge.
- **Merges go in order** (D15): `dispatchAgent` refuses a merge while anything the item depends on hasn't completed.
- **A repo whose note has a problem** (`wst check repos`, `skills\check-repo-notes`) gets nothing started: `dispatchAgent` refuses with the problem, and the `Queue` view's Machine table lists it (`Status.md`'s `repo_problems`).
- **Releasing a slot.** Whenever an item stops holding its slot (any closer in the table that leaves it waiting for Mason or for options, `escalateToHuman`, `release`), its worktree must be detached: the stage detaches it as its last step, and the kernel runs `git -C {folder} checkout --detach` if it didn't (only if nothing is uncommitted there; otherwise the item is blocked with "uncommitted changes left in slot {slot}").
- **Requeue after a rejected base** (`wst requeue <item> --kept <name> --reason "…"`): the dispatcher first renames the branch to `{branch}-on-rejected-base-{yyyymmdd}`; the kernel records that name in `previous_branch`, clears `branch`, `base`, `base_commit`, `stage`, `stage_state`, `holds` and the stage budgets, and sets `status: queued`. A running stage is never interrupted: the requeue waits for its closer.
- **A restack that changes the code clears `signed_off`** (the table above), and tells Mason only if it had been ticked.

## Pushing (OQ-27)

Only the kernel pushes, in `submitMerge`, and only when all of these hold. Otherwise it refuses, and the item goes to Mason with the reason.

1. `signed_off` is ticked.
2. `HEAD` in the slot is a merge whose second parent is the item's branch tip (`git merge-base --is-ancestor {branch} HEAD`).
3. The gates recorded for the item passed on exactly that commit (`wst getGateResults --commit HEAD --passed`).
4. `git rev-list origin/{main}..HEAD` lists only the merge commit, the item's own commits and fix-up commits made by the merge stage on top. Anything else (Mason's unpushed commits, say) holds the push.
5. Mason's checkout was fast-forwarded to it, or the merge is kept on `{branch}-merged`.

Then: `git push origin <commit>:refs/heads/{main}`, never with `--force`, never a tag. A refused push (the remote moved) isn't retried: the item is blocked with git's message. The pushed commit is recorded as `pushed_commit`, the item holds the claim `merge:{repo}` until its `ci` stage is green, and the next merge in that repo waits for it.

## Budgets

`state` counts these in the item's properties and refuses past them. Claude Code's own caps (`--max-turns`, `--max-budget-usd`, from **Stages**) stop a single session.

| Budget | Property | Limit | When it runs out |
|---|---|---|---|
| Review rounds per item | `review_rounds` | 2 | blocked: "the review found problems twice; the findings are open in its note" |
| Attempts per stage (a refused closer, or a session that ended without its closer) | `attempts` | 3 | blocked: the unmet criteria |
| Turns per session | (Claude Code) | **Stages** | counts one attempt |
| Spend per session | (Claude Code) | **Stages** | counts one attempt |
| Gate runs per stage | `gate_runs` | 6 | no more are queued; blocked |
| Resumes per stage | `resumes` | 3 | blocked: "the {stage} stage stopped 3 times" |
| Resume window | `session_started` | 48 hours | an interrupted session older than this is restarted (a new attempt), not resumed: its context is too old to trust |
| Restacks per item per day | `restacks_today`, `restacks_on` | 4 | held until tomorrow; Mason is told |
| Judge send-backs per stage | `judge_sendbacks` | 1 | blocked, with the judge's reason |
| `ci` checks after a push | `ci_checks` | 12 (two hours) | blocked: "CI hasn't finished after two hours" |
| Spend per day, all streams | | none (OQ-25) | |

`attempts`, `gate_runs`, `resumes` and `judge_sendbacks` start again at 0 with each new stage.

## Priority

Levels: `1 Urgent`, `2 High`, `3 Normal`, `4 Low`, `5 Someday`. An item's `priority` empty means its project's.

The order the dispatcher picks in (D14):
1. the item's **effective priority**: its own (or its project's), raised to the highest effective priority of any unfinished item that depends on it, directly or through others (a library item inherits upwards);
2. then the project's priority;
3. then the project's `rank` (unique per project; Knotty Yoga is 1);
4. then an item already in a slot keeps it;
5. then its place in `Work items.md`;
6. then `queued`, oldest first.

The build queue uses the same levels for gate jobs (**Build queue**, below).

## Build queue

One heavy job at a time on this machine, for every session and every repo (D2). `wst gate <gates>` queues the gates; `wst gate --status` and `--list` show the queue. The gate commands themselves are in each repo note's `## Gates`.

- **Order:** a job carries its item's effective priority (Mason's own runs: `3 Normal` unless he gives `--priority`); oldest first among equals; a job moves up one level for every 2 hours it waits, never above `1 Urgent`. A running job is never stopped.
- **The lock** is system-wide and freed by Windows when its holder dies, so a job killed for low memory never leaves the queue stuck.
- **A quiet machine first.** Before a job starts, it waits until none of this runs outside the queue, and says what it's waiting for:
  - programs: `cl`, `link`, `ninja`, `knottyyoga_tests`, `honuware_test_runner`, `communityfinder_tests`, `obs_probe_tests`;
  - `node` running `ng test`, `ng build`, `ng lint`, Karma, vitest or `playwright test` (not `ng serve`);
  - any Docker container except the ones always running: `gitlab-runner`, `knotty-postgres-docker`;
  - and at least **10 GB** of memory free.
  It gives up after **3 hours** of waiting, with what was still busy.
- **One log per job**, kept 30 days, and one result line in `results.log`: time, gate, repo, branch, commit, result, counts, log path. `wst getGateResults` reads it.

## Quiet hours

Midnight to 9 AM local time: nothing is sent. 11:59 PM isn't quiet; 12:00 AM is; 9:00 AM isn't. What would have been sent is held in `Status.md`'s `held`, and the `Queue` view lists it. The first tick from 9 AM starts the summary session (`prompts\summary.md`), which sends one message for the night.

Notifications go to the desktop always, and to the phone when `notify.json` in the state folder names an ntfy topic. Each is sent once per item and reason (`notified` on the item). Stage sessions never notify; the kernel does.

## Branch names

- A work item's branch: `claude/{project_short}/{item_slug}`, where `item_slug` is the item's name in lower case with each run of characters other than `a-z`, `0-9` and `.` turned into `-`, trimmed of `-`. `Beta 12.4f` in Knotty Yoga is `claude/ky/beta-12.4f`.
- An option's branch: its own item's name, so `claude/ky/beta-11.4-option-a`.
- A merge that couldn't fast-forward Mason's checkout is kept on `{branch}-merged`.
- A branch kept from a rejected base: `{branch}-on-rejected-base-{yyyymmdd}`.
- Sessions may create, move and delete only branches starting `claude/` (`guard.md`).

## Slots and ports

Two slots, `a` and `b` (OQ-7). A slot has a long-lived worktree per repo, `C:\Users\mason\wt\{repo_short}\{slot}`. Each slot's numbers come from the repo note:

| Thing | Slot `a` (index 1) | Slot `b` (index 2) |
|---|---|---|
| Server port | `server_port` + 100 | `server_port` + 200 |
| `ng serve` port | `ng_serve_port` + 10 | `ng_serve_port` + 20 |
| Walkthrough port | `walkthrough_port` + 10 | `walkthrough_port` + 20 |
| Walkthrough database | `{database_prefix}_a` | `{database_prefix}_b` |
| Linux volumes | each of `linux_volumes` + `-a` | + `-b` |
| Listening address | `127.0.0.1` | `127.0.0.1` |

`sessions` writes the slot's `stream.json` from these before each stage (its fields: `name`, `slot`, `repo`, `project`, `item`, `branch`, `priority`, `repos`, `honuwareCoDev`, `linuxVolumes`, `cpus` 12, `server`, `env`, `ui`), so the gates and the repos' own tools pick up the slot's numbers.

An app item that depends on an unmerged `server_components` item builds against that item's branch in the same slot's honuware worktree (co-dev). The dispatcher names it in `dispatchAgent --honuware-branch`, and the build stage checks it out there.

## Folders

The tick keeps each item note in the folder its properties say, and its line in `Work items.md` in step. A crash part-way leaves a mismatch the next tick puts right.

| Status | Folder |
|---|---|
| queued | `Queued\` |
| active, waiting-options, option-ready; blocked with a branch | `Active\` |
| blocked without a branch | `Queued\` |
| for-you, waiting-decision, waiting-choice | `For you\` |
| completed, rejected, dropped, chosen, not-chosen | `Completed\{yyyy}\{MM}\`, by `completed_on` |

Comparison notes go in `For you\` while open, and to `Completed\{yyyy}\{MM}\` once chosen. Media never moves: `media\{item}\run-{n}\`, embedded by its path from the vault's top.

## The tick

Every minute from Task Scheduler, at log-on and after (`skills\register-tick`). Each run:

1. **Is there anything to do?** In code, at no token cost. Yes when any of these changed since the last tick (a fingerprint in `Status.md`): a slot is free and an item is `queued` or has `stage_state: pending`; a session's process ended; a property Mason writes (`signed_off`, `priority`, `status`, `depends_on`), a tweak line or a comparison note's tick changed; an item's `not_before` passed; a base branch moved. If none, it does only steps 3 to 5 and exits.
2. **Start the dispatcher session** (`prompts\dispatcher.md`), unless one is running or the usage limit is in force.
3. **Folders and the master list** follow the notes (**Folders**).
4. **Notifications:** sends what's due, holds in quiet hours; at the first tick from 9 AM, starts the summary session; after a restart or a gap of 30 minutes with work waiting, one "Back after a restart: resumed {n} stage(s)."
5. **Once a day:** the media clean-up (below), and run records older than 90 days removed (failures kept).

The task runs `wst tick --quiet` through `conhost.exe --headless`, so no window opens (`run_hidden.vbs` is retired). Mason's controls:
- `wst pause` and `wst resume` set `Status.md`'s `paused` (nothing new starts; running stages finish);
- `wst tick --dry-run` says what the tick and the dispatcher would do, and changes nothing (the dispatcher session runs with `--dry-run`: `dispatchAgent` and `requeue` answer what they would do without doing it).

## Usage limit

A `StopFailure` hook records a usage limit in `Status.md`'s `usage_limit_until`: the reset time in its message ("resets 3pm", "reset at 3:30 PM"), as the next such time; or an hour after, when the message has none. Until then nothing starts or resumes, and the `Queue` view says so. Whichever limit it is (five-hour or weekly), the same applies.

## Media clean-up

Once a day: an item completed (`completed_on`) 30 or more days ago loses its screenshots and recordings (`media\{item}\run-*\` files other than the walkthrough script), and each embed in its note becomes "Screenshots and recording removed on {M/d/yyyy}." The walkthrough script (`media\{item}\walkthrough.mjs`) stays. A note that's for-you or waiting is never touched. Deleting is the kernel's, never a session's.

## Run records

Each session's run folder, `%LOCALAPPDATA%\workstation_tools\runs\{yyyy-MM-dd}\{item_slug}-{stage}-{n}\`, outside the vault (the records hold code and command output, and the vault is on GitHub):

- `prompt.md`: the prompt exactly as sent;
- `command.json`: the command line, settings file, model's full ID, Claude Code's version, `HEAD` before;
- `session.jsonl`: `--output-format stream-json --verbose`, every message and tool call;
- `hooks.jsonl`: the guard's verdicts and every hook call;
- `wst.jsonl`: every `wst` command, what was passed and what came back;
- `verdicts.jsonl`: the validator's and the judge's verdicts;
- `end.json`: `HEAD` after, the exit reason, turns and spend.

Kept 90 days; a failed or blocked one is kept until Mason removes it.

## Placeholders

What `sessions` fills into a prompt. A placeholder with no value is an error, so a prompt never runs with a hole in it.

| Placeholder | From |
|---|---|
| `{item}` | the item note's name |
| `{note}` | the item note's full path |
| `{doc}`, `{phase}` | the item's `doc` and `phase` |
| `{repo}`, `{repo_folder}`, `{main}` | the repo note: name, `folder`, `main_branch` |
| `{project_short}` | the project note's `short_name` |
| `{slot}`, `{folder}` | the slot, and the item repo's worktree in it |
| `{branch}`, `{base}`, `{base_commit}` | the item's |
| `{base_now}` | the base branch's tip now (restack) |
| `{honuware_branch}`, `{honuware_folder}` | co-dev: the honuware branch and the slot's honuware worktree, or empty |
| `{gates}` | the repo note's group (`gates`), or "none: its own tests" |
| `{stack_line}` | the build stage: empty when `{base}` is `{main}`; otherwise ", which is **{base item}**'s branch: it isn't merged yet, so build on it as it is" |
| `{migrations}` | the repo note's `migrations` file |
| `{database}`, `{server_port}`, `{ng_serve_port}` | the slot's walkthrough database and ports (**Slots and ports**) |
| `{server_program}`, `{database_helper}`, `{scheduler_program}`, `{ui_folder}` | the repo note's |
| `{host}` | the repo note's `host` (`GitHub` or `GitLab`) |
| `{name}`, `{priority}` | the planner: the work item name and priority Mason gave |
| `{criterion}`, `{rule}`, `{evidence}` | the judge: the criterion's text, the rule it checks (or "none"), and the evidence files' paths |
| `{vault}` | the work vault's folder |
| `{run}` | the session's run folder |
| `{option_of}`, `{option}`, `{option_text}`, `{question}` | an option item's |
| `{options}` | the compare stage: each option's letter, item and run folder |
| `{chosen}` | the choose stage: the letter Mason ticked |
| `{merge_commit}`, `{pushed_commit}` | the ci stage's |
| `{now}` | the time, `M/d/yyyy h:mm tt` |
