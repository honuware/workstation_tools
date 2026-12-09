# Stage 6: merge {item}

Mason has signed it off. `merge_item.ps1 -Item '{item}' -Prepare` has merged `{branch}` into `{main}` in this worktree (a detached HEAD){conflict_line}.

1. If you resolved a conflict in a hot file, have the `hot-file-merge-check` agent check the merge commit, and fix what it finds. Run the gates on the merged tree through the queue ({gates}); fix only what the merge broke, as commits on top.
2. Write the completion summary (OQ-19): a JSON file with `built`, `choices`, `review`, `tweaks` and `gates` (each a list of short lines), then `merge_item.ps1 -Item '{item}' -Summary <file>`. It goes under the phase in the plan doc.
3. `merge_item.ps1 -Item '{item}' -Finish` fast-forwards `{main}` and Mason's checkout to the merge, and frees the branch.

Then set `stage_state: done`.