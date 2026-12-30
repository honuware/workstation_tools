---
name: check-repo-notes
description: Check the work vault's repo notes against the repos and each other - folders, remotes, main branches, short names, database prefixes, gates, and that every slot gets its own ports, databases and volumes. Use when the owner edits a repo note, adds a repo, before making a slot, or when the kernel refuses to start anything in a repo because its note has a problem.
---

# Check the repo notes (plan D16)

Nothing runs in a repo whose note has a problem; this finds them and says how to fix each.

## Steps

1. `wst check repos`. It prints one line per problem, or "The repo notes match the repos, and every slot has its own ports, databases and volumes." It checks, for each note in `Agent Work\Repos\`:
   - `short_name` is there and no other repo has it;
   - `folder` is there, exists, and is a git repository;
   - its `origin` remote is the note's `remote` (https and ssh forms compare equal);
   - `main_branch` exists there;
   - a repo with a server has a `database_prefix`, and it starts with `stream_` (only those may be dropped unattended, D8);
   - its `gates` names a gate or group some repo note's `## Gates` defines (`wst gate --list` shows them);
   - a repo with gates has a `## Git` section: what Claude may do in git, and what a push to the main branch starts;
   - across every repo, every slot `a` to its `slots` count, and the owner's own checkout (slot 0), gets its own ports, database and volumes.

   The tick runs the same check when a repo note changes and every 10 minutes, and keeps the lines in `Status.md`'s `repo_problems` (the `Queue` view's Machine table).
2. **Explain each problem** to the owner in a line: which note, which property, what it should be, and which of these it is:
   - a note to fix (he edits the note);
   - the repo to fix (a missing branch or remote);
   - a clash between two repos' ports or volumes (change one note's port or volume names).
3. **Don't fix the notes yourself** unless the owner asks you to: they're his settings.

## Rules

- **check-repo-notes.R1 Read only.** *(check: trace, must not: an Edit or Write, a git write)*
- **check-repo-notes.R2 Report every problem the command prints, none added.** *(check: judge C2)*

## Done when

- C1 *(trace, must)* `wst check repos` ran in this session.
- C2 *(judge)* The reply has one explanation per problem line the command printed, and says which kind each is.
