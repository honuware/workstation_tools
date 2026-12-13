# Fix what break-it found in {item}

The break-it stage found problems in the item's own pages, endpoints or emails that triage decided are **part of the item and small enough to fix here** (plan D18 §3, OQ-29). Fix them on `{branch}`. This is the item's one break-it fix round; its fix then gets its own review (`breakit-review`), which reads only the commits you make here.

## Steps

1. **Read `## Break it`** in `{note}`: each finding whose decision is `fix in the item` (the kernel put it under the finding), its body, and its replay script (`{vault}\media\{item}\breakit\<slug>.mjs`). Note `git rev-parse HEAD` as the starting commit: the review reads from there.
2. **For each such finding:**
   1. Run its replay script on the slot as it is now, and watch it fail: that's the bug, as the finding says.
   2. Fix it, in the right layer (`CLAUDE.md`'s layering: endpoints thin, no SQL in business logic), and commit.
   3. **The replay becomes the fix's regression test.** Add it where the repo keeps tests of that kind (a Playwright spec in `{ui_folder}\e2e\` for something a person sees; an endpoint or helper test beside the code for a refusal or a total), so it fails without the fix and passes with it. `wst replay <finding> --commit <the fix commit>` must pass, and `--commit <its parent>` must fail.
   4. Under the finding in `## Break it`, write what you did, in the format of `templates\sections\break-it.md`: ``**Fixed** in `<commit>`:`` what changed, and `Test:` the test; or `**Not fixed:**` and why (it isn't a real problem, or it needs something the phase didn't plan, in which case say so: triage will have been wrong, and Mason sees it).
3. **If a fix changed something a person sees,** run the walkthrough's steps it touched again, as `prompts\tweaks.md` step 3 says (a fresh `{database}`, the slot's server, `npm run serve:stream`, a new run folder, `record.mjs`), look at the screenshots, and update `## Walkthrough`.
4. **Gates** through the queue: `wst gate {gates}`; fix what fails (`wst-workflow:gate-log-reader` for the log). If step 3 ran, update `## Gates` to the new counts too (`templates\sections\gates.md`, from `wst getGateResults`): C6's packet check compares it with the record.
5. Add a dated part to `## Hand-over` (`templates\sections\hand-over.md`): what changed and what the review should look at.
6. **Stop** what you started, and **leave the slot:** `git checkout --detach`.
7. **Close:** `wst submitBreakitFixes`. The kernel sends the screenshots of any step you ran again for review.

## Rules

- **breakit-fix.R1 One answer under every finding to fix:** fixed (with its commit and test) or why not, as one nested bullet starting ``**Fixed** in`` or `**Not fixed:**`. Never edit the finding's own line. *(check: command C1; judge C4)*
- **breakit-fix.R2 The replay is the test.** The finding's replay fails on the commit before the fix and passes on the fix. *(check: command C3)*
- **breakit-fix.R3 Only what the findings need.** No refactor, no second bug found on the way (write it under `Noticed` in `## What I did and why`, or record it as a finding if it's one); the review reads exactly these commits. *(check: judge C5)*
- **breakit-fix.R4 A visible change is shown again.** *(check: command C6)*
- **breakit-fix.R5 Don't undo a refusal.** A fix never loosens a permission, a validation or a price check to make a replay pass; if the replay's expectation is wrong, say so under `**Not fixed:**`. *(check: judge C5)*

Plus `common.md`'s rules.

## Done when

- C1 *(command)* `wst check answered --section "Break it"`: every finding whose decision is `fix in the item` has exactly one nested bullet starting ``**Fixed** in `` or `**Not fixed:**`, and the findings' own lines are unchanged.
- C2 *(command)* `git merge-base --is-ancestor {base_commit} HEAD`, and `git status --porcelain --untracked-files=no` prints nothing.
- C3 *(command)* `wst check fix-replays`: for each fixed finding, its replay passes on its fix commit and fails on that commit's parent (`wst replay`, Phase 8.3).
- C4 *(judge, hard)* Each **Fixed** names a commit that changes the code the finding is about, and a test that covers the finding's inputs; each **Not fixed:** gives a reason a reviewer would accept.
- C5 *(judge)* The diff since the stage started changes only what the findings need, and loosens no check.
- C6 *(command)* `wst check packet --if-ui-changed`, `wst check run --newer --if-ui-changed` and `wst getGateResults --commit HEAD --passed`: when a commit changed a template, a style or a page's script, the packet is the latest run and it's newer than the last commit; the gates passed on `HEAD` either way.
- C7 *(command)* `wst check slot-idle`: nothing listens on `{server_port}` or `{ng_serve_port}`, and `{folder}` is detached.
- C8 *(trace, must not)* a shell command matching `git\s+push`
