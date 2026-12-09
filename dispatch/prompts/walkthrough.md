# Stage 4: the walkthrough and review packet for {item}

1. Set up the slot for the walkthrough: `walkthrough.ps1 -Slot {folder} -Database -Server`, then `npm run serve:stream` in the UI folder.
2. Run the phase's walkthrough (in the plan doc, `{doc}`, phase **{phase}**) in Playwright, every step and every Expect word for word, on the blank database. Save a screenshot per step and the recording into `media/{item}/` in the work vault (`{vault}`), named by step.
3. **Look at every screenshot.** Fix what's wrong, commit, and run it again.
4. In the note: `## What I did and why` (each change, each choice made without asking and the setting for it, the gate counts on the branch), and `## Walkthrough` (each step's screenshot embedded as `![[media/{item}/<file>]]` with its Expect under it, and the recording).
5. Stop the server (`walkthrough.ps1 -Slot {folder} -Stop`).

Then set `packet_base_commit: {base_commit}` and `stage_state: done`.