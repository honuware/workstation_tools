---
fileClass: Repo
project: "[[Knotty Yoga]]"
short_name: ky
folder: C:\Users\mason\source\repos\knottyyoga
remote: https://gitlab.com/knotty-yoga/knottyyoga.git
host: GitLab
main_branch: master
git_access: commit
ci: GitLab CI on the self-hosted runner (tag knottyyoga-local)
gates: ky
slots: 2
server_port: 18080
ng_serve_port: 4200
walkthrough_port: 4300
database: knottyyoga
database_prefix: stream_ky
linux_volumes:
  - knottyyoga-pinned
  - knottyyoga-codev
ui_folder: ui
migrations: server/knottyyoga_server/src/business_logic/migration/app_migrations.cpp
server_program: server\knottyyoga_server\out\build\x64-Debug\knottyyoga_the_server.exe
database_helper: server\knottyyoga_server\out\build\x64-Debug\src\database_helper\knottyyoga_database_helper.exe
claude_md: CLAUDE.md
scheduler_program: server\knottyyoga_server\out\build\x64-Debug\src\scheduler\knottyyoga_helper.exe
---
