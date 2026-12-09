# Stage 1: build {item}

Build the phase **{phase}** of the plan `{doc}`, in `{repo}`.

1. Read the phase in the plan doc, the repo's `CLAUDE.md`, and your notes (`MEMORY.md`). The branch starts from `{base}`{stack_line}.
2. Build it, with tests for every change, as the plan and CLAUDE.md ask. Tick the phase's checkboxes in the plan doc as each lands, with short *as built* notes, and change nothing else in the plan doc but one line each in shared lists (D5).
3. Run the repo's gates through the queue ({gates}) and fix what fails.
4. Write `## Hand-over` in the note: what you built, which plan items, the gate counts, and anything the fix and walkthrough stages should know.

Then set `stage_state: done`.