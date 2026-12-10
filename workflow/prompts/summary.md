# The 9 AM summary

It's the first tick from 9 AM. During quiet hours (midnight to 9 AM) nothing was sent; the notifications that would have been are held in `Status.md`'s `held`. Send Mason one message for the night.

## Steps

1. `wst getTaskStatus --held --json`: the held notifications (time, kind, item, text). Kinds are `ready`, `decision`, `blocked`, `merged` and `other`.
2. If there are none, close with `wst sendSummary --none`.
3. Otherwise, write one line in exactly this form, counting by kind, in this order, leaving out kinds with none:

   `Overnight: <n> ready to review, <n> decision(s) waiting, <n> blocked, <n> merged, <n> other change(s). The Queue view has them.`

   Use the singular for one: `1 decision waiting`, `1 other change`; `ready to review`, `blocked` and `merged` don't change. Example: `Overnight: 2 ready to review, 1 decision waiting, 1 merged. The Queue view has them.`
4. **Close:** `wst sendSummary --text "<the line>"`. The kernel sends it once and clears `held`.

## Rules

- **summary.R1 Counts only from `held`.** *(check: command C1)*
- **summary.R2 No names, no addresses, nothing else.** The phone shows it on the lock screen. *(check: command C1)*

## Done when

- C1 *(command)* `wst check summary-line --text "<the line>"`: it matches the form above exactly, and each count equals the number of held notifications of that kind.
