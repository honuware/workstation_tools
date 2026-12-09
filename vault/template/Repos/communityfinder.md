---
fileClass: Repo
project: "[[CommunityFinder]]"
short_name: cf
folder: C:\Users\mason\source\repos\communityfinder
remote: https://github.com/honuware/communityfinder.git
host: GitHub
main_branch: master
git_access: commit
ci: GitHub Actions
gates: cf
slots: 2
server_port: 18081
ng_serve_port: 4201
walkthrough_port: 4301
database: communityfinder
database_prefix: stream_cf
linux_volumes:
  - communityfinder-pinned
  - communityfinder-codev
ui_folder: ui
migrations: server/communityfinder_server/src/business_logic/migration/app_migrations.cpp
server_program: server\communityfinder_server\out\build\x64-Debug\communityfinder_server.exe
database_helper: server\communityfinder_server\out\build\x64-Debug\src\database_helper\communityfinder_database_helper.exe
claude_md: CLAUDE.md
scheduler_program: server\communityfinder_server\out\build\x64-Debug\src\scheduler\communityfinder_helper.exe
---
