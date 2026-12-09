# Restack {item}

What it's built on, `{base}`, has moved to `{base_now}` since this branch was built from `{base_commit}` (D15).

1. `git rebase --onto {base_now} {base_commit} {branch}`, resolving conflicts in favour of both sides' intent. If a conflict was in a hot file, have the `hot-file-merge-check` agent check the rebased commits against the old ones, and fix what it finds.
2. Rebuild, and run **only the tests for the code that changed** (a `--gtest_filter` and the affected spec files), not the full gates: they run when the item reaches Mason and on the merged tree.
3. Set `base_commit: {base_now}` in the note, and `code_changed: true` if you had to change this item's own code (not only resolve a conflict mechanically), else `code_changed: false`.

Then set `stage_state: done`.