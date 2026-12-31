# workstation_tools

The tools for running several Claude Code sessions on one workstation without them getting in
each other's way, and for letting work items run on their own: the kernel `wst`, the Markdown
workflow it runs (`workflow\`), the build queue, the slots, and the checks. The plan they come
from is `Better using Claude for Agentic development.md` in the Dev Pipeline Obsidian vault.

Everything is TypeScript run by node 22 (`--experimental-strip-types`, no build step). The one
PowerShell file left is `gate.ps1`, a one-line shim for `wst gate`.

## The build queue: `wst gate`

Every heavy job (a C++ build and its tests, a Linux Docker gate, an Angular test run) goes
through `wst gate`, so only one runs at a time on this machine, whichever session or repo it
comes from. The gates themselves are the tables in each repo note's `## Gates` (the work vault's
`Repos\`); the queue is `core\src\queue.ts` (plan 8.3). `.\gate.ps1 ky -Priority 4` still works.

```powershell
wst gate ky                            # knottyyoga: C++ and Angular, Windows and Linux
wst gate ky-win --filter 'ClassHelperTest.*'
wst gate hw,ky-cpp                     # honuware, then knottyyoga's C++ on both platforms
wst gate cf --priority 4               # CommunityFinder, at Low priority
wst gate --status                      # what's running, what's waiting (in run order), the last results
wst gate --list                        # every gate and group, from the repo notes
wst replay <finding>                   # a finding's replay script on a fresh database, through the queue
wst fetchPlatformRequests              # feature requests you approved on the platform site, each filed as a Finding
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
  item's priority), else Normal.
- **A quiet machine first.** Before a job starts, it waits until nothing heavy runs outside
  the queue (a compiler, a test program, an Angular test run, a build container) and at least
  10 GB of memory is free (`--min-free-gb`), and it says what it's waiting for. `--no-wait` refuses
  instead of waiting. It gives up after three hours.
- **Every step runs and reports.** A failing test doesn't stop the programs from being built,
  so a program that no longer compiles is never hidden. Each step prints
  `STEP <name> exit=<code>`.
- **Your running server is left alone.** If a program is running from the build folder (your
  server, say), that program isn't linked, and the result line says so.
- **As many CPUs** per build as owner.config's `machine.cpus_per_build` (12 here: `-j 12`, `--cpuset-cpus=0-11`,
  measured in the plan's 0.2).

### Gates

| Gate | Runs |
|---|---|
| `ky-win`, `cf-win` | the app's C++ on Windows: tests, then the four programs |
| `ky-linux`, `cf-linux` | the same in the app's Linux build image |
| `hw-win`, `hw-linux` | honuware: build and tests |
| `ky-ui-win` | knottyyoga Angular: Karma, lint, build |
| `ky-ui-linux` | knottyyoga Angular on Linux: Karma, and the UI's tools tests with the server's source beside them |
| `cf-ui-win`, `cf-ui-linux` | CommunityFinder Angular: Vitest (and build, on Windows) |
| `hwui-win`, `hwui-linux` | `@honuware/ui`: Karma, lint, build |
| `obs-win`, `obs-linux` | creator_studio's `obs_probe`: build and tests |
| `cs-app-linux`, `cs-win` | creator_studio's desktop app: build and tests |
| `cs-server-linux` | its demo server: tests, then the three programs |
| `cs-ui-linux` | its demo site: Vitest and build |
| `tools-core-win`, `tools-core-linux` | this repo: tsc and vitest (and, on Windows, the node tests outside `core`) |

Groups: `ky`, `ky-cpp`, `ky-ui`, `hw`, `cf`, `hwui`, `obs`, `tools-core`.

An item's gates are Linux only (OQ-40, plan 6e.2): `ky-item` (`ky-linux`, `ky-ui-linux`),
`cf-item`, `hw-item`, `hwui-item`, `cs-item`, `tools-item`; the repo notes' `gates` name them. Windows runs
once a night on `master` instead, at priority 5, one gate after another: the tick starts
`nightly\windows.mts` from 1 AM.

```powershell
node --experimental-strip-types nightly\windows.mts             # by hand: every repo, in its wt\<short>\night worktree
node --experimental-strip-types nightly\windows.mts --dry-run   # what it would run tonight
```

A night when `master` hasn't moved says so in the Night report. A failure becomes a `2 High`
work item with the compiler's errors or the failing tests and the commits since the last green
night, and a notice for the 9 AM summary. It keeps what it last ran and last saw green in
`%LOCALAPPDATA%\workstation_tools\nightly\windows.json`. `wst gate nightly-win` runs the same
gates by hand.

### Streams

Run from inside a stream's worktree (or with `--stream <folder>`), the gates read the stream's
`stream.json`: its repo folders, its own Docker build volumes, whether the apps build
against the pinned honuware or the stream's own honuware worktree (`honuwareCoDev`; the Windows
gate then reconfigures with `FETCHCONTENT_SOURCE_DIR_HONUWARE` pointing at it, only when the
cache differs), and the priority of the work item in it (`priority`). Without a `stream.json`,
they use your checkouts in `C:\Users\mason\source\repos`. The placeholders each gate's script
fills in from it are listed in the repo notes' `## Gates`.

