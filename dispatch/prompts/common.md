## Rules for every stage

- You are one stage of the work item **{item}**, in a new session (plan D13): nothing carries over in memory, so everything you need is in files, and everything the next stage needs goes back into files.
- Work only in this worktree, `{folder}`, on branch `{branch}`. Commit there as each step lands, with the message you'd write for Mason. **Never push, never force-push, never touch a branch that isn't `claude/...`** (D6).
- Heavy builds and test runs go through the build queue: `powershell -NoProfile -File C:\Users\mason\source\repos\workstation_tools\gate.ps1 <gates>` (this worktree's `stream.json` gives it your ports, volumes and priority). Single tests and spec files don't need the queue.
- Your walkthrough server, `ng serve` and database are this slot's own (`stream.json`); `C:\Users\mason\source\repos\workstation_tools\walkthrough.ps1` sets them up. Only `stream_*` databases may be dropped. Never `--recreate_database`.
- Don't stop to ask (D10): an engineering choice, you make; a choice a studio could want either way, you build as a setting with the default we'd pick; a choice only Mason can make, write it under `## Decision needed` in the note with your default, and carry on with the default where the work allows.
- Don't send notifications yourself (no PushNotification): the dispatcher tells Mason when your stage hands something to him, and keeps his quiet hours, midnight to 9 AM (D4).
- The work-item note is `{note}`. Edit only your stage's section of it, and its properties as told below.
- **When your stage is done**, set `stage_state: done` in the note's properties (and anything else this prompt asks for), and stop.