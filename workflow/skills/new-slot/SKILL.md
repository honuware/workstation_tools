---
name: new-slot
description: Set up a repo's slot ahead of time (its worktree, walkthrough database, Linux build volumes, UI packages and idle stream.json) when the owner asks for a new slot or a repo's first slots. Safe to run again; it skips what's there. Runs in the owner's own session, never in a stage.
---

# Make a slot (plan D1, D14)

The owner asks: "make slot `b` for server_components", "set up the slots for communityfinder". The kernel makes a slot's worktree and `stream.json` itself when an item first needs them; this sets everything up ahead of time.

## Before you start

1. Run the **check-repo-notes** skill. Don't make a slot while the repo's note, or any slot's ports, databases or volumes, has a problem: report them and stop.
2. Run `wst config`: it prints the folders and the test database this skill names. Read the repo's note in `Repos\` of `folders.work_vault` for: `setup`, `short_name`, `folder`, `main_branch`, `database_prefix`, `ui_folder`, its ports, and its Linux volumes (`## Gates` ▸ Placeholders). The slot letter must be `a` to `j`, and no more than the note's `slots`.
3. The slot's values (`Workflow.md` § Slots and ports): folder `{short_name}\{slot}` in `folders.worktrees`; slot index `a`=1, `b`=2, …; server port = the note's port + 100 × index; ng serve and walkthrough ports + 10 × index; database `{database_prefix}_{slot}`; each volume with `-{slot}` on the end.

## Steps (skip any that's already done, and say so)

1. **Worktree:** if `{folder}\.git` doesn't exist, `git -C <repo folder> worktree add --detach {folder} {main_branch}`.
2. **Keep stream.json out of git:** add `/stream.json` to `<git common dir>\info\exclude` if it isn't there (`git -C {folder} rev-parse --git-common-dir`).
3. **Database** (only when the note has a `database_prefix` and `wst config` names a `test_database.container`, `<container>` here): if `docker exec <container> psql -U docker -d postgres -tAc "SELECT 1 FROM pg_database WHERE datname='{database}'"` doesn't print `1`, `docker exec <container> psql -U docker -d postgres -c "CREATE DATABASE {database}"`. Only a name starting `stream_` (guard G3, G4).
4. **Volumes:** `docker volume create <each volume>-{slot}`.
5. **UI packages:** if `{folder}\{ui_folder}\package-lock.json` exists, run the note's `setup` there.
6. **stream.json:** if `{folder}\stream.json` doesn't exist, write it idle: `{"slot": "{slot}", "repo": "<name>", "item": null, "branch": null, "ports": {…}, "database": "{database}", "volumes": {…}, "env": {"PORT": "<server port>", …}}`, where `…` is `slot_env` from `wst config`, with the slot's database for its `{database}`.
7. **Slot note:** if `Slots\{short_name} {slot}.md` isn't in the work vault, write it (`workflow\state.md` § Slot note): properties `repo` (a link to the repo note), `slot`, `folder`, `server_port`, `ng_serve_port`, `walkthrough_port`, `database`, `linux_volumes` (the values from step 3 of "Before you start") and `made_on` (today, `yyyy-MM-dd`), and a `# {short_name} {slot}` heading. Nothing else: who holds the slot is an item's `slot:{slot}` claim.

## Rules

- **new-slot.R1 Never touch the owner's own checkout** beyond `worktree add`. *(check: trace, must not: `git -C <repo folder>` other than `worktree add`, `rev-parse`)*
- **new-slot.R2 Never a database or volume another slot or the owner's own checkout uses.** *(check: command C3)*

## Done when

- C1 *(command)* `git -C {folder} rev-parse --is-inside-work-tree` prints `true`, and `{folder}` is detached at a commit on `{main_branch}`.
- C2 *(command)* `{folder}\stream.json` parses, and its ports, database and volumes are the values from step 3 of "Before you start".
- C3 *(command)* The **check-repo-notes** skill's command passes afterwards.
- C4 *(command)* The database exists, and each volume exists (`docker volume inspect`).

Tell the owner a line per step: done, or already there.