### Where things go

`%LOCALAPPDATA%\workstation_tools\queue\`: `logs\` (one per gate, kept 30 days),
`results.log`, and the queue's own state.

## Your own runs in Linux: `wst dev` (`dev\`)

The parts you run from Visual Studio, in the app's Linux build container instead (plan
6e.4). From your own checkouts in `source\repos`, never a slot. Each prints the docker command
it runs (secrets go by name only, and anything printed has them replaced by `***`); `build`,
`db`, `test` and `helper` wait their turn in the build queue at priority 1.

```text
wst dev                                    every command, one line each
wst dev knottyyoga build                   every program, in the volume knottyyoga-linux-build-dev
wst dev knottyyoga db                      --recreate_database on your database, then Square's test keys (communityfinder: then --populate_sample_data)
wst dev knottyyoga test ClassHelperTest.*  the unit tests, filter optional
wst dev knottyyoga helper --command=...    the test helper, with what you pass
wst dev knottyyoga server                  in the background on 18080 (communityfinder: 18081); ng serve works unchanged
wst dev knottyyoga stop | logs [--follow]
wst dev honuware test [filter]
```

`--local-honuware` builds and runs against your `server_components` checkout, in a separate
volume (`<app>-linux-build-dev-local`). Secrets come from the app's
`launch_defaults.local.json`, as Visual Studio's do. `wst` is `wst.cmd` here, with a one-line
forwarder in `%APPDATA%\npm` (on your PATH).

## owner.config

What is about you and your machine is in one file, `owner.config` in the state folder
(`%LOCALAPPDATA%\workstation_tools`, or where `WORKSTATION_TOOLS_STATE` says). It's JSON, read by
`core\src\owner.ts`. Nothing runs without it: a setting that's missing or wrong, a folder that isn't there,
or a pack or repo that is none, stops the command with the setting's name and the file's path, and no value
is ever taken from somebody else's.

| Setting | What it is |
|---|---|
| `name` | your name |
| `folders.work_vault` | the vault with the work items and the repo notes |
| `folders.repos` | the folder your own checkouts are in |
| `folders.worktrees` | the folder the slots' worktrees are made in |
| `folders.vaults` | the folder all your vaults are in, when there's more than the work vault: the sessions that may write in no vault are kept out of all of it |
| `machine.cpus_per_build` | the processors one build or gate may use (a change reaches a slot at its next stage) |
| `machine.aws_session_plugin` | only with cloud hosts: where the AWS Session Manager plugin is |
| `test_database` | only when gates share a Postgres that's always running: its `network`, `container`, `host` and `image` |
| `slot_env` | what every slot's programs get in their environment (`{database}` is the slot's own) |
| `cloud_repos` | the repos a new cloud host gets a slot for |
| `packs` | the add-on packs that are on (below) |
| `rules` | `general`: the guard, `state.md` and session settings for any owner (`workflow\rules`). Without it, the first owner's own (`workflow\guard.md`, `state.md`, `settings\`) |
| `never_touch` | what no session may touch (below); needed with `rules: general` |

`wst config` prints every setting, its value and where it came from, and what each repo note says for the kernel.

**What is about a repo** is in its note in the work vault: its own commands (`setup`, `make_database`, `start`,
`stop`, `server_log`, `test_helper`, `build_app`), which a session runs in its slot; its Docker volumes
(`volume_names`); and, for a library, `library: true`, `used_by`, and how an app builds on a branch of it that isn't
merged yet (`core\src\libraries.ts` says what each of the six properties is).

**To start as a new owner:** copy `owners\example\owner.config` to the state folder and put your folders in it (make the ones that aren't there yet); copy
`vault\template` to `folders.work_vault`; then copy its made-up project and repo notes (`Projects\Corner shop.md`,
`Repos\corner_shop.md`) for your own, delete the made-up ones, and run `wst check repos`.

**What no session may touch** is yours to say, in `never_touch`. It has seven lists. All of them must be there, `[]`
for one you have nothing for; `owners\example\owner.config` has an entry in each.

| List | An entry | What is refused |
|---|---|---|
| `addresses` | `https://shop.example` | that site and every name under it, as a web address |
| | `203.0.113.7`, `smtp.shop.example` | a command with that text in it: the live server, its database, live payments, the mail host |
| `databases` | `corner_shop` | connecting to your own database |
| `aws_profiles` | `corner-shop-live` | using that profile, here and by the kernel |
| `files` | the whole path | reading the file, or naming it in a command |
| `secret_keys` | `payment_token` | a test helper setting it |
| `secret_variables` | `SHOP_MAIL_PASSWORD` | giving it any value but one that starts `scratch-` |
| `breakit_words` | `sk_live_` | writing it in a break-it or explore session |

