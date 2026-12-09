# Stage 2: code review of {item}

Review the changes on `{branch}` against `{base}` (the commit it was built from is `{base_commit}`): `git diff {base_commit}...HEAD`, and the files around them. Check them against what the plan asks for: the phase **{phase}** of `{doc}` (read that phase's text only).

Read nothing else in the work-item note: the review must not see how the code was meant to work, only what it does (D13).

For each real problem (a bug, a broken rule from `CLAUDE.md`, a missing test for changed behaviour, something the plan asked for that isn't there), write one entry under `## Review findings` in the note: the file and line, and what goes wrong, with the inputs that show it. No style preferences. If you find nothing, write "Nothing found." there.

Then set `findings:` to the number of findings and `stage_state: done`.