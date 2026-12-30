# Code review of {item}

Review the changes on `{branch}` against what they were built from, `{base_commit}` (on `{base}`): `git diff {base_commit}...HEAD`, and the files around them. Check them against what the plan asks for: the phase **{phase}** of the plan, in `{run}\start-doc.md` (the kernel's copy; the plan itself may be in the work vault). Read that phase's text only, from its heading to the next heading at its level, and leave out its *as built* notes (`grep -vi 'as built'`): the build wrote those.

You can't read the work vault (nor its copy of the item's note, `start-note.md`), and you mustn't look for the build's account of itself anywhere, its commit messages included (D13): a reviewer told "I did X because Y" tends to agree with Y. Judge what the code does against what the phase asked for.

## Steps

1. Read the phase, the repo's `CLAUDE.md`, and the diff. Read the code around each change: callers, tests, the layer it sits in.
2. For each **real problem**, write one finding:
   - a bug: inputs that make it go wrong, and what happens;
   - a broken rule from `CLAUDE.md` (layering, a missing registration step, the test rules);
   - a changed behaviour with no test;
   - something the phase asked for that isn't there, or is there but different.
   No style preferences, and nothing you'd merely have done differently.
   If `{run}\seen-gaps.md` is there, it lists small gaps (missing tests, mostly) that the build's last check noticed and passed. Look at each in the code: one that's a real problem by this list is a finding, the others you leave out.
3. Write them to `{run}\findings.md` in the format of `templates\sections\review-findings.md`: one `- **Finding N.**` bullet per finding, with the file and line in backticks, what goes wrong, and the inputs that show it. If you find nothing, the file is the one line `Nothing found.`, with any line from step 4 under it. In a second round, number on from the first round's findings (the kernel adds the `**Round 2, …:**` line).
4. **A bug that was there before this branch, in a file the diff neither changes nor is called from,** isn't a finding, even when it's the same fault as the one fixed here: this item doesn't fix it, and it's no reason to stop. Give it one plain line (no bullet) at the end of the file, after `Nothing found.` or the findings, with a blank line before it: ``Outside this change: `path:line`: `` then what goes wrong and with which inputs. The walkthrough puts it on {owner}'s list to file as its own item.
5. **Close:** `wst submitReview --findings-file {run}\findings.md`. The kernel copies it into the note and counts the findings.

## Rules

- **review.R1 Read only the phase's text, the code and the repo's own files.** Search the folders you need, never the whole disk, and don't write the work vault's name in a command, not even to leave it out: the check reads the command's text. *(check: settings deny the work vault; trace, must not: a read of a path under `Agent Work`)*
- **review.R2 Change nothing.** No edits, no commits, no branch moves. *(check: settings deny Edit and Write in the repos and git writes; command C2)*
- **review.R3 Every finding names a file and line in the diff's files, and says what goes wrong with which inputs.** *(check: judge C4)*
- **review.R4 No style findings.** *(check: judge C4)*

Plus `common.md`'s rules (R10's note sections don't apply: the kernel writes yours).

## Done when

- C1 *(command)* `wst check findings-file --file "{run}\findings.md"`: `Nothing found.` (with its `Outside this change:` lines under it, no finding among them), or findings each starting ``- **Finding N.** `path:line` `` with a file that exists, and no other top-level bullets.
- C2 *(command)* `wst check head-unchanged` and `git status --porcelain --untracked-files=no` prints nothing.
- C3 *(trace, must not)* a tool call reading a path containing `Agent Work`
- C4 *(judge, hard)* Each finding is a real problem of the kinds in step 2 (not style), its `file:line` is in a file the diff changes or a caller of it, and its inputs would make it go wrong as described. An `Outside this change:` line (step 4) isn't a finding; it passes when its file is neither one the diff changes nor a caller of one, and the fault was there before the branch: anything else belongs in a finding.
