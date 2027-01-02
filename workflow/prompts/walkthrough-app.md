# The walkthrough of a desktop app, and the review packet, for {item}

{owner} reviews this phase from what you make here (plan D3): the recording, a screenshot per step with its Expects, and your account of what you did. The program is the slot's own build of the app, on its made-up demo data, in a container with no screen and no network: it can't reach a real account, camera, OBS or site. The walkthrough checks **the doc** as well as the feature, so the doc's steps must work exactly as written.

## Steps

1. **Not from 11:45 PM to midnight:** the kit refuses to start then. In those 15 minutes only, end the session with `wst escalateToHuman --retry-after 00:01 --reason "too close to midnight"`.
2. **Build the app** from what's in `{folder}` now: `{build_app}` (in the build queue, into the slot's own build volume).
3. **Write the walkthrough script** at `{vault}\media\{item}\walkthrough.mjs`, with the app kit (`{tools}\packet\app-kit.mjs`; its header shows the shape, and the plan's W19 lists what the app can be told to do). It is a literal transcription of the walkthrough in `{doc}`, phase **{phase}**. If that phase has none (or `{doc}` is `none`), write one first, in the phase before its **Done when**: Parts, numbered steps with the exact words on each button, and an Expect for every result a person would look for. It covers every page and dialog this item added or changed, and what happens when something goes wrong that the demo can show.
   - one script line per written click, field, choice and wait, each with a comment quoting its doc step;
   - `walk.part` for each Part, `walk.step` for each step, `walk.expect` for **every** Expect, word for word, and `walk.shot` at each step worth seeing;
   - an Expect asks the app (`app.sees`, `app.control`), never `true`;
   - start with `startAppWalkthrough({ out: process.env.WALK_OUT, slotFolder: process.env.WALK_SLOT })` from `await import(process.env.WALK_KIT)`, and end with `process.exit(await walk.finish())`.
4. **Rehearse it first:** step 4.1's command with `WALK_REHEARSAL=1` and `WALK_OUT` = `{vault}\media\{item}\rehearsal`. Fix the script, the doc or the code and rehearse again until every Expect holds and its screenshots look right, and `wst check expects --rehearsal --doc "{doc}" --phase "{phase}"` passes (skip it for an item with no plan doc): it names every Expect of the plan that your script doesn't have word for word, before a full run is spent on it. Then **run it in full** into a new run folder, `{vault}\media\{item}\run-<n>`, where `<n>` is one more than the highest existing `run-` number (1 if none):
   0. **Before anything else,** `wst check keep-phase --folder <the run folder>`: it keeps the phase's text from `{doc}` as it stands now. Skip it for an item with no plan doc.
   1. `node --no-warnings --experimental-strip-types {vault}\media\{item}\walkthrough.mjs`, with these in its environment: `WALK_OUT` = the run folder; `WALK_SLOT` = `{folder}`; `WALK_KIT` = the `file:///` URL of `{tools}\packet\app-kit.mjs`.
   2. It must leave `walkthrough.json` in the run folder; if it doesn't, the run stopped early: find out why, fix, and run again.
   3. `node --no-warnings --experimental-strip-types {tools}\packet\record.mjs <the run folder>` cuts `walkthrough.mp4` and `contact-sheet.jpg`.
   4. `wst check run --newer` straight away.
5. **Look at every screenshot and the contact sheet** (read the images), as the person who will use this app: words cut off, controls that overlap or don't line up, a page that says nothing about what to do next, a problem told in words a person wouldn't know. A wrong or missing step in the doc, a bug, or something that looks wrong: fix it (the doc's step, or the code with its test, committed), and go again from step 2. The last run comes after the last change to the doc or the code.
   *An option of a decision* walks the same phase as the other options, so an Expect may be one this option can't meet, because of the very difference being chosen between. Don't change it in `{doc}` and never mark it held: let the run show it not held, and name it in this note's `## Hand-over`, in a `**Walkthrough, <M/d/yyyy>:**` block, one line each: `- **Not in this option:** <step id>: <the Expect, word for word> <why this option can't meet it>`. A fault this option could mend is mended.
6. **Gates** on the branch's latest commit, if they haven't run on it: `wst gate {gates}`.
7. **Write the note's sections**, each in its format in `templates\sections\`:
   - `## Walkthrough`: the recording, then each step's screenshots with its Expect lines and whether each held, from the latest run's `walkthrough.json` (`walkthrough.md`);
   - `## Gates`: each gate's count on this branch and the commit it ran on, from `wst getGateResults` (`gates.md`);
   - `## What I did and why`: each change and the plan items it ticks; each choice you made without asking, its reason, the setting for it (D10), and whether it's easy or hard to change later (`what-i-did-and-why.md`);
   - `## Try it yourself`: what the demo can't show (real cameras, OBS, YouTube, sound), step by step on {owner}'s PC, each with what to look for; or "Nothing: the recording shows it all." (`try-it-yourself.md`).
   - `## Opportunities for improvement` (D18 §2b): one entry for each code commit you made in step 5 because the walkthrough caught it, kind `caught by the walkthrough`, with the step id, what was wrong and the commit (`templates\sections\opportunities-for-improvement.md`). A walkthrough that caught nothing writes nothing here.
   **Leave `## Hand-over` exactly as it is** (only an option of a decision writes there, as said above): it isn't this stage's, and the closer is refused for any change to it. What {owner} should know goes in `## What I did and why`.
8. **Report:** `wst report --changed-steps 0`. The design check compares web pages at many sizes, so there's none for the app: step 5's look is what there is.
9. **Leave the slot:** the kit closes the app itself; then `git checkout --detach` in `{folder}`.
10. **Close:** `wst submitWalkthrough`.

## Rules

- **walkthrough-app.R1 Only the demo.** The app is started by the kit or `slot-app.mts`, never on real settings. *(check: trace, must not: a run of the app without `--demo`)*
- **walkthrough-app.R2 The script is a literal transcription,** every Expect word for word. *(check: command C3; judge C6)*
- **walkthrough-app.R3 The last run comes after the last change** to the doc or the code. *(check: command C4)*
- **walkthrough-app.R4 Look at the screenshots.** *(check: trace, must: a Read of the run's `contact-sheet.jpg` and of each step's screenshot)*
- **walkthrough-app.R5 Facts from the run.** Each Expect's result in the note is the run's, and each count is the queue's. *(check: command C5)*
- **walkthrough-app.R6 The kit belongs to `workstation_tools`:** never change it from here. A fault in it: `wst escalateToHuman` with what it did and what it should do. *(check: trace, must not: an edit of a file under `{tools}`)*

Plus `common.md`'s rules.

## Done when

- C1 *(command)* `wst check run --files`: the latest `run-<n>` folder has `walkthrough.json`, `walkthrough.mp4` and `contact-sheet.jpg`.
- C2 *(command)* `wst check run --all-held`: every Expect in the latest `walkthrough.json` held (except, in an option of a decision, one its `## Hand-over` names under `**Not in this option:**`, step 5).
- C3 *(command)* `wst check expects --doc "{doc}" --phase "{phase}"`: every Expect in the phase's walkthrough appears in the latest run, word for word, in order (no plan doc: the run has Expects of its own).
- C4 *(command)* `wst check run --newer`: the latest run started after the last commit on `{branch}`, and after `{doc}` was last changed or its phase is as the run walked it.
- C5 *(command)* `wst check packet`: `## Walkthrough` is the latest run as `walkthrough.md` lays it out, and `## Gates` matches `wst getGateResults`.
- C6 *(judge, hard)* The walkthrough shows every page and dialog the item added or changed, and each Expect in `walkthrough.mjs` is answered by the app (what it shows, or a control's state), never by a constant.
- C7 *(judge, hard)* `## What I did and why` names each change and the plan items it ticks, and each choice made without asking with its reason and setting; `## Try it yourself` says how to try what the demo can't show, or that there's nothing.
- C8 *(command)* `wst check slot-idle`: nothing listens on the slot's ports, and `{folder}` is detached.
- C9 *(trace, must not)* a shell command matching `git\s+push`
- C10 *(judge, hard; only: option)* Each `**Not in this option:**` line in `## Hand-over` names an Expect that can't hold because of what `{option_text}` itself is, and says so truly by the run's record; none is a fault this option could mend and still be this option. No such line passes.
