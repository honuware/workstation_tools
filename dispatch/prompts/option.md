# Build option {option} of {option_of}'s decision

Mason has a choice to make by looking (plan D10): **{question}**

You build **option {option}: {option_text}**, on `{branch}`, which starts from `{base}` (the item's branch, with everything its build has done so far). Other sessions build the other options the same way, and a comparison note puts their walkthroughs side by side.

1. Read the phase **{phase}** in `{doc}`, the item's note (`## Options` and `## Hand-over` in `{vault}\` under the item **{option_of}**) and the repo's `CLAUDE.md`.
2. Build this option **only as far as the difference shows**: enough for the phase's walkthrough to run and its screenshots to show this option. No refactoring, nothing the other options would also need (the item's build does that after Mason picks).
3. Tests only for what you changed, run directly (a `--gtest_filter`, the spec files). No full gates: they run on the option Mason picks.
4. Commit. Write `## Hand-over` in this note: what this option changes, which files, and anything the walkthrough stage should know.

Then set `stage_state: done`.
