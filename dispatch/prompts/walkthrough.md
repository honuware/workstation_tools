# Stage 4: the walkthrough and review packet for {item}

Mason reviews this phase from what you make here (plan D3): the recording, a screenshot per step with its Expects, and your account of what you did. The walkthrough checks **the doc** as well as the feature, so the doc's steps must work exactly as written.

1. **Not within 15 minutes of midnight:** a run that crosses midnight changes the day's figures halfway through, and the kit refuses to start after 11:45 PM. If it's that late, wait until after midnight.
2. **Set up the slot:** `C:\Users\mason\source\repos\workstation_tools\walkthrough.ps1 -Slot {folder} -Database -Server` (add `-Scheduler` if the phase needs the scheduler). Then, in the background, `npm run serve:stream` in the slot's UI folder: it serves against the real server (`-c development`) on the slot's port.
3. **Write the walkthrough script** at `{vault}\media\{item}\walkthrough.mjs`, with the kit (`C:\Users\mason\source\repos\workstation_tools\packet\walkthrough-kit.mjs`; its header shows the shape). It is a literal transcription of the phase's walkthrough in `{doc}`, phase **{phase}**:
   - one script line per written click, field, choice and wait, each with a comment quoting its doc step; a click, field or wait the doc doesn't have is a bug in the doc or in the script;
   - `walk.part` for each Part, `walk.step` for each step, `walk.expect` for **every** Expect, word for word, and `walk.shot` at each step worth seeing;
   - a window per person (`walk.newWindow('you')`, `walk.newWindow('kit')`), each with its own sign-in;
   - the slot's addresses from `WALK_BASE` and `WALK_SERVER`, never your own ports;
   - what a person can't do on cue (delete a cookie, a failing server answer, two tabs at the same moment) in its own Part, titled "shown by Playwright".
4. **Run it:** `C:\Users\mason\source\repos\workstation_tools\packet.ps1 -Item '{item}' -Run`. It makes `media/{item}/run-<n>/`: a screenshot per step, `walkthrough.mp4`, and `contact-sheet.jpg`.
5. **Look at every screenshot and the contact sheet** (read the images). A wrong or missing step in the doc, a bug, or something that looks wrong: fix it (the doc's step, or the code with its test, committed), and run again from step 2 on a fresh database. The last run comes after the last change to the doc or the code.
6. **The gates** on the branch's latest commit ({gates}), if they haven't run on it. Then `packet.ps1 -Item '{item}' -Write` fills the note's `## Walkthrough` and `## Gates`.
7. **Write** `## What I did and why`: each change and the plan items it ticks; each choice you made without asking, its reason, the setting for it (D10), and whether it's easy or hard to change later. And `## Try it yourself`: only what the recording can't show (payments with Square, email, timing), step by step; or "Nothing: the recording shows it all."
   Never write anyone's email address in the note. The seed's addresses show in the screenshots, which stay on this machine.
8. **Stop** the server (`walkthrough.ps1 -Slot {folder} -Stop`) and the `ng serve` you started.

Then set `packet_base_commit: {base_commit}` and `stage_state: done`.
