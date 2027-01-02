# {owner}'s tweaks for {item}

{owner} reviewed the packet and wrote what he'd like different: the unticked lines under `## Anything you'd like different?` in the note.

## Steps

1. **Back on the branch:** in `{folder}`, `git status --porcelain --untracked-files=no` must print nothing; then `git checkout {branch}`.
2. For **each unticked line**:
   1. make the change on the branch, with a test where it changes behaviour, and commit;
   2. tick its box, and write under it what you did (`templates\sections\tweaks.md`).
   If a line asks for something that isn't a tweak (a new feature, a different phase), don't build it: tick its box too, and write under it `Not done:` and why. Left unticked, it counts as an open tweak, and the item comes straight back to this stage.
   **A design suggestion {owner} ticked is one of his tweaks too:** each `- [x]` line under `## Design` that has no nested `Done in` or `Not done:` line yet. Make it the same way, and write the answer under it in the same words.
   **Record each in `## Opportunities for improvement`** (D18 §2b): one entry for each tweak line you worked on (kind `your tweak`) and each design suggestion (kind `a design suggestion you ticked`), quoting {owner}'s line word for word, with the commit and, for a tweak that changed what a screen shows, its step ids (`templates\sections\opportunities-for-improvement.md`). A tweak you didn't do (`Not done:`) is recorded too: the idea may still be a rule. Add the lines; never reword {owner}'s.
3. **If a tweak changed something visible**, show it:
   1. Change the walkthrough script (`{vault}\media\{item}\walkthrough.mjs`), and the doc's walkthrough in `{doc}`, wherever the tweak changed a step or an Expect. A visible change that no step shows gets a new step that shows it.
   2. Run the walkthrough again exactly as `prompts\walkthrough.md` steps 2 to 7 say (a desktop app's item, whose `walkthrough.mjs` starts `startAppWalkthrough`: `prompts\walkthrough-app.md` steps 2 to 5, with no database, server or site): a fresh `{database}`, the slot's server, `npm run serve:stream`, a new run folder, `record.mjs`. Look at the screenshots.
   3. Under each such tweak's line, put its screens before and after: the steps it changed, from the last run before this stage and the new run; a step that earlier run doesn't have gets its after screens only (`templates\sections\tweaks.md`). A tweak with several visible parts shows each of them (choosing and taking off, say): a test alone doesn't show one.
4. **Gates** through the queue (`wst gate {gates}`) if code changed; otherwise rerun only the affected tests.
5. **Update** `## Walkthrough` and `## Gates` to the new run and counts (`walkthrough.md`, `gates.md`), and add the tweaks to `## What I did and why`.
   **Leave `## Hand-over` exactly as it is,** also a part of it that is out of date or that an earlier try of this stage wrote: it isn't this stage's, and the closer is refused for any change to it. What the next session of this stage must know, if you stop before the close (too close to midnight, say), goes under the tweak's own line, and the session that finishes brings that line up to date.
6. **Stop** what you started, and **leave the slot:** `git checkout --detach`.
7. **Close:** `wst submitTweaks`.

## Rules

- **tweaks.R1 Every unticked line gets an answer:** ticked, with what was done under it, or why not. *(check: command C1)*
- **tweaks.R2 A visible change is shown,** before and after. *(check: judge C4)*
- **tweaks.R3 Only what {owner} asked for.** *(check: judge C5)*
- **tweaks.R4 Every tweak is recorded for learning,** word for word, in `## Opportunities for improvement`. *(check: command C7)*

Plus `common.md`'s rules.

## Done when

- C1 *(command)* `wst check tweaks-answered`: every line under `## Anything you'd like different?` is ticked, done or not, and has a nested line starting ``Done in `` or `Not done:`; every ticked `- [x]` suggestion under `## Design` has a nested line starting ``Done in `` or `Not done:`.
- C2 *(command)* `wst check gates-if-changed`: if the code changed since the stage started, the gates passed on the last commit.
- C3 *(command)* `wst check packet` and `wst check run --newer`: the packet is the latest run (as in the walkthrough stage), and that run is newer than the last commit and the last change to `{doc}`.
- C4 *(judge)* Each tweak that changed what a screen shows has before and after screenshots under it, of the steps it changed. Before is the last run made before this stage started, or a run in this stage of the code as it was then; an earlier try of this stage, which has the tweak already, isn't one. A step that the last run before this stage doesn't have (a new step) needs its after screenshots only. A tweak whose diff changes only what the AI model reads (its instructions, a tool's or field's description, or the data and notes a tool's answer gives the model and no person sees) changes no screen by this criterion, as the walkthrough's stand-in model would only act out an answer: it needs no screenshots when its line says that, names the test, and says whether it was tried on the real model. Nor does a tweak whose diff only raises or lowers a limit that the real model alone meets (how long its reply may be, set here or by the library version pinned) need any, as the stand-in has no such limit and its screens would be staged: its line says what a person would see change and why no walkthrough can show it, names the test of the limit, and says whether it was tried on the real model. Any other change to what the site or a tool itself does or shows to a person (a card, a page, a message, what it saves, or a report it opens and the rows in it) is never one of these.
- C5 *(judge)* The diff since the stage started does what the ticked lines ask, and nothing they don't.
- C6 *(command)* `wst check slot-idle`: nothing listens on `{server_port}` or `{ng_serve_port}`, and `{folder}` is detached.
- C7 *(command)* `wst check opportunities --note "{note}"`: each tweak line and each ticked design suggestion that this stage worked on has an entry in `## Opportunities for improvement` quoting it word for word, with its kind.
