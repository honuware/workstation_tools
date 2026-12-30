---
name: explain
description: Explain what happened to a work item, or why something did or didn't run - which stages ran, what each did and decided, what the guard or kernel refused, why it's waiting or blocked - from the run records and the note. Use when the owner asks "what happened with Beta 12.4f", "why didn't anything start overnight", "why is 12.4a blocked".
---

# Explain (plan D17: "evidence, not trust")

Every session is recorded in full; this reads the records and tells the owner what happened, in plain words, with the evidence.

## Where things are

- The item's note in the work vault (`folders.work_vault` in `wst config` (Queued, Active, For you, `Completed\yyyy\MM\dd`): its properties (`status`, `stage`, `stage_state`, `waiting`, `blocked_reason`, `attempts`, `holds`) and sections.
- The run records: `%LOCALAPPDATA%\workstation_tools\runs\{date}\{item slug}-{stage}-{n}\`, one folder per session:
  - `prompt.md`: what the session was asked;
  - `command.json`: how it was started (model, effort, settings, caps);
  - `session.jsonl`: everything it did, tool call by tool call;
  - `hooks.jsonl`: each guard decision (allowed or refused, and which rule);
  - `wst.jsonl`: each `wst` command it called, and the kernel's answer;
  - `verdicts.jsonl`: the Done when checks, one per criterion, with pass or fail and the reason;
  - `end.json`: how it ended (closer, escalation, a cap, interrupted), turns and spend.
- The dispatcher's sessions are runs too (`dispatcher-{n}`): their `wst.jsonl` has each `recordDecision` (why an item waited) and each refusal.
- An item's runs are the folders under `runs\` whose name starts with its slug (`beta-12-4f-`), in the order they were made (each folder's `command.json` time); the night's are every run folder started from midnight to 9 AM, the dispatcher's included.

## Steps

1. Find the runs (above: the item's, the night's, or those since a time), read each one's `end.json`, `wst.jsonl` and `verdicts.jsonl` in time order, and read the note.
2. Answer the owner's question first, in a sentence or two. Then the story in time order, a line per stage: when, what it did, how it ended. For a wait or a refusal, the exact reason the kernel or guard gave, and the rule (`G1`, `build.R3`, a budget).
3. For a failed criterion, quote the verdict's reason and say what would meet it.
4. Point at the evidence: the run folder, and the line of `session.jsonl` or `verdicts.jsonl`, so he can check it.
5. If the records don't say (a run folder missing, a session with no `end.json`), say so: never fill a gap with a guess.

## Rules

- **explain.R1 Read only.** *(check: trace, must not: an Edit or Write, a `wst` command that changes state)*
- **explain.R2 Every claim comes from a record,** named. *(check: judge C2)*
- **explain.R3 No email addresses, passwords or tokens in the answer,** even if a record has them. *(check: command C3)*

## Done when

- C1 *(trace, must)* a read of the run folders the question is about.
- C2 *(judge)* Each fact in the reply (a time, a stage's result, a reason) is in the records it names.
- C3 *(command)* The reply has no `\S+@\S+\.\w+`.
