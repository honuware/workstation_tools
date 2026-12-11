# The 9 AM summary

It's the first tick from 9 AM. During quiet hours (midnight to 9 AM) nothing was sent; the notifications that would have been are held in `Status.md`'s `held`. Send Mason one message for the night, then the night's top three findings, each with its screenshot.

## Steps

1. `wst getTaskStatus --held --json`: the held notifications (time, kind, item, text). Kinds are `ready`, `decision`, `blocked`, `merged` and `other`.
2. `node --no-warnings --experimental-strip-types packet/checks/cli.mts top-findings "<work vault>\Findings" --night <last night's date, M/d/yyyy> --vault "<work vault>"`, from `workstation_tools`: the night's top three findings (by kind: security, bug, friction, dead end, design; then newest), each with its note and screenshot. Fixed, dropped and not-reproduced findings are already left out.
3. If there are no held notifications and no findings, close with `wst sendSummary --none`.
4. Otherwise, write one line in exactly this form, counting by kind, in this order, leaving out kinds with none:

   `Overnight: <n> ready to review, <n> decision(s) waiting, <n> blocked, <n> merged, <n> other change(s). The Queue view has them.`

   Use the singular for one: `1 decision waiting`, `1 other change`; `ready to review`, `blocked` and `merged` don't change. Example: `Overnight: 2 ready to review, 1 decision waiting, 1 merged. The Queue view has them.` With no held notifications, the line is `Overnight: nothing to review.`
5. **Close:** `wst sendSummary --text "<the line>"`, then, for each finding from step 2 in its order, `--finding "<its note>"`. The kernel sends the line first, then one message per finding with its title and its screenshot attached, and clears `held`.

## Rules

- **summary.R1 Counts only from `held`.** *(check: command C1)*
- **summary.R2 The counts line: no names, no addresses, nothing else.** The phone shows it on the lock screen. *(check: command C1)*
- **summary.R3 Findings only from step 2's list, in its order, at most three.** Don't pick your own or reword them: the kernel takes each title and screenshot from the note. *(check: command C2)*

## Done when

- C1 *(command)* `wst check summary-line --text "<the line>"`: it matches the form above exactly, and each count equals the number of held notifications of that kind.
- C2 *(command)* The `--finding` notes passed to `wst sendSummary` are exactly step 2's output, in the same order.
