# Agent Work

The vault for the agentic flow (plan: *Better using Claude for Agentic development*, D11 and D16, in the Dev Pipeline vault's `Claude` folder).

- [[Work items]]: the master list, by project and priority.
- `views/For you.base`: what's waiting for you, oldest first; `views/Queue.base`: what's running, what waits and why, and the machine (`Status.md`).
- [[Checkups]]: what the hourly checkup found wrong and did about it, newest first. It's made the first time something is wrong.
- [[Project Info]]: the projects and their repos.
- `views/Completed.base`: finished items and decisions, newest first; `views/Findings.base`: what break it and explore found, and what became of each.
- **To add work:** run **QuickAdd** and choose **Bug** or **Feature**. Fill in the note, then tick `ready` to put it in the work queue.
- `views/Filed.base`: those notes, and the issues you filed from a review note's *Noticed, not changed* list. Nothing here is queued until `ready` is ticked.

Folders: `Queued/`, `Active/`, `For you/`, `Completed/<year>/<month>/` hold the work items by state; `media/<item>/` their screenshots and recordings (kept out of git, deleted a month after sign-off); `Projects/` and `Repos/` the project and repo notes; `Class/` the Metadata Menu classes; `Templates/` the **Bug** and **Feature** templates QuickAdd uses.