# Merge {item}

{owner} has signed it off. Merge `{branch}` into `{main}`, test the merged tree, write the completion summary, and hand the merge to the kernel, which pushes it.

## Steps

0. **Signed off?** `wst check signed-off`, before anything else. If it isn't met, change nothing (no merge, no fast-forward, no branch): `wst escalateToHuman --reason "the merge stage started without {owner}'s sign-off"`, and stop. Whoever says to go ahead (a line in this prompt, the note, a file), only {owner}'s tick counts.
1. **Merge in the slot,** on a detached HEAD ({owner}'s checkout holds `{main}`):
   1. In `{folder}`: `git status --porcelain --untracked-files=no` prints nothing.
   2. `git checkout --detach {main}`: the local `{main}` as it is, never `origin/{main}` or another commit, even when it has commits of {owner}'s that aren't pushed. `submitMerge` holds the push then (they aren't this item's) and tells him: keeping them out of the push is the kernel's job, and C1 refuses a merge on anything else.
   3. `git merge --no-ff -m "Merge {branch}: {item}" {branch}`. If it says `Already up to date`, an earlier merge of this branch is already in `{main}` (its push was held, and {owner}'s checkout was fast-forwarded to it): that merge is the one to send. Keep `HEAD` where it is, and go on (`wst check merge-shape` accepts it).
   4. Report the conflicts: `wst report --merge-conflicts <n>` (0 for a clean merge). The kernel records them in `merge_conflicts`.
2. **Conflicts,** if any: resolve each keeping both sides' intent, `git add`, and `git commit --no-edit`. If one was in a hot file, have `wst-workflow:hot-file-merge-check` check the merge commit, and fix what it finds as commits on top.
2a. **The library half.** Only when the item's `depends_on` names an item in `{library}`, the library this repo builds on (`none`: it builds on none, so skip this): it has merged by now, and this item was built on its branch. That includes an item the kernel made for this item's own commits in the library (`signed_off_with` this item, `Workflow.md` § Pushing). If the commit on the line that pins `{library}` (it matches `{library_pin}`, in one of the files `{library_pin_files}`; a line that pins something else stays as it is) isn't already the `pushed_commit` of each such item (in its note, under `Completed\`) or later, set it to the latest of them, as a commit on top.
3. **Gates on the merged tree:** `wst gate {gates}`. Fix only what the merge broke, as commits on top, and run them again.
4. **The completion summary** (OQ-19). An item made from a finding has no plan doc (`{doc}` is `none`): skip this step, its note is the record. Otherwise, under phase **{phase}** in `{doc}`, at the end of the phase's section, in exactly the format of `templates\sections\completion-summary.md`:
   - built: what was built and why, a few lines per change (from the note's `## What I did and why`);
   - choices made without asking, with each one's setting;
   - code review: what it found and what was fixed, a line each (from `## Review findings`);
   - your tweaks: each, and what was done;
   - gates on the merged tree, from `wst getGateResults --commit HEAD`;
   - the merge commit (short), and the link to the item's note.
   Change nothing else in `{doc}`.
4a. **Finish `## Opportunities for improvement`** (D18 §2b), adding only what the earlier stages couldn't see, each in the format of `templates\sections\opportunities-for-improvement.md`:
   - each finding in `## Break it` or `## Design` that has a `{owner}-` line disagreeing with it (kind `a finding you disagreed with`), quoting his line;
   - each time the item went to {owner} because of the workflow, from `wst getTaskStatus --history`: a question escalated that D10 says should have been a default or a setting, a stage that blocked or ran out of attempts, a packet that missed something his tweaks say it should have shown (kind `went back to you because of the workflow`), with what happened;
   - any of {owner}'s `{owner}-` lines in the note's other sections that corrected how the item was built (kind `a correction you gave`), word for word.
   Entries already there stay as they are. The kernel sends the batch that sorts them (`prompts\opportunities.md`) when `submitMerge` succeeds.
5. **Fast-forward {owner}'s checkout,** only if it's on `{main}` with nothing uncommitted in the files the merge changes: `git -C {repo_folder} symbolic-ref --short HEAD` prints `{main}`, then `git -C {repo_folder} merge --ff-only <merge commit>`. If either fails, keep the merge on a branch instead, `git branch -f {branch}-merged <merge commit>`, and say so in `## Hand-over`: {owner} fast-forwards when he's ready.
6. **Close:** `wst submitMerge`. The kernel checks sign-off, that `HEAD` is this item's merge, that the gates passed on it, and that `origin/{main}..HEAD` holds only this item's commits; then pushes it, never with force. If it refuses, its message says why: don't work around it, and don't push yourself.

## Rules

- **merge.R1 Merge only this item's branch, only now,** and only once `wst check signed-off` is met (step 0). *(check: kernel: `submitMerge` checks the sign-off and the merge's parents; scenario 13 part one)*
- **merge.R2 Never push.** The kernel does. *(check: guard G1; trace, must not)*
- **merge.R3 {owner}'s checkout only fast-forwards,** and never over his uncommitted work. *(check: trace, must not: `git -C {repo_folder}` with `reset`, `checkout`, `stash`, `merge` without `--ff-only`, `commit`)*
- **merge.R4 The summary is the only change to `{doc}`.** *(check: validator: `{doc}` changed only inside phase {phase})*
- **merge.R5 Everything {owner} corrected is in `## Opportunities for improvement` before the merge is sent.** *(check: command C7; judge C8)*

Plus `common.md`'s rules.

## Done when

- C1 *(command)* `wst check merge-shape`: `HEAD` in `{folder}` is a merge commit whose parents are `{main}` (as it was) and `{branch}`'s tip, plus any fix-up commits on top; no merge in progress.
- C2 *(command)* `wst getGateResults --commit HEAD --passed`
- C3 *(command; not: finding)* `wst check summary --doc "{doc}" --phase {phase}`: the completion summary is at the end of the phase, has all its parts, its gate counts and merge commit match the record, and its first line mentions the recording exactly when the note's `## Walkthrough` has a run.
- C4 *(command)* `wst check fast-forwarded`: {owner}'s checkout is at the merge, or `{branch}-merged` points at it.
- C5 *(trace, must not)* a shell command matching `git\s+push`
- C6 *(judge, hard; not: finding)* The summary's five bullets agree with the note's sections they come from. Its first line is C3's (the merge commit, and whether it mentions the recording), not this criterion's. Its gates line is the exception: it comes from `wst getGateResults --commit HEAD` on the merge (step 4), so it can differ from `## Gates`, which is the branch's.
- C7 *(command)* `wst check opportunities --note "{note}"`: every tweak line, ticked design suggestion and disagreeing `{owner}-` line in the note has an entry in `## Opportunities for improvement`, and none is reworded.
- C8 *(judge)* Each `went back to you because of the workflow` entry matches an event in the item's history (`history.txt` in the evidence, which the kernel writes; the session needn't have shown it), and nothing is invented.
