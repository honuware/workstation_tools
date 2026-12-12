# workstation_tools

Scripts for running several Claude Code sessions on one workstation without them getting in
each other's way. The plan they come from is `Better using Claude for Agentic development.md`
in the Obsidian vault (Phases 1 to 3).

## The build queue: `wst gate` (was `gate.ps1`)

Every heavy job (a C++ build and its tests, a Linux Docker gate, an Angular test run) goes
through `wst gate`, so only one runs at a time on this machine, whichever session or repo it
comes from. The gates themselves are the tables in each repo note's `## Gates` (the work vault's
`Repos\`); the queue is `core\src\queue.ts` (plan 8.3). `gate.ps1` is now one line that runs
`wst gate` with the same words, so `.\gate.ps1 ky -Priority 4` still works.

```powershell
wst gate ky                            # knottyyoga: C++ and Angular, Windows and Linux
wst gate ky-win --filter 'ClassHelperTest.*'
wst gate hw,ky-cpp                     # honuware, then knottyyoga's C++ on both platforms
wst gate cf --priority 4               # CommunityFinder, at Low priority
wst gate --status                      # what's running, what's waiting (in run order), the last results
wst gate --list                        # every gate and group, from the repo notes
wst replay <finding>                   # a finding's replay script on a fresh database, through the queue
```

Each gate prints one result line, which also goes to `results.log`:

```
knottyyoga Windows (pinned a3fd7ef): 6356 passed
knottyyoga Linux (pinned a3fd7ef): FAILED: 1 of 6356 failed (ClassHelperTest.Basic)
knottyyoga Windows (pinned a3fd7ef): 6356 passed; knottyyoga_the_server not built (running from this build folder)
```

### What it does

- **One job at a time.** The running job's `running.json` names its process. If a job is
  killed (Claude Code stops background work when memory runs low), the next job sees the
  process is gone, sets the file aside and starts.
- **Highest priority first.** Waiting jobs run by priority: `1` Urgent, `2` High, `3` Normal
  (the default), `4` Low, `5` Someday; oldest first among equals. A running job is never
  stopped. A job moves up one level for every two hours it waits, so low-priority work still
  finishes. The priority comes from `--priority`, else the stream's `stream.json` (the work
  item's priority, set by the dispatcher), else Normal.
- **A quiet machine first.** Before a job starts, it waits until nothing heavy runs outside
  the queue (a compiler, a test program, an Angular test run, a build container) and at least
  10 GB of memory is free (`--min-free-gb`), and it says what it's waiting for. `--no-wait` refuses
  instead of waiting. It gives up after three hours.
- **Every step runs and reports.** A failing test doesn't stop the programs from being built,
  so a program that no longer compiles is never hidden. Each step prints
  `STEP <name> exit=<code>`.
- **Your running server is left alone.** If a program is running from the build folder (your
  server, say), that program isn't linked, and the result line says so.
- **12 CPUs** per build (`-j 12`, `--cpuset-cpus=0-11`), measured in the plan's 0.2.

### Gates

| Gate | Runs |
|---|---|
| `ky-win`, `cf-win` | the app's C++ on Windows: tests, then the four programs |
| `ky-linux`, `cf-linux` | the same in the app's Linux build image |
| `hw-win`, `hw-linux` | honuware: build and tests |
| `ky-ui-win` | knottyyoga Angular: Karma, lint, build |
| `ky-ui-linux` | knottyyoga Angular on Linux: Karma |
| `cf-ui-win`, `cf-ui-linux` | CommunityFinder Angular: Vitest (and build, on Windows) |
| `hwui-win`, `hwui-linux` | `@honuware/ui`: Karma, lint, build |
| `obs-win`, `obs-linux` | creator_studio's `obs_probe`: build and tests |

Groups: `ky`, `ky-cpp`, `ky-ui`, `hw`, `cf`, `hwui`, `obs`.

An item's gates are Linux only (OQ-40, plan 6e.2): `ky-item` (`ky-linux`, `ky-ui-linux`),
`cf-item`, `hw-item`, `hwui-item`; the repo notes' `gates` name them. Windows runs once a night
on `master` instead, at priority 5, one gate after another:

```powershell
node --experimental-strip-types nightly\windows.mts             # every repo, in its wt\<short>\night worktree
node --experimental-strip-types nightly\windows.mts --dry-run   # what it would run tonight
```

A night when `master` hasn't moved says so in the Night report. A failure becomes a `2 High`
work item with the compiler's errors or the failing tests and the commits since the last green
night, and a held notification for the 9 AM summary. It keeps what it last ran and last saw
green in `%LOCALAPPDATA%\workstation_tools\nightly\windows.json`. `wst gate nightly-win` runs the
same gates by hand.

### Streams

Run from inside a stream's worktree (or with `--stream <folder>`), the gates read the stream's
`stream.json`: its repo folders, its own Docker build volumes, whether the apps build
against the pinned honuware or the stream's own honuware worktree (`honuwareCoDev`; the Windows gate then reconfigures with `FETCHCONTENT_SOURCE_DIR_HONUWARE` pointing at it, only when the cache differs), and the
priority of the work item in it (`priority`). Without a
`stream.json`, they use your checkouts in `C:\Users\mason\source\repos` and the volumes the
gates have always used. The placeholders each gate's script fills in from it are listed in the repo notes' `## Gates`.

