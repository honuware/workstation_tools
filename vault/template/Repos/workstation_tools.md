---
fileClass: Repo
project: "[[workstation_tools]]"
short_name: tools
folder: C:\Users\mason\source\repos\workstation_tools
remote: https://github.com/honuware/workstation_tools.git
host: GitHub
main_branch: master
git_access: commit
ci: none (tests\run_tests.ps1)
gates:
slots: 2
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
---
## Gates

No gates: `GateJobs.psm1` defines none for this repo. Its Pester tests run with `tests\run_tests.ps1`, outside the build queue (the kernel's own two gates come with Phase 7.1).

## Git

| Rule | workstation_tools |
|---|---|
| **What Claude may do in git** | In a slot's worktree: commit on `claude/...` branches as each step lands, rebase them onto `master` and rerun the tests; merge into `master` only after you tick `signed_off`; delete a merged `claude/...` branch. **Push `master` after sign-off** (OQ-27): done by the kernel's `submitMerge` only, never by a session, never forced. No tags and no other branch pushed. |
| **What a push to `master` starts** | Nothing (no CI configured). Checked 12/9/2026: no `.github\workflows\` folder and no `.gitlab-ci.yml` in `C:\Users\mason\source\repos\workstation_tools`. |
