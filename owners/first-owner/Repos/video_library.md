---
fileClass: Repo
project: "[[Video platform]]"
short_name: vl
folder: C:\Users\mason\source\repos\video_library
remote: https://github.com/honuware/video_library.git
host: GitHub
production: false
main_branch: master
git_access: commit
ci:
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
claude_md:
setup: npm ci --no-audit --no-fund
---
## Gates

No gates: this note defines none, so the build queue never builds or tests it.

## Git

| Rule | video_library |
|---|---|
| **What Claude may do in git** | In a slot's worktree: commit on `claude/...` branches as each step lands, rebase them onto `master`; merge into `master` only after you tick `signed_off`; delete a merged `claude/...` branch. **Push `master` after sign-off** (OQ-27): done by the kernel's `submitMerge` only, never by a session, never forced. No tags and no other branch pushed. |
| **What a push to `master` starts** | Nothing (no CI configured). Checked 12/9/2026: no `.github\workflows\` folder and no `.gitlab-ci.yml` in `C:\Users\mason\source\repos\video_library`. |
