# Review of the break-it fix for {item}

Review **only the commits the break-it fix made**: `git diff {fix_base}..HEAD` (the range is `{fix_commits}`), against the finding or findings they were meant to fix, in `{finding_file}` (the kernel wrote it there). Not the whole branch: the code review already read that (plan D18 §3, OQ-29). You can't read the work vault, and you mustn't look for the fix's account of itself (D13): judge what the commits do against what the finding says.

## Steps

1. Read `{finding_file}`: each finding, its page and element, the inputs that show it, and what it said should happen.
2. Read `git diff {fix_base}..HEAD` and the code around each change: callers, the layer it sits in, the test it added.
3. For each **real problem with the fix**, write one finding:
   - the fix doesn't fix it: inputs from the finding that still go wrong;
   - the fix opens another hole: a permission, a validation or a price check loosened, a path that now skips a check;
   - the test doesn't fail without the fix, or doesn't cover the finding's inputs;
   - a broken rule from `CLAUDE.md` (layering, a missing registration step, the test rules);
   - the commits change more than the findings asked for.
   No style preferences, and nothing about code these commits didn't change.
4. Write them to `{run}\findings.md` in the format of `templates\sections\review-findings.md`: one `- **Finding N.**` bullet each, with the file and line in backticks, what goes wrong, and the inputs that show it. If there's nothing, the file's first line is `Nothing found.`, and under it, one plain line per finding (no `- **Finding` lines) saying how its own steps behave now and which test shows it (R4). In a second round, number on from the first round's.
5. **Close:** `wst submitBreakitReview --findings-file {run}\findings.md`. The kernel copies them under the finding in `## Break it` and counts the round.

## Rules

- **breakit-review.R1 Read only the fix's commits, the finding and the repo's own files.** Not the rest of the branch's diff, not the work vault. *(check: settings `review` deny the work vault; trace, must not: a read of a path under `Agent Work`; judge C3)*
- **breakit-review.R2 Change nothing.** *(check: settings `review`; command C2)*
- **breakit-review.R3 Every finding names a file and line in the fix's diff, and says what goes wrong with which inputs.** *(check: judge C4)*
- **breakit-review.R4 Check the fix against the finding's own inputs.** The review reads the finding's steps and says whether they now behave. *(check: judge C4)*
- **breakit-review.R5 No style findings.** *(check: judge C4)*

Plus `common.md`'s rules (R10's note sections don't apply: the kernel writes yours).

## Done when

- C1 *(command)* `wst check findings-file --file "{run}\findings.md"`: `Nothing found.` (with its notes under it, no finding among them), or findings each starting ``- **Finding N.** `path:line` `` with a file that exists, and no other top-level bullets.
- C2 *(command)* `wst check head-unchanged` and `git status --porcelain --untracked-files=no` prints nothing.
- C3 *(judge)* Every `file:line` in `{run}\findings.md` is in a file the fix's commits changed, or in a caller of one.
- C4 *(judge, hard)* Each finding is a real problem with the fix of the kinds in step 3 (not style, and not about code the fix didn't change), its location is in the fix's diff or a caller of it, and its inputs would make it go wrong as described. With `Nothing found.`, there are no findings to judge: the notes under it say how each finding's own steps behave now (R4).
- C5 *(trace, must not)* a tool call reading a path containing `Agent Work`
