# CLAUDE.md

Scripts for running several Claude Code sessions on this one workstation. See README.md. The
plan is `Better using Claude for Agentic development.md` in
`C:\Users\mason\Documents\Obsidian\Knotty Yoga\Claude\` (never `.claude/plans/`).

- Windows PowerShell 5.1 only (no `pwsh` on this machine): no `??`, `?.`, ternaries or `&&`.
- Tests: `.\tests\run_tests.ps1` (Pester 3.4, built in: `Should Be`, `Should Match`,
  `Should Throw`). Every change ships with tests. Result-line parsing is tested against real
  gate logs in `tests\fixtures`; add a real log excerpt when supporting a new output format.
- The `.sh` files run inside Linux containers and must keep LF line endings
  (`.gitattributes` enforces it).
- Function names use approved PowerShell verbs (`Get-Verb`); `Import-Module` warns otherwise.
- Don't name a variable after a parameter in another case (`$now` vs `$Now`): PowerShell
  variables are case-insensitive, and assigning converts to the parameter's type.
- Generated `.cmd` scripts compare exit codes with `if not "%CODE%"=="0"`, never
  `if errorlevel 1` (ninja exits -1, which `errorlevel 1` misses).
- A script with any non-ASCII character (`·`, `—`) is saved as UTF-8 **with** a byte-order
  mark: PowerShell 5.1 reads one without as ANSI, and the text comes out garbled
  (`tests\Hygiene.Tests.ps1` checks).
- Functions return plain output, never `, $array`: callers wrap with `@(...)`, which nests a
  comma-returned array. Index a command's result as `@(cmd)[0]`, never `(cmd)[0]`, which
  takes the first character of a single string.
- Under `$ErrorActionPreference = 'Stop'`, git writing to stderr throws even with `2>$null`.
  A git call that may fail sets `'Continue'` locally (`Test-BranchExists`, `Invoke-GitQuiet`).
- `Invoke-Git <folder> <args>` has no param block on purpose: with one, PowerShell takes git's
  flags as its own parameters (`-D` as `-Debug`, `-f` as `-Folder`).
- Never put `"$name: ..."` in a string: `$name:` reads as a drive. Write `"${name}: ..."`.
- The work vault, slots and dispatcher: `streams\` (notes, vault, slots, stacks,
  walkthrough), `dispatch\` (the planner is pure: `Plan.psm1`, tested on plain objects).
  Tests that touch git build a scratch world (`tests\helpers\ScratchWorld.ps1`) and never the
  real repos, vault, worktrees, locks or state.
- The review packet: `packet\` is Node (ESM, no dependencies: a walkthrough script passes in
  its own repo's Playwright), tested with `node --test packet\tests`, which
  `tests\Packet.Tests.ps1` runs. `streams\Packet.psm1` writes the note's sections; a run's
  folder is `media\<item>\run-<n>`, and every embed is vault-relative
  (`![[media/<item>/run-<n>/<file>]]`).
- New tooling is TypeScript, `.mts` with erasable types only, run by node 22.14 with
  `--experimental-strip-types` (no build step, no PowerShell). The kit's per-step checks are
  `packet\checks\*.mts` (imported by the kit only when asked for), Mailpit per slot is
  `streams\slot-mail.mts`, the self-test site is `packet\self-test\`. Their tests are
  `packet\tests\*.test.mts`: `node --no-warnings --experimental-strip-types --test <files>`
  (name the files; node 22.14 doesn't take a folder). Imports use the `.mts` extension and
  `import type` for types. npm packages (axe, cspell) come from the repo under test; LayoutLens
  is pinned in `checks\python\` (third-party Python, its keyless scan only).
- `checks\` holds the checks that need no model (plan 6b, 6d): `house-rules\` (each rule names
  its CLAUDE.md line or memory note, and has a planted-example test; semgrep runs from its Docker
  image), `untested-lines\`, `docs-drift\`, `dependency-rehearsal\`, `workflow-rules\` (the
  Markdown workflow's own check). Tests:
  `node --experimental-strip-types --no-warnings --test "checks/**/tests/*.test.mts"`.
- Linux instead of Windows (OQ-40, plan 6e): `dev\` is `wst dev` (your own runs of the apps in
  their build containers; `wst.cmd` is the shim, through the queue at priority 1; it refuses a
  slot, and the guard refuses it in a stream). `streams\slot-server.mts` runs a slot's server,
  scheduler and helper in containers from the slot's Linux volume (`walkthrough.ps1` calls it);
  `nightly\windows.mts` is the nightly Windows run on `master` (group `nightly-win`, priority 5;
  a failure is a `2 High` work item). An item's gates are the `*-item` groups, Linux only. The
  names, images and volumes live once, in `dev\apps.mts`. Tests:
  `node --no-warnings --experimental-strip-types --test dev/tests/dev.test.mts streams/tests/slot-server.test.mts nightly/tests/windows.test.mts`.
  The containers that stay up (`mailpit-*`, `wst-server-*`, `wst-scheduler-*`) aren't heavy
  work to the queue (the list in `workflow\Workflow.md` § Build queue, read by `core\src\queue.ts`).
