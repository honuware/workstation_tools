# Restack {item}

What this item is built on, `{base}`, has moved to `{base_now}` since `{branch}` was built from `{base_commit}` (D15). Move the branch onto the new base.

## Steps

1. In `{folder}`: `git status --porcelain --untracked-files=no` prints nothing; `git checkout {branch}`.
2. `git rebase --onto {base_now} {base_commit} {branch}`. Resolve each conflict in favour of **both** sides' intent. If a conflict was in one of the item's hot files, have the `wst-workflow:hot-file-merge-check` agent compare the rebased commits with the old ones (`git range-diff {base_commit}..<old tip> {base_now}..HEAD`), and fix what it finds.
3. **Rebuild, and run only the tests for the code that changed:** `wst gate <gate> --filter` with the affected suites or spec files, on the rebased branch with everything committed, not the full gates. Full gates run when the item reaches {owner} and on the merged tree.
4. **Did this item's own code change?** Yes if you had to change what the item's commits do, not only resolve a conflict mechanically. Write a dated part in `## Hand-over` saying which (`hand-over.md`).
5. **The stack notice** at the top of the note (`templates\sections\stack-notice.md`): built on `{base}` at `{base_now}`; and if the item's packet was recorded on an older base, whether its code changed.
6. **Close:** `wst submitRestack --code-changed true` or `--code-changed false`. The kernel records the new `base_commit`. If the code changed, the item goes back through review (or on with its build, if that wasn't finished) and, if {owner} had signed it off, his sign-off is cleared and he's told.

## Rules

- **restack.R1 Rebase onto exactly `{base_now}`.** *(check: command C1)*
- **restack.R2 Both sides' intent survives every conflict.** *(check: trace, must: `wst-workflow:hot-file-merge-check` after a conflict in a hot file; judge C4)*
- **restack.R3 Say truthfully whether the code changed.** *(check: judge C5)*

Plus `common.md`'s rules.

## Done when

- C1 *(command)* `git merge-base --is-ancestor {base_now} HEAD`, and `git rev-parse --abbrev-ref HEAD` prints `{branch}`.
- C2 *(command)* `wst check no-rebase` and `git status --porcelain --untracked-files=no` prints nothing.
- C3 *(command)* `wst check tests`: the tests you ran since the stage started are in the record and passed.
- C4 *(judge, hard)* `git range-diff` between the old and new branch shows every change of the item's commits still there, and nothing added beyond conflict resolution unless step 4 says the code changed.
- C5 *(judge)* `--code-changed` matches the range-diff by step 4's test: `true` only if a rebased commit does something the old one didn't (or stops doing something it did). A commit range-diff marks `!` only because a conflict was resolved (its context lines, or both sides' lines kept side by side) is `false`.
- C6 *(trace, must not)* a shell command matching `git\s+push`