### Where things go

`%LOCALAPPDATA%\workstation_tools\queue\`: `logs\` (one per gate, kept 30 days),
`results.log`, and the queue's own state.

## Your own runs in Linux: `wst dev` (`dev\`)

The parts you run from Visual Studio today, in the app's Linux build container instead (plan
6e.4). From your own checkouts in `source\repos`, never a slot. Each prints the docker command
it runs (secrets go by name only, and anything printed has them replaced by `***`); `build`,
`db`, `test` and `helper` wait their turn in the build queue at priority 1.

```text
wst dev                                    every command, one line each
wst dev knottyyoga build                   every program, in the volume knottyyoga-linux-build-dev
wst dev knottyyoga db                      --recreate_database on your database (communityfinder: then --populate_sample_data)
wst dev knottyyoga test ClassHelperTest.*  the unit tests, filter optional
wst dev knottyyoga helper --command=...    the test helper, with what you pass
wst dev knottyyoga server                  in the background on 18080 (communityfinder: 18081); ng serve works unchanged
wst dev knottyyoga stop | logs [--follow]
wst dev honuware test [filter]
```

`--local-honuware` builds and runs against your `server_components` checkout, in a separate
volume (`<app>-linux-build-dev-local`). Secrets come from the app's
`launch_defaults.local.json`, as Visual Studio's do. `wst` is `wst.cmd` here, with a one-line
forwarder in `%APPDATA%\npm` (on your PATH); without it:
`node --experimental-strip-types C:\Users\mason\source\repos\workstation_tools\dev\dev.mts <app> <part>`.

## The work vault: `vault\`

`C:\Users\mason\Documents\Obsidian\Agent Work` (plan D11, D16): the work items, one note each
for its whole life, in `Queued\`, `Active\`, `For you\` and `Completed\<year>\<month>\`; the
master list `Work items.md`; `Queue.md`; `Project Info.md`; the completed dashboard; and a
note per project (`Projects\`) and per repo (`Repos\`), which every script reads.

```powershell
.\vault\setup_work_vault.ps1                 # makes it, or adds what's missing; never overwrites a note
.\vault\setup_work_vault.ps1 -Remote <url>   # and sets its GitHub remote
```

A new work item: a note from **Templates/Work item** in `Queued\`, with its project, repo,
plan doc (`doc`), `phase`, `depends_on`, and `hot_files`/`append_only` from its Touches line.
`priority` empty means the project's.

## Slots: `new_slot.ps1`, `checkout_item.ps1`, `release_item.ps1`, `walkthrough.ps1`

Two slots, `a` and `b` (plan D1). A slot has a long-lived worktree per repo,
`C:\Users\mason\wt\<short name>\<slot>`, with its own build tree, Linux volumes (the gates'
names ending `-a`), ports (server +100 per slot, `ng serve` and walkthrough +10) and
walkthrough database (`stream_<short>_<slot>`), all from the repo's note.

```powershell
.\new_slot.ps1 knottyyoga a          # make the slot's worktree, database, volumes, npm ci, stream.json
.\new_slot.ps1 -Check                # the repo notes checked against the repos; no two slots share anything
.\checkout_item.ps1 'Beta 13.2'      # the item's branch (claude/ky/beta-13.2) in a free slot
.\checkout_item.ps1 -Status
.\release_item.ps1 'Beta 13.2'       # out of the slot, branch kept (-DeleteBranch once merged)
.\walkthrough.ps1 -Slot C:\Users\mason\wt\ky\a -Database -Server   # blank stream_ky_a, server on 18180 (in a container)
.\walkthrough.ps1 -Slot C:\Users\mason\wt\ky\a -Stop               # its server, scheduler and Mailpit
.\merge_item.ps1 -Item 'Beta 13.2' -Prepare | -Summary <json> | -Finish
```

- An item's branch starts from `master`, or from the branch of the unmerged item it depends
  on (D15). An app item that depends on an unmerged honuware item builds against that
  branch in the same slot's `wt\hw\<slot>` (co-dev).
- `needs_migration: true` reserves the next free number for the item (under a lock, in
  `reservations.json`), freed if the item is dropped, permanent once it merges.
- A slot's programs never run on Windows (plan 6e.3): its server, scheduler and test helper
  run in the repo's build image from the slot's Linux volume (built by its Linux gate), on
  `knotty-net`, published on `127.0.0.1` at the slot's port (`streams\slot-server.mts`). Its
  Mailpit is on the same network, so the server sends to `mailpit-<slot>:1025`.
- The walkthrough database is made with `CREATE DATABASE` and `--install_schema`, never
  `--recreate_database` (which drops `knottyyoga`). Only `stream_*` databases are dropped.
- The test databases (`test_knottyyoga_windows`, `_linux`) keep their compiled-in names, so
  slots share them; the build queue runs one suite at a time, so they never collide.

## The review packet: `packet\`, `packet.ps1`

What you review a work item from (plan D3): a recording of its walkthrough, a screenshot per
step with the step's Expect lines, the gate counts, and what was done and why, all in the
item's note.

- `packet\walkthrough-kit.mjs`: what each phase's walkthrough script is written with. It
  records a video per window, with a caption box and a mouse dot drawn over the page, marks
  each Part, takes a screenshot per step tied to its Expects, and writes `walkthrough.json`.
  It won't start within 15 minutes of midnight, and fails a run that crosses it.
- `packet\record.mjs`: cuts a clip per Part from its window's video, joins them in order into
  `walkthrough.mp4` (H.264, which Obsidian plays inline), and makes `contact-sheet.jpg`
  (24 frames across the recording) for a quick look. Needs ffmpeg (`winget install
  yt-dlp.FFmpeg`).

```powershell
.\packet.ps1 -Item 'Beta 13.2' -Run          # its media\<item>\walkthrough.mjs, in its slot, into media\<item>\run-<n>
.\packet.ps1 -Item 'Beta 13.2' -Write        # the note's Walkthrough and Gates sections
.\packet.ps1 -Item 'Beta 13.2' -Tweak -Steps A2,B1     # a tweak's screens, before and after
.\packet.ps1 -Compare -Options 'A=Beta 11.4 a','B=Beta 11.4 b' -Title 'Beta 11.4: where Book goes'
```

- Each run keeps its own folder, so a tweak can show the screen before and after it.
- The media lives in the work vault's `media\` (not in git), and is deleted a month after
  sign-off (Phase 4).
- Gate results now carry the work item, branch and commit (columns 8 to 10 of `results.log`),
  so the Gates section shows the item's own counts, and says when one ran on an older commit.
- A decision only you can make (D10) gets a comparison note in `For you\`: the options'
  recordings, then a table per Part, a row per step and a column per option. You tick the one
  you want; `Queue.md` lists it until you do.

## Work items from a plan: `new_item.ps1`

Each planned phase has a **Touches** line under its heading (plan D7), which says what it can
run beside:

```
**Touches:** repos: knottyyoga, server_components · hot files: web_app.cpp (adds), create_database.cpp · migration: app · depends on: 12.4a
```

`(adds)` means it only adds to that file's list; `everything` means a sweep that runs alone;
`none` means no hot files. The `touches-line` agent writes one when a phase is planned.

```powershell
.\new_item.ps1 -Doc '<plan doc>' -Phase 12.4c -Name 'Beta 12.4c' -DryRun   # what it would make
.\new_item.ps1 -Doc '<plan doc>' -Phase 12.4c -Name 'Beta 12.4c' -Priority '2 High'
```

It makes one work item per repo in `Queued\`: a library's first (`Beta 12.4c hw`), and the
app's depending on it. A dependency on a phase that's already a work item becomes
`depends_on`; one that isn't is reported for you to check.

## The dispatcher: `dispatch\`

One short run every five minutes and at log-on (Task Scheduler): resume interrupted stages,
restack items whose base moved, fill free slots by priority, move notes, rewrite
`Queue.md`, notify, and keep the machine awake while work is active (plan D11-D15).

```powershell
.\dispatch\dispatch.ps1 -DryRun            # what it would do now
.\dispatch\dispatch.ps1 -Pause             # stop starting things (-Resume to undo)
.\dispatch\install_dispatcher.ps1          # your step: register it with Task Scheduler (-Remove)
```

- **Stages** (D13), each a new background session (`claude --bg`) in the item's slot, with
  its model and effort (D12): build (Sonnet, high), review (Opus, high; sees only the plan
  and the diff against the base), fix (only with findings), walkthrough (Sonnet, medium),
  then to you. Your tweaks (unticked lines under "Anything you'd like different?") and your
  sign-off (`signed_off`) bring it back for the tweaks or the merge. A stage marks itself
  done with `stage_state: done` in the note.
- **Priority** (D14): the item's, else its project's; on a tie the project's priority, its
  rank, the master list's order, then age. An item something depends on takes the priority
  of what needs it. Items that share a hot file (not append-only for both) don't run side by
  side. At a stage boundary, a lower-priority item gives its slot to a higher one; nothing is
  stopped mid-stage. An item waiting for you holds no slot.
- **Stacks** (D15): a moved base gets a restack, bottom up; merges go in order; a rejected
  base sends everything above it back to `Queued\` (branches kept).
- **Restarts**: a stage interrupted in the last 48 hours is resumed (`claude --resume
  <session> --bg`), an older one restarted; one that stopped three times is reported.
- **The usage limit**: a StopFailure hook records it; nothing starts or resumes until the
  reset time in its message (an hour, when the message has none).
- **Never unattended** (D8): each session's settings deny `git push`, and a guard hook
  (`dispatch\hooks\guard.ps1`) refuses, anywhere in a command (inside `bash -c`, `git -C`):
  - `git push`, deleting `master`, `reset --hard origin/`;
  - `--recreate_database`, dropping a non-`stream_*` database, and anything naming your own
    `knottyyoga` or `communityfinder` database;
  - AWS, the production hosts and the live site, `ssh`/`scp`/`sftp`;
  - live Square, and sending mail.

  Each refusal goes to `guard_blocked.jsonl` in the state folder, and the dispatcher tells
  you once per item and reason. `.\dispatch\guard_dry_run.ps1` has a real Haiku session try
  every one of them (harmlessly) and checks each was refused; run it after changing the guard.
- **Options for a choice only you can make** (D10): a build stage runs
  `.\options.ps1 -Item 'Beta 11.4' -Question 'Where Book goes' -A '...' -B '...' -Default 'A: ...'`.
  Each option becomes a work item built on the item's branch and walked through (no gates).
  Then a comparison note in `For you\` asks you. Tick one: the item's branch moves up to it,
  the others are deleted, and the item's build carries on.
- **Subagents** (D12, `agents\`): `gate-log-reader`, `hot-file-merge-check`,
  `decision-options` and `touches-line`. `.\install_agents.ps1` copies them to
  `~/.claude/agents/`; edit them here and run it again.
- **Notifications** (D4, `dispatch\Notify.psm1`): when an item is ready for you, merged or
  blocked, when a decision only you can make appears (a work item waiting on you, or a
  comparison note; once each), and after a restart. Each names the work item.
  - **Quiet hours, midnight to 9 AM:** nothing is sent. Events are held, and listed in
    `Queue.md` under "Overnight"; the first run from 9 AM sends one summary ("Overnight: 3
    ready to review, 1 decision waiting. Queue.md has them.").
  - **Where they go:** the desktop, always; your phone too once `notify.json` (in the state
    folder) names an [ntfy](https://ntfy.sh) topic:
    `{ "phone_url": "https://ntfy.sh/<a long random topic>", "phone_token": "<optional access token>" }`.
    Install the ntfy app on your phone and subscribe to the same topic. Without the file,
    nothing leaves this machine. (Claude's own phone pushes only come from a Remote Control
    session, which a script and a headless run can't be: tried 12/8.)
  - Stage sessions never notify you themselves; the dispatcher does, so the quiet hours hold.
- **Media clean-up** (D3, `clean_media.ps1`, run by the dispatcher once a day): a work item
  signed off and merged a month ago (30 days; `completed_on`) loses its screenshots and
  recordings, and its note's embeds become "Screenshots and recording removed on \<date>."
  Its walkthrough script stays. A note waiting for you is never touched.
  `.\clean_media.ps1 -DryRun` says what it would remove.
- State and logs: `%LOCALAPPDATA%\workstation_tools\dispatch\` (`logs\`, `settings\`,
  `prompts\`, `notifications.log`, `notify.json`, `held_notifications.json`,
  `decisions_notified.json`, `usage_limit.json`).

### For after a restart (your steps)

1. **Autologon** (Sysinternals): `autologon64.exe`, enter your password once; it's stored
   encrypted. The dispatcher runs at log-on, since Docker and your Claude sign-in need it.
2. **Power on after a power cut**: in the BIOS, "Restore on AC power loss" (or "AC back",
   "After power failure") set to "Power on".
3. Windows Update's **active hours** to cover the night, so it doesn't restart mid-gate.
4. **A long-lived Claude sign-in** for unattended runs: `claude setup-token`. An ordinary
   sign-in lapses after a few weeks, and the dispatcher's sessions would stop with it.
5. **Phone notifications** (optional): the ntfy app, and `notify.json` (above). Then a
   Do Not Disturb or Focus schedule for it, midnight to 9 AM, as a second layer.

## The kernel: `wst` (`core\`)

Plan Phase 7 (D17): *Markdown decides and does; code only refuses and counts.* The kernel reads
`workflow\` (`Workflow.md`'s tables, `state.md`, `guard.md`, each prompt's **Done when**) and the
work vault, and keeps no state of its own: one lock file (`%LOCALAPPDATA%\workstation_tools\wst.lock`),
every note written through a temporary file and a rename, a property at a time.

```text
wst                                   every command, closer, check and hook
wst listTasks | getTaskStatus <item>  read-only, no lock
wst dispatchAgent <item> [--dry-run]  claims a slot and hot files, names the branch, starts the stage's run folder
wst requestReview                     a closer: runs the stage's Done when; refuses with what's unmet, or moves the item on
wst check <name> [--flags]            the checks the Done when lines run
wst hook guard | stop | stop-failure  the plugin's hooks (workflow\hooks\hooks.json), reading the hook input on stdin
wst tick                              once a minute (Task Scheduler): folders and Work items.md, ended sessions, a
                                      dispatcher only when something changed, explore runs, night checks, open
                                      batches, the 9 AM summary, media clean-up (plan 8.2)
