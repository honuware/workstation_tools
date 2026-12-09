# Stage 1: build {item}

Build the phase **{phase}** of the plan `{doc}`, in `{repo}`.

1. Read the phase in the plan doc, the repo's `CLAUDE.md`, and your notes (`MEMORY.md`). The branch starts from `{base}`{stack_line}. If the note has `## Options` saying Mason chose one, the branch already has that option's code: carry on with the rest of the phase from there.
2. Build it, with tests for every change, as the plan and CLAUDE.md ask. Tick the phase's checkboxes in the plan doc as each lands, with short *as built* notes, and change nothing else in the plan doc but one line each in shared lists (D5).
3. Run the repo's gates through the queue ({gates}) and fix what fails.
4. Write `## Hand-over` in the note: what you built, which plan items, the gate counts, and anything the fix and walkthrough stages should know.

Then set `stage_state: done`.

**A choice only Mason can make, that he'd want to see** (a layout, a flow, which page something lives on; D10's third kind): don't pick, and don't ask. Have the `decision-options` agent frame it (give it the phase, the choice and the files). If it says *show*:
1. Commit everything the build has so far: the options start from the branch as it is.
2. `powershell -NoProfile -File C:\Users\mason\source\repos\workstation_tools\options.ps1 -Item '{item}' -Question '<its question>' -A '<option A>' -B '<option B>' [-C '<option C>'] -Default '<letter>: <why>'` (two or three options).
3. Write in `## Hand-over` what's built so far and what's left after the choice; set `stage_state: done`, and stop. The dispatcher builds the options, asks Mason with a comparison note, and starts this stage again on the option he picks.
If it says *setting* or *engineering*, do that and carry on; if *ask*, write it under `## Decision needed` with the default, and carry on with the default.
