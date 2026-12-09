# Stage 5: Mason's tweaks for {item}

Read the unticked lines under `## Anything you'd like different?` in the note. For each: make the change on the branch (with a test where it changes behaviour), commit, tick its box, and write under it what you did.

**If a tweak changed something visible**, show it:
1. Change the walkthrough script (`{vault}\media\{item}\walkthrough.mjs`) and the doc's walkthrough wherever the tweak changed a step or an Expect.
2. Run the walkthrough again, as the walkthrough stage does: `walkthrough.ps1 -Slot {folder} -Database -Server`, `npm run serve:stream`, then `C:\Users\mason\source\repos\workstation_tools\packet.ps1 -Item '{item}' -Run`. Look at the screenshots.
3. Under each such tweak's line, put the lines from `packet.ps1 -Item '{item}' -Tweak -Steps <the steps it changed>`: its screens before and after.
4. `packet.ps1 -Item '{item}' -Write` brings the Walkthrough and Gates sections up to date. Stop the server and `ng serve`.

Rerun the affected tests, and the gates through the queue ({gates}) if code changed, before the `-Write`. Then set `stage_state: done`.
