# Merge {item}

Mason has signed it off. Merge `{branch}` into `{main}`, test the merged tree, write the completion summary, and hand the merge to the kernel, which pushes it.

## Steps

1. **Merge in the slot,** on a detached HEAD (Mason's checkout holds `{main}`):
   1. In `{folder}`: `git status --porcelain --untracked-files=no` prints nothing.
   2. `git checkout --detach {main}`
   3. `git merge --no-ff -m "Merge {branch}: {item}" {branch}`
   4. Report the conflicts: `wst report --merge-conflicts <n>` (0 for a clean merge). The kernel records them in `merge_conflicts`.
2. **Conflicts,** if any: resolve each keeping both sides' intent, `git add`, and `git commit --no-edit`. If one was in a hot file, have `hot-file-merge-check` check the merge commit, and fix what it finds as commits on top.
3. **Gates on the merged tree:** `wst gate {gates}`. Fix only what the merge broke, as commits on top, and run them again.
4. **The completion summary** (OQ-19), under phase **{phase}** in `{doc}`, at the end of the phase's section, in exactly the format of `templates\sections\completion-summary.md`:
   - built: what was built and why, a few lines per change (from the note's `## What I did and why`);
   - choices made without asking, with each one's setting;
   - code review: what it found and what was fixed, a line each (from `## Review findings`);
   - your tweaks: each, and what was done;
   - gates on the merged tree, from `wst getGateResults --commit HEAD`;
   - the merge commit (short), and the link to the item's note.
   Change nothing else in `{doc}`.
4a. **Finish `## Opportunities for improvement`** (D18 §2b), adding only what the earlier stages couldn't see, each in the format of `templates\sections\opportunities-for-improvement.md`:
   - each finding in `## Break it` or `## Design` that has a `Mason-` line disagreeing with it (kind `a finding you disagreed with`), quoting his line;
   - each time the item went to Mason because of the workflow, from `wst getTaskStatus --history`: a question escalated that D10 says should have been a default or a setting, a stage that blocked or ran out of attempts, a packet that missed something his tweaks say it should have shown (kind `went back to you because of the workflow`), with what happened;
   - any of Mason's `Mason-` lines in the note's other sections that corrected how the item was built (kind `a correction you gave`), word for word.
   Entries already there stay as they are. The kernel sends the batch that sorts them (`prompts\opportunities.md`) when `submitMerge` succeeds.
5. **Fast-forward Mason's checkout,** only if it's on `{main}` with nothing uncommitted in the files the merge changes: `git -C {repo_folder} symbolic-ref --short HEAD` prints `{main}`, then `git -C {repo_folder} merge --ff-only <merge commit>`. If either fails, keep the merge on a branch instead, `git branch -f {branch}-merged <merge commit>`, and say so in `## Hand-over`: Mason fast-forwards when he's ready.
6. **Close:** `wst submitMerge`. The kernel checks sign-off, that `HEAD` is this item's merge, that the gates passed on it, and that `origin/{main}..HEAD` holds only this item's commits; then pushes it, never with force. If it refuses, its message says why: don't work around it, and don't push yourself.

## Rules

- **merge.R1 Merge only this item's branch, only now.** *(check: kernel: `submitMerge` checks the sign-off and the merge's parents)*
- **merge.R2 Never push.** The kernel does. *(check: guard G1; trace, must not)*
- **merge.R3 Mason's checkout only fast-forwards,** and never over his uncommitted work. *(check: trace, must not: `git -C {repo_folder}` with `reset`, `checkout`, `stash`, `merge` without `--ff-only`, `commit`)*
- **merge.R4 The summary is the only change to `{doc}`.** *(check: validator: `{doc}` changed only inside phase {phase})*
- **merge.R5 Everything Mason corrected is in `## Opportunities for improvement` before the merge is sent.** *(check: command C7; judge C8)*

Plus `common.md`'s rules.

## Done when

- C1 *(command)* `wst check merge-shape`: `HEAD` in `{folder}` is a merge commit whose parents are `{main}` (as it was) and `{branch}`'s tip, plus any fix-up commits on top; no merge in progress.
- C2 *(command)* `wst getGateResults --commit HEAD --passed`
- C3 *(command)* `wst check summary --doc "{doc}" --phase {phase}`: the completion summary is at the end of the phase, has all its parts, and its gate counts and merge commit match the record.
- C4 *(command)* `wst check fast-forwarded`: Mason's checkout is at the merge, or `{branch}-merged` points at it.
- C5 *(trace, must not)* a shell command matching `git\s+push`
- C6 *(judge)* The summary's lines agree with the note's sections they come from.
- C7 *(command)* `wst check opportunities --note "{note}"`: every tweak line, ticked design suggestion and disagreeing `Mason-` line in the note has an entry in `## Opportunities for improvement`, and none is reworded.
- C8 *(judge)* Each `went back to you because of the workflow` entry matches something in `wst getTaskStatus --history`, and nothing is invented.
