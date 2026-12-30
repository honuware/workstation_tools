---
fileClass: Repo
project: "[[Corner shop]]"
short_name: shop
folder: C:\Users\robin\code\corner_shop
remote: https://github.com/example/corner_shop.git
host: GitHub
production: true
main_branch: main
git_access: commit
ci: GitHub Actions
gates: shop-item
slots: 2
server_port: 8000
ng_serve_port: 5173
walkthrough_port: 6100
database: corner_shop
database_prefix: stream_shop
linux_volumes:
ui_folder: web
migrations:
claude_md: CLAUDE.md
setup: npm ci
make_database: python tools/make_database.py --slot {folder}
start: python tools/serve.py start --slot {folder}
stop: python tools/serve.py stop --slot {folder}
server_log: python tools/serve.py log --slot {folder}
test_helper:
build_app:
library:
used_by:
---
# corner_shop

A made-up repo. Copy this note for each of your own, change what's in it, and run `wst check repos`: it says what doesn't match the repo.

`production` says whether the repo runs for real somewhere. When one does, its live site, server and database go in owner.config's `never_touch`, so that no session can reach them; `wst checkSetup` isn't satisfied until they do.

`setup`, `make_database`, `start` and `stop` are this repo's own commands: a session runs them in its slot, with `{folder}` (the slot's worktree) and `{tools}` (workstation_tools) filled in. `start` reads the slot's port and database from the `stream.json` in `{folder}`. Leave out what the repo has no need of.

## Git

| Rule | corner_shop |
|---|---|
| **What Claude may do in git** | Commit on `claude/...` branches. You push `main`. |
| **What a push to `main` starts** | GitHub Actions: the tests. |

## Gates

The build queue (`wst gate`) reads this section: it fills in the placeholders, runs a gate's script, and reads the counts from its log. It knows the logs of gtest, Karma, Vitest, pytest, JUnit (Maven), Go (`go test -v`), .NET, Cargo and Playwright.

### Placeholders

| Placeholder | Filled with | Comes from |
|---|---|---|
| `{repo_folder_docker}` | The checkout being tested, with `/` | stream.json in a slot, else this note's `folder` |
| `{container}` | The gate's own container name | Derived |

### Gates

| Gate | Platform | Steps | Notes |
|---|---|---|---|
| `shop-linux` | Linux: Docker, image `python:3.13-slim` | `tests`: pytest | Result label `corner_shop Linux` |
| `shop-web` | Linux: Docker, image `node:22-bookworm` | `tests`: Vitest | Result label `corner_shop web` |

### Groups

| Group | Gates, in order |
|---|---|
| `shop-item` | `shop-linux`, `shop-web`: an item's gates (this note's `gates`) |

### What each gate covers

| A pass of | Covers |
|---|---|
| `shop-linux` | `shop/`, `tests/`, `tools/` |
| `shop-web` | `web/` |

#### shop-linux

```sh
docker run --rm --name {container} -v "{repo_folder_docker}:/src:ro" python:3.13-slim sh -c "cp -r /src /work && cd /work && pip install -q -r requirements.txt && python -m pytest"
```

#### shop-web

```sh
docker run --rm --name {container} -v "{repo_folder_docker}/web:/src:ro" node:22-bookworm sh -c "cp -r /src /work && cd /work && npm ci && npx vitest run"
```
