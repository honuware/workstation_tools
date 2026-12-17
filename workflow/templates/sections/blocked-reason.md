# Format: `blocked_reason`

Written into the work-item note's `blocked_reason` property, together with `status: blocked`, by whatever stops an item: the kernel when a budget runs out or a transition can't go on (`blockItem` in `core\src\state.ts`), and a session through `wst escalateToHuman --reason`. The Queue view shows it beside the item, and the notification reads `<item> is blocked: <reason>.` It must match this format exactly: the validator compares it against the run record.

## Rules

1. One of the fixed forms below; fill in only the `<…>` parts. No new wordings without adding them here.
2. Every form starts with a lower-case letter and adds **no** full stop of its own (the notification adds its punctuation; a session's reason or a git message keeps whatever it ends with).
3. `<stage>` is the stage's name as in the `stage` property: `build`, `review`, `fix`, `walkthrough`, `tweaks`, `merge`, `restack`, `option`, and the others in `Workflow.md`.
4. Commits are 7 characters. Branch names in full (`claude/ky/beta-12.4f-merged`). A message from git or a check is copied as it was, on one line.
5. The property is a single YAML line, quoted in double quotes only when YAML needs it: a `: ` inside, a leading `[`, `-`, `#` and the like.
6. `blocked_reason` is cleared (left empty) when the next stage starts or the merge finishes; it's never left over from an earlier block.
7. Never anyone's email address; no raw `<` from a message (write `\<`).

## The forms

- **A session asked for help:** the reason it gave `wst escalateToHuman --reason`, as written.
- **The stage was interrupted too often:** `the <stage> stage stopped <n> times`
- **The stage kept ending without meeting its criteria:** `the <stage> stage ended <n> times without meeting its criteria`, with ` (last: <the unmet criteria>)` when the last ending gave them.
- **The closer was refused too often:** `the <stage> stage's <closer> was refused <n> times; last unmet: <up to three unmet criteria, joined by "; ">`
- **The judge failed the stage more often than its budget:** `the judge failed the <stage> stage <n> times: <id>: <why>; <id>: <why>`
- **The stage used its gate runs:** `the <stage> stage has run its <n> gate runs`
- **The review found problems in every round it has:** `the review found problems <n> times; the findings are open in its note`
- **The push was held:** `the push to <main branch> was held: <why>`
- **CI failed:** `CI failed on <commit> after the push`
- **CI didn't finish:** `CI hasn't finished after two hours`
- **Any of these, when giving back the slot also went wrong:** the form, then ` (and <what went wrong>)`.

## Example

```markdown
---
fileClass: Work item
status: blocked
stage: walkthrough
stage_state: pending
blocked_reason: the walkthrough stage stopped 3 times
---
```

Others, as they read in the property:

```markdown
blocked_reason: the fix stage ended 3 times without meeting its criteria
blocked_reason: "the push to master was held: Neither master in C:\\Users\\mason\\source\\repos\\knottyyoga nor claude/ky/beta-12.4f-merged is at 9d41b7e."
blocked_reason: CI failed on 9d41b7e after the push
```

## Facts it must agree with

- `<stage>` is the item's `stage` property when it was blocked; `<n>` is its `resumes`, `attempts` or `gate_runs` count, or the budget in `Workflow.md`.
- A session's reason is the `--reason` in the run record's `escalateToHuman` line.
- The CI forms' commit is the item's `merge_commit`, cut to 7.
- `status` is `blocked` exactly when `blocked_reason` is set.
