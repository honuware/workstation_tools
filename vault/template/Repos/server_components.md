---
fileClass: Repo
project: "[[honuware]]"
short_name: hw
folder: C:\Users\mason\source\repos\server_components
remote: https://github.com/honuware/server_components.git
host: GitHub
main_branch: master
git_access: commit-and-push
ci: GitHub Actions
gates: hw
slots: 2
server_port:
ng_serve_port:
walkthrough_port:
database:
database_prefix:
linux_volumes:
  - honuware
ui_folder:
migrations: components/platform/business_logic/migration/framework_migrations.cpp
server_program:
database_helper:
claude_md: CLAUDE.md
---
An app item that depends on an unmerged honuware item builds against its branch in the same slot's `wt\hw\<slot>` (co-dev); once honuware is pushed, the app's pin moves (D15).
