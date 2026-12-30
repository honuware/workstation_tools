# CLAUDE.md

The tools for running several Claude Code sessions on this one workstation: the kernel (`wst`),
the Markdown workflow it runs, the build queue, the slots, and the checks. See README.md. The
plan is `Better using Claude for Agentic development.md` in
`C:\Users\mason\Documents\Obsidian\Dev Pipeline\Claude\` (never `.claude/plans/`).

- Everything is TypeScript run by node 22 with `--experimental-strip-types` (erasable types only,
  no build step): the kernel in `core\` (`.ts`, tested with vitest), the rest as `.mts`. Imports
  use the file's extension and `import type` for types. No new PowerShell: the owner can't read it.
  The only PowerShell left is `gate.ps1`, a one-line shim for `wst gate`, and the toast script
  `core\src\notify.ts` writes at run time.
- What is one owner's (folders, repos, library, database, names) is never written in the code: it's in
  `owner.config` (`core\src\owner.ts`), a repo note's property, or an add-on pack (`packs\`). `leaks.test.ts` fails
  when it comes back. A changed repo note or gate of `owners\first-owner` changes `testing\asItWas.json` with it.
- `wst` is `node --experimental-strip-types core\src\wst.ts`; `wst.cmd` and `wst` are its shims.
  `wst help` lists the commands.
- Tests: `wst gate tools-item` for every change: tsc and vitest in Docker, Linux only. Never run the
  Windows gate, `tools-core-win` (tsc, vitest, then the node tests outside `core`), per change: it
  runs once a night on `master` (`nightly\windows.mts`).
  By hand: `npx vitest run src/<file>.test.ts` in `core`, and
  `node --no-warnings --experimental-strip-types --test <files>` for the `.mts` tests (name the
  files or globs; node 22 doesn't take a folder). Every change ships with tests. Result-line
  parsing is tested against real gate logs in `tests\fixtures`; add a real log excerpt when
  supporting a new output format.
- Kernel tests build a scratch world (`core\src\testing\world.ts`) and never touch the real
  repos, vault, worktrees, locks or state.
- The `.sh` files run inside Linux containers and must keep LF line endings
  (`.gitattributes` enforces it).
- Generated `.cmd` scripts compare exit codes with `if not "%CODE%"=="0"`, never
  `if errorlevel 1` (ninja exits -1, which `errorlevel 1` misses).
- `workflow\` is the Markdown the kernel runs: stage prompts, the guard's rules, the section
  formats, the plugin `wst-workflow` (its agents are named `wst-workflow:<name>`; a bare name
  isn't found). The guard, `state.md` and session settings are there twice: the first owner's own, and in
  `workflow\rules\` the ones for any owner (in use when `owner.config` says `rules: general`). Change both; no
  code, prompt or rule on the new side names an owner (`leaks.test.ts`). `workflow\PORTING.md` records where each retired PowerShell function went.
- The review packet: `packet\` (ESM). The walkthrough kit takes its own repo's Playwright; the
  per-step checks are `packet\checks\*.mts`; a run's folder is `media\<item>\run-<n>`, and every
  embed is vault-relative (`![[media/<item>/run-<n>/<file>]]`). Mailpit per slot is
  `streams\slot-mail.mts`; a slot's server, scheduler and helper run in containers from its
  Linux volume through `streams\slot-server.mts` (`database`, `start`, `scheduler`, `worker`,
  `stop`, `logs`, `helper`); `database ... --sites=platform,acme` gives the slot several sites
  (`streams\slot-sites.mts`), and without it every command stays as it was. npm
  packages (axe, cspell) come from the repo under test; LayoutLens is pinned in
  `checks\python\` (third-party Python, its keyless scan only).
- `checks\` holds the checks that need no model (plan 6b, 6d): `house-rules\` (each rule names
  its CLAUDE.md line or memory note, and has a planted-example test; semgrep runs from its Docker
  image), `untested-lines\`, `docs-drift\`, `dependency-rehearsal\`, `workflow-rules\`, and the
  night checks.
- Linux instead of Windows (OQ-40, plan 6e): `dev\` is `wst dev` (your own runs of the apps in
  their build containers, through the queue at priority 1; it refuses a slot, and the guard
  refuses it in a stream). `nightly\windows.mts` is the nightly Windows run on `master` (group
  `nightly-win`, priority 5, started by the tick from 1 AM; a failure is a `2 High` work item and
  a notice in the 9 AM summary). An item's gates are the `*-item` groups, Linux only. The names,
  images and volumes live once, in `dev\apps.mts`. The containers that stay up (`mailpit-*`,
  `wst-server-*`, `wst-scheduler-*`, `wst-worker-*`, `wst-app-drive-*`) aren't heavy work to the queue (the list in
  `workflow\Workflow.md` § Build queue, read by `core\src\queue.ts`).

- `site\` is the review website: its own small server, with no npm packages (a test holds it to that) and plain pages.
  Its only JavaScript is `passkey.js`, on the two pages that ask a device for a passkey. The kernel's half is
  `core\src\review-site.ts` and `review-page.ts`; both read `site\src\protocol.ts` and `passkeys.ts`. Its tests are
  in `core\src`, where the gate runs them. The PC never trusts what the site says.

## Git

- **In the owner's own checkout of this repo:** Claude commits; the owner pushes (or asks Claude to).
- **In a slot's worktree** (`C:\Users\mason\wt\tools\<slot>`, the folder with a `stream.json`):
  Claude commits on `claude/...` branches as each step lands, rebases them onto `master` and
  reruns the gates, merges into `master` only after the owner ticks `signed_off`, and deletes a
  merged `claude/...` branch. **The kernel pushes `master` after sign-off** (OQ-27, `submitMerge`;
  several signed-off items may merge in one session and go out in one push, a merge batch, OQ-45);
  a session never pushes, never force-pushes, and touches no branch but `claude/...` (and the
  merge into `master`).