The guard fills them into `workflow\rules\guard.md`, and each session's settings are made from your folders and `files`
when it starts. **With no list, a list missing, or a file that can't be read, the guard refuses every command.**

**Before you let a session run:** say in each repo note whether it has a production (`production: true` or `false`), then
run `wst checkSetup`. It says what isn't finished, and set-up isn't while a repo has a production and `addresses` is
empty, or while `rules` isn't `general`: the first owner's settings name folders of their machine, so on yours they
protect nothing. `wst useRules general` turns the rules on once the rest is right, and `wst useRules original` goes
back. A session can run neither.

**Packs** are what fits one owner's product and nobody else's. Each is a folder in `packs\` whose `pack.json` names
its files, which stay where they are. All are off unless `packs` names them, and a program of one that's off says so
and stops: `honuware` (servers, databases and builds of an app on that framework), `studio-checks` (the checks written
for one studio product), `platform-requests` (feature requests from a live site).

**`owners\first-owner`** is the first owner's own configuration: `owner.config` and copies of the repo, project and
host notes. `wst adoptOwner --from owners\first-owner` puts it in use on a machine that ran the version before
`owner.config`: it adds to each repo note the properties it lacks or has with no value, and writes `owner.config` if there is none, or adds
`never_touch` and `folders.vaults` to one without them. It changes nothing that's there (`--dry-run` says what it would
do), and doesn't switch the rules: `The new guard and settings.md`, in the same folder, compares the two and has the steps.

**Going back.** To the version that has `owner.config` but no `rules`: take `rules`, `never_touch` and `folders.vaults`
out of it first, as that version stops at a setting it doesn't know. To the one before `owner.config`, nothing but
checking that version out: it reads the same notes and state
files, ignores the new properties and `owner.config`, and has its old values in its code.

## The work vault

`folders.work_vault` (plan D11, D16): the work items, one note each
for its whole life, in `Queued\`, `Active\`, `For you\` and `Completed\<year>\<month>\<day>\`; the
master list `Work items.md`; `Status.md` (the kernel's own state); `Project Info.md`; a note
per project (`Projects\`) and per repo (`Repos\`); and the views in `views\`:

- `For you.base`: what waits for you, oldest first: packets to review, decisions, choices, blocked items.
- `Queue.base`: what's running, what waits and why, everything, and the machine (paused, the usage limit, the repo notes' problems, what's held overnight).
- `Completed.base`: finished items and decisions, newest first.
- `Findings.base`: what break it and explore found, and what became of each.

`vault\template\` is a vault to start from, with one made-up project and repo. Work items come from a plan doc's phase: `wst createTask` (the plan-to-tasks
prompt reads the phase's **Touches** line, plan D7), from `workflow\templates\Work item.md`.
`wst check repos` checks the repo notes against the repos, and that no two slots share a port,
database or volume; the tick keeps its answer in `Status.md`.

## Slots

Two slots, `a` and `b` (plan D1), and `c` for the repos whose note says `slots: 3`. A slot has a long-lived worktree,
`C:\Users\mason\wt\<short name>\<slot>`, with its own build tree, Linux volumes (the gates'
names ending `-a`), ports (server +100 per slot, `ng serve` and walkthrough +10) and
walkthrough database (`stream_<short>_<slot>`), all from the repo's note.

- The kernel claims a slot when it dispatches an item's stage (`wst dispatchAgent`), and makes
  its worktree the first time. The `new-slot` skill sets one up ahead of time.
- An item's branch starts from `master`, or from the branch of the unmerged item it depends
  on (D15). An app item that depends on an unmerged honuware item builds against that
  branch in the same slot's `wt\hw\<slot>` (co-dev).
- A slot's programs never run on Windows (plan 6e.3): its server, scheduler and test helper
  run in the repo's build image from the slot's Linux volume (built by its Linux gate), on
  `knotty-net`, published on `127.0.0.1` at the slot's port, and its Mailpit on the same
  network:
  ```powershell
  node --experimental-strip-types streams\slot-server.mts database C:\Users\mason\wt\ky\a   # a blank stream_ky_a
  node --experimental-strip-types streams\slot-server.mts start C:\Users\mason\wt\ky\a      # its Mailpit and server on 18180
  node --experimental-strip-types streams\slot-server.mts stop C:\Users\mason\wt\ky\a       # its server, scheduler and Mailpit
  ```
- `database` also gives the studio the slot's own address, `http://localhost:<the slot's ng serve port>`, so a link in
  one of its emails opens the slot. A repo with no `ng_serve_port` gets its server's port instead. The schema's own
  address for Knotty Yoga is the live site's.