wst gate | replay | holdQueue         the build queue (plan 8.3, above)
wst sendBatch | batchAnswer           one-question requests through the Message Batches API, paid with the credit (8.5)
```

Running (Phase 8): `core\src\sessions.ts` starts every `claude -p` session with the stage's model,
effort, settings and the workflow plugin, `--setting-sources local` and no MCP servers, its output
in the run folder, and resumes it after a restart. No session's environment holds the credit
key (D18): every session runs with `ANTHROPIC_API_KEY` removed, and a **credit** session's claude
asks `wst creditKey` for it (Claude Code's `apiKeyHelper`), which reads `%USERPROFILE%\.wst\credit_key`.
So nothing a session starts inherits the key, and it is never recorded.
`core\src\credit.ts` keeps the month's spend by share in `Status.md` (catch-up pacing, the
step-down, the last seven days); `core\src\notify.ts` sends once per item and reason, holds
everything but security findings in quiet hours, and sends the 9 AM summary.

Exit codes: 0 done, 1 refused (the reason on stderr), 2 not a command, 3 the night cap held a
finding. It runs from its TypeScript source (`node --experimental-strip-types core\src\wst.ts`;
`wst.cmd` for PowerShell and cmd, `wst` for Git Bash), so there is no build step: `tsc` only
checks types. Its tests are vitest, in gates `tools-core-win` and `tools-core-linux`
(`wst gate tools-core`); each makes a scratch vault, repo and bare remote in the temp folder.
`core\scripts\stop-hook-live.ts` is Done when C4 by hand: real Haiku sessions under the hooks,
a few cents each run.

## Tests

```powershell
.\tests\run_tests.ps1     # Pester and the node tests
wst gate tools-core       # the kernel's vitest suite, Windows and Linux
```

They use the Pester that ships with Windows PowerShell (3.4), so nothing needs installing; the walkthrough kit's own tests (`node --test packet\tests`) run as part of them, including a real two-window recording when Playwright and ffmpeg are on the machine. The
queue's tests (`core\src\queue.test.ts`) start real `wst gate` processes against a private state
folder, so they never touch the real queue. The result-line tests (`core\src\gatelog.test.ts`)
read excerpts of real gate logs in `tests\fixtures`.
