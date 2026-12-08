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