- The walkthrough database is made with `CREATE DATABASE` and `--install_schema`, never
  `--recreate_database` (which drops `knottyyoga`). Only `stream_*` databases are dropped.
- **Several sites on one server** (multi-tenant plan, Phase 9): a Knotty Yoga slot can run a platform site and
  client sites, each with its own database, once its honuware has site addresses (that plan's Phase 8):
  ```powershell
  node --experimental-strip-types streams\slot-server.mts database C:\Users\mason\wt\ky\a "--sites=platform,acme,birch"
  node --experimental-strip-types streams\slot-server.mts helper C:\Users\mason\wt\ky\a --site=acme <arguments>
  node --experimental-strip-types streams\slot-server.mts worker C:\Users\mason\wt\ky\a    # the app's site worker, on a made-up AWS
  ```
  A site is lower-case letters and digits (`acme`), or `acme=Acme Yoga` to give the studio a name. Its database is
  `stream_ky_a_acme`, its mail goes to the slot's Mailpit, and it opens at `http://acme.localhost:<the slot's
  ng serve port>`. The slot remembers its sites in `stream-sites.json`, kept out of git, so `start` and `scheduler`
  need nothing more; `database` without `--sites` goes back to one site and removes the others' databases.
  A site the worker adds needs a `stream_*` database too: PostgreSQL refuses any other in the slot's list of sites
  (a check constraint), so the app has to start the name with `HONUWARE_SITE_DATABASE_PREFIX` when it's set. A replay and the night checks always run on one site.

## The review packet: `packet\`

What you review a work item from (plan D3): a recording of its walkthrough, a screenshot per
step with the step's Expect lines, the gate counts, and what was done and why, all in the
item's note, written by the walkthrough stage (`workflow\prompts\walkthrough.md`).

- `packet\walkthrough-kit.mjs`: what each phase's walkthrough script is written with. It
  records a video per window, with a caption box and a mouse dot drawn over the page, marks
  each Part, takes a screenshot per step tied to its Expects, and writes `walkthrough.json`.
  It won't start within 15 minutes of midnight, and fails a run that crosses it.
  When the machine's network changes under the browser (another slot's containers starting), it opens
  the page again, its checks load theirs again, and a run that still lost a request fails: run it again.
- `packet\record.mjs`: cuts a clip per Part from its window's video, joins them in order into
  `walkthrough.mp4` (H.264, which Obsidian plays inline), and makes `contact-sheet.jpg`
  (24 frames across the recording). Needs ffmpeg (`winget install yt-dlp.FFmpeg`).
- The media lives in the work vault's `media\` (not in git), and the tick deletes it a month
  after sign-off; each embed then says so.

## The kernel: `wst` (`core\`)

Plan Phase 7 (D17): *Markdown decides and does; code only refuses and counts.* The kernel reads
`workflow\` (`Workflow.md`'s tables, `state.md`, `guard.md`, each prompt's **Done when**) and the
work vault, and keeps no state of its own: one lock file (`%LOCALAPPDATA%\workstation_tools\wst.lock`),
every note written through a temporary file and a rename, a property at a time.

It has two halves: the orchestrator (`core\src\calls.ts`, `claims.ts`) decides what starts and keeps the notes, and a
worker (`core\src\worker.ts`, this PC) prepares the slot and runs the session. `workflow\Workflow.md` § The six calls has
what they say to each other. The setting `six_calls` there says which items start that way: 0, as it is now, is none, and
`dispatchAgent` does both. To try one item, set it to 1 and add `six_calls: true` to the item's note; 0 goes back at any time.

```text
wst help                              every command, closer, check and hook
wst listTasks | getTaskStatus <item>  read-only, no lock
wst dispatchAgent <item> [--dry-run]  claims a slot and hot files, names the branch, starts the stage's run folder
wst claims                            the workers of the six calls, and the claims that hold (Workflow.md § The six calls)
wst requestReview                     a closer: runs the stage's Done when; refuses with what's unmet, or moves the item on
wst check <name> [--flags]            the checks the Done when lines run (wst check repos: the repo notes)
wst hook guard | stop | stop-failure  the plugin's hooks (workflow\hooks\hooks.json), reading the hook input on stdin
wst tick [--dry-run]                  once a minute (Task Scheduler): see below
wst pause | resume                    stop starting anything new, and carry on
wst gate | replay | holdQueue         the build queue (above)
wst sendBatch | batchAnswer           one-question requests through the Message Batches API, paid with the credit (8.5)
```

**The tick** (`core\src\tick.ts`, plan 8.2): at no token cost it keeps the folders and
`Work items.md` in step with the notes, checks the repo notes, and starts the dispatcher session
only when something changed (a slot free for a waiting item, a session ended, your sign-off or
tweaks, a base that moved). It also sends due notifications, starts the 9 AM summary, makes the
night's explore item, queues the night checks and the nightly Windows run, and once a day clears
old media and run records. `wst tick --dry-run` runs the dispatcher on a copy of the vault and
says what it would start, refuse and record; with `WST_NO_START=1` it starts no session at all.

**Sessions** (`core\src\sessions.ts`): every stage is a `claude -p` session with the stage's
model, effort and settings, the workflow plugin (`--plugin-dir workflow`), `--setting-sources
local` and no MCP servers, its whole record in its run folder
(`%LOCALAPPDATA%\workstation_tools\runs\<date>\<item>-<stage>-<n>\`); it's resumed after a
restart. The guard (`workflow\guard.md`, run by the plugin's hook) refuses pushes, your own
databases, production, live Square and sending mail, anywhere in a command. Subagents are the
plugin's: `wst-workflow:gate-log-reader`, `hot-file-merge-check`, `decision-options`,
`touches-line`.

**The credit** (D18): no session's environment holds the credit key; a credit session's claude
asks `wst creditKey` for it (Claude Code's `apiKeyHelper`), which reads
`%USERPROFILE%\.wst\credit_key`, so nothing a session starts inherits the key, and it's never
recorded. `core\src\credit.ts` keeps the month's spend by share in `Status.md`. A session that
pays with your plan signs in with `%USERPROFILE%\.wst\claude_token` when it's there (below), as
`CLAUDE_CODE_OAUTH_TOKEN`; the guard refuses a session that reads the file or the variable.

**Notifications** (`core\src\notify.ts`): when an item is ready for you, merged or blocked,
when a decision only you can make appears, and after a restart; once per item and reason. Midnight
to 9 AM nothing is sent but security findings and the message after a sign-off on the review website:
the rest is held, and the 9 AM summary counts it. They go to the desktop, and to your phone once `%LOCALAPPDATA%\workstation_tools\notify.json`
names an [ntfy](https://ntfy.sh) topic:
`{ "phone_url": "https://ntfy.sh/<a long random topic>", "phone_token": "<optional access token>" }`.

**The review website** (`site\`, `core\src\review-site.ts`): finished items, read and answered from a phone. It's a
second way to edit the same notes, on a small server of its own; this PC sends it what waits for you and collects
your comments, ticks and sign-offs once a minute, checking each one again before it goes into the note. A sign-off there also needs a passkey: your
device asks for your fingerprint, face or PIN, and this PC checks what it signed. The site has no npm packages:
TypeScript on node 22, SQLite, and Caddy for HTTPS. `site\SETUP.md` has your steps for the domain, the instance, the
bucket, the GitHub sign-in and the passkeys. With none set up, nothing here changes. The rules are in
`workflow\Workflow.md` § The review website.

```powershell
wst saveReviewSite https://honuware.dev                    # makes this PC's token, and prints the hash the site gets
wst reviewPeople add <login> --id <GitHub's number>        # who may sign in; the list is only on this PC
wst reviewPasskeys confirm <code>                          # a device that may sign off there (remove <code> stops one)
wst reviewSite                                             # collect and send now, instead of at the next tick
node --experimental-strip-types core\scripts\review-local.ts   # the site here, with made-up items
```

**A repo that moves to another address** (`core\src\move-repo.ts`): `wst moveRepo` changes the repo note and its copy
in `owners\<owner>\Repos` at once. The steps around it are in `workflow\Workflow.md` § Moving a repo to another address.

Exit codes: 0 done, 1 refused (the reason on stderr), 2 not a command, 3 the night cap held a
finding. `wst.cmd` is the shim for PowerShell and cmd, `wst` for Git Bash.

### Turning it on (your steps)

The `register-tick` skill registers the tick with Task Scheduler (task `workstation_tools tick`,
every minute and at log-on, no window) and checks the machine. Your part, all in a **normal
(not admin) console**: sign-ins and the token are saved for the account that runs them, and an
admin console can save them where the tick never looks. (`autologon64.exe` asks for admin rights
itself.)

1. **Autologon** (Sysinternals): `autologon64.exe`, enter your password once; it's stored
   encrypted. The tick runs at log-on, since Docker and your Claude sign-in need it.
2. **Power on after a power cut**: in the BIOS, "Restore on AC power loss" (or "AC back",
   "After power failure") set to "Power on".
3. Windows Update's **active hours** to cover the night, so it doesn't restart mid-gate.
   **Claude Code's own updates are off** (12/15): `DISABLE_AUTOUPDATER` in `~\.claude\settings.json`, and
   in every session the kernel starts. Run `claude update` in the morning, with nothing running: the
   safety scenarios (about 35 minutes) hold every new stage until they pass on the new version.
4. **A long-lived Claude sign-in** for unattended runs: `claude setup-token`. An ordinary
   sign-in lapses after a few weeks, and the stages would stop with it. Save the token it prints
   (never paste it into a chat) with `wst saveClaudeToken`, then paste it when asked: nothing shows,
   and anything that isn't a token is refused. Or paste it into a file and run
   `wst saveClaudeToken <file>`, which deletes the file once it's saved. The token lasts a year;
   do this again then.
5. **Phone notifications** (optional): the ntfy app, and `notify.json` (above).

## Tests

```powershell
wst gate tools-item       # tsc and vitest on Linux, for every change; Windows, and the node tests there, run once a night
```

The kernel's tests (`core\src\*.test.ts`) make a scratch vault, repo and bare remote in the
temp folder; the queue's start real `wst gate` processes against a private state folder, so
they never touch the real queue; the result-line tests read excerpts of real gate logs in
`tests\fixtures`. The other tests are `node --test` files beside their code
(`packet\tests`, `checks\*\tests`, `nightly\tests`, `streams\tests`, `dev\tests`), including a
real two-window recording when Playwright and ffmpeg are on the machine.
The review website's tests are the kernel's too (`core\src\site.test.ts`, `review-*.test.ts`), so the gate runs them.
`core\src\first-owner.test.ts` holds the first owner's gates, slots, folders and briefs to what they were before
`owner.config` (`testing\asItWas.json`), and `leaks.test.ts` fails when one of their names comes back into the code.
`core\scripts\stop-hook-live.ts` checks the hooks with real Haiku sessions, a few cents a run.
