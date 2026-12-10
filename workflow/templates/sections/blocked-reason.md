# Format: `blocked_reason`

Written into the work-item note's `blocked_reason` property, together with `status: blocked`, by whatever stops an item (today the dispatcher's `Blocked` action in `Plan.psm1`/`Dispatcher.psm1`, `dispatch.ps1` when an action throws, and `merge_item.ps1 -Finish`; after the switch, the kernel, the dispatcher session and the merge stage). Queue.md shows it as `- [[<item>]]: blocked: <reason>`, and the notification as `<item> is blocked: <reason>.` It must match this format exactly: the validator compares it against the run record.

## Rules

1. One of the fixed forms below; fill in only the `<…>` parts. No new wordings without adding them here.
2. All but the merge forms start with a lower-case `the` and add **no** full stop of their own (Queue.md and the notification add their punctuation; an exception message keeps whatever it ends with). The merge forms are two sentences, starting with a capital and ending with a full stop.
3. `<stage>` is the stage's name as in the `stage` property: `build`, `review`, `fix`, `walkthrough`, `tweaks`, `merge`, `restack`, `option`.
4. Commits are 7 characters. Branch names in full (`claude/ky/beta-12.4f-merged`). An exception message is copied as it was thrown, on one line.
5. The property is a single YAML line, quoted in double quotes only when YAML needs it: a `: ` inside (the dispatcher form always has one), a leading `[`, `-`, `#` and the like.
6. `blocked_reason` is cleared (left empty) when the next stage starts or the merge finishes; it's never left over from an earlier block.
7. Never anyone's email address; no `<` from an exception message left raw in Queue.md (write `\<`).

## The forms

| When | `blocked_reason` |
|---|---|
| The stage's session is waiting for an answer | `the <stage> session is waiting for an answer` |
| The session ended but the stage didn't close | `the <stage> session ended without finishing its stage` |
| The stage was interrupted too often (3 resumes) | `the <stage> stage stopped <n> times` |
| Starting, restarting, resuming or requeuing failed | `the dispatcher couldn't <start\|restart\|resume\|requeue> it: <exception message>` |
| Merged and tested, but your checkout isn't on the main branch | `Merged and tested as <commit> (kept on <branch>-merged), but your checkout isn't on <main branch>. Run merge_item.ps1 -Item '<item>' -Finish when your checkout is ready.` |
| Merged and tested, but the fast-forward failed | `Merged and tested as <commit> (kept on <branch>-merged), but a fast-forward of your checkout failed: <first 3 lines of git's output, joined by spaces>. Run merge_item.ps1 -Item '<item>' -Finish when your checkout is ready.` |

## Example

```markdown
---
fileClass: Work item
status: blocked
stage: walkthrough
stage_state: running
blocked_reason: the walkthrough session is waiting for an answer
---
```

Others, as they read in the property:

```markdown
blocked_reason: the fix session ended without finishing its stage
blocked_reason: the build stage stopped 3 times
blocked_reason: "the dispatcher couldn't start it: knottyyoga's repo note has problems (see Queue.md)."
blocked_reason: Merged and tested as 9d41b7e (kept on claude/ky/beta-12.4f-merged), but your checkout isn't on master. Run merge_item.ps1 -Item 'Beta 12.4f' -Finish when your checkout is ready.
```

And in Queue.md:

```markdown
- [[Beta 12.4f]]: blocked: the walkthrough session is waiting for an answer
```

## Facts it must agree with

- `<stage>` is the item's `stage` property when it was blocked; `<n>` is its `resumes` count.
- The exception message is the one in the run record (the dispatcher's log line `FAILED <action> <item>: <message>`).
- The merge forms' commit is the slot's `HEAD` after the merge (`merge_commit`, cut to 7), and `<branch>-merged` exists and points at it (`git rev-parse`).
- `status` is `blocked` exactly when `blocked_reason` is set.
