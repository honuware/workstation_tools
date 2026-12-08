# workstation_tools

Scripts for running several Claude Code sessions on one workstation without them getting in
each other's way. The plan they come from is `Better using Claude for Agentic development.md`
in the Obsidian vault (Phase 1).

## The build queue: `gate.ps1`

Every heavy job (a C++ build and its tests, a Linux Docker gate, an Angular test run) goes
through `gate.ps1`, so only one runs at a time on this machine, whichever session or repo it
comes from.

```powershell
.\gate.ps1 ky                          # knottyyoga: C++ and Angular, Windows and Linux
.\gate.ps1 ky-win -Filter 'ClassHelperTest.*'
.\gate.ps1 hw,ky-cpp                   # honuware, then knottyyoga's C++ on both platforms
.\gate.ps1 cf -Priority 4              # CommunityFinder, at Low priority
.\gate.ps1 -Status                     # what's running, what's waiting (in run order), the last results
.\gate.ps1 -List                       # every gate and group
```

Each gate prints one result line, which also goes to `results.log`:

```
knottyyoga Windows (pinned a3fd7ef): 6356 passed
knottyyoga Linux (pinned a3fd7ef): FAILED: 1 of 6356 failed (ClassHelperTest.Basic)
knottyyoga Windows (pinned a3fd7ef): 6356 passed; knottyyoga_the_server not built (running from this build folder)
```

### What it does

- **One job at a time.** A system-wide lock. If a job is killed (Claude Code stops background
  work when memory runs low), Windows releases its lock and the next job starts.
- **Highest priority first.** Waiting jobs run by priority: `1` Urgent, `2` High, `3` Normal
  (the default), `4` Low, `5` Someday; oldest first among equals. A running job is never
  stopped. A job moves up one level for every two hours it waits, so low-priority work still
  finishes. The priority comes from `-Priority`, else the stream's `stream.json` (the work
  item's priority, set by the dispatcher), else Normal.
- **A quiet machine first.** Before a job starts, it waits until nothing heavy runs outside
  the queue (a compiler, a test program, an Angular test run, a build container) and at least
  10 GB of memory is free (`-MinFreeGB`), and it says what it's waiting for. `-NoWait` refuses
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

### Streams

Run from inside a stream's worktree (or with `-Stream <folder>`), the gates read the stream's
`stream.json`: its repo folders, its own Docker build volumes, whether the apps build
against the pinned honuware or the stream's own honuware worktree (`honuwareCoDev`), and the
priority of the work item in it (`priority`). Without a
`stream.json`, they use your checkouts in `C:\Users\mason\source\repos` and the volumes the
gates have always used. The fields are listed at the top of `queue\GateJobs.psm1`.

### Where things go

`%LOCALAPPDATA%\workstation_tools\queue\`: `logs\` (one per gate, kept 30 days),
`results.log`, and the queue's own state.

## Tests

```powershell
.\tests\run_tests.ps1
```

They use the Pester that ships with Windows PowerShell (3.4), so nothing needs installing. The
queue's ordering tests start real PowerShell processes against a private lock, so they never
touch the real queue. The result-line tests read excerpts of real gate logs in
`tests\fixtures`.
