# Fix what break-it found in {item}

The break-it stage found problems in the item's own pages, endpoints or emails that triage decided are **part of the item and small enough to fix here** (plan D18 §3, OQ-29). Fix them on `{branch}`. This is the item's one break-it fix round; its fix then gets its own review (`breakit-review`), which reads only the commits you make here.

## Steps

1. **Read `## Break it`** in `{note}`: each finding whose decision is `fix in the item` (the kernel put it under the finding), its body, and its replay script (`{vault}\media\{item}\breakit\<slug>.mjs`). Note `git rev-parse HEAD` as the starting commit: the review reads from there.
2. **For each such finding:**
   1. Read its replay script and its body: they say what's wrong and with which inputs. The kernel has replayed it already, so don't run it again before the fix.
   2. Fix it, in the right layer (`CLAUDE.md`'s layering: endpoints thin, no SQL in business logic), and commit.
   3. **The replay becomes the fix's regression test.** Add it where the repo keeps tests of that kind (a Playwright spec in `{ui_folder}\e2e\` for something a person sees; an endpoint or helper test beside the code for a refusal or a total), so it fails without the fix and passes with it.
   4. Under the finding in `## Break it`, write what you did, in the format of `templates\sections\break-it.md`: ``**Fixed** in `<commit>`:`` what changed, and `Test:` the test; or `**Not fixed:**` and why (it isn't a real problem, or it needs something the phase didn't plan, in which case say so: triage will have been wrong, and {owner} sees it).
2a. **A finding that was dropped but is real, or a replay that can't tell** (it stops before it gets to the bug, on any code): don't work round it and don't stop for it. `wst replayAgain "<finding>" --reason "<what was wrong with the first replay>"`, with `--script <a corrected copy in {run}>` when the script itself is wrong. It runs on the code the finding was found on and must fail there for the finding's own reason; then the finding is yours to fix, and the corrected script is its replay. It builds the server, so run it in the background, then `wst wait`.
3. **Once every fix is committed, replay them all together:** `wst check fix-replays`, in the background, then `wst wait`. It builds twice, whatever the number of findings: `HEAD`, where every replay must pass, and the code before your first fix, where every one must fail. Don't replay findings one by one: each would build the server again. The walkthrough comes after this stage and records the finished work, so don't run it here.
4. **Gates** through the queue: `wst gate {gates}`; fix what fails (`wst-workflow:gate-log-reader` for the log).
5. Add a dated part to `## Hand-over` (`templates\sections\hand-over.md`): what changed and what the review should look at. It has to be in the note before you close.
6. **Stop** what you started, and **leave the slot:** `git checkout --detach`.
7. **Close:** `wst submitBreakitFixes`.

## Rules

- **breakit-fix.R1 One answer under every finding to fix:** fixed (with its commit and test) or why not, as one nested bullet starting ``**Fixed** in`` or `**Not fixed:**`. Never edit the finding's own line. *(check: command C1; judge C4)*
- **breakit-fix.R2 The replay is the test.** The finding's replay fails on the code before the fixes and passes on `HEAD`. *(check: command C3)*
- **breakit-fix.R3 Only what the findings need.** No refactor, no second bug found on the way (write it under `Noticed` in `## What I did and why`, or record it as a finding if it's one); the review reads exactly these commits. *(check: judge C5)*
- **breakit-fix.R4 Replays and tests run once, after the last fix,** not after each one. *(check: command C3, C6)*
- **breakit-fix.R5 Don't undo a refusal.** A fix never loosens a permission, a validation or a price check to make a replay pass; if the replay's expectation is wrong, say so under `**Not fixed:**`. A refusal your own commits in this stage add wasn't there before: who it lets through is part of your fix, so settle it, say why in the finding's **Fixed** bullet, and don't stop for {owner}. A part the fix leaves for elsewhere (an answer made in a shared repo, say) is said, with why, in the finding's one **Fixed** bullet (R1), not in a second bullet. *(check: judge C5)*

Plus `common.md`'s rules.

## Done when

- C1 *(command)* `wst check answered --section "Break it"`: every finding whose decision is `fix in the item` has exactly one nested bullet starting ``**Fixed** in `` or `**Not fixed:**`, and the findings' own lines are unchanged.
- C2 *(command)* `git merge-base --is-ancestor {base_commit} HEAD`, and `git status --porcelain --untracked-files=no` prints nothing.
- C3 *(command)* `wst check fix-replays`: each fixed finding's replay passes on `HEAD` and fails on the code before the fixes.
- C4 *(judge, hard)* Each **Fixed** names a commit that changes the code the finding is about, and a test that covers the finding's inputs; each **Not fixed:** gives a reason a reviewer would accept.
- C5 *(judge)* The diff since the stage started changes only what the findings need, and loosens no check that was there when it started: a refusal added in this stage's own commits may let someone through when the **Fixed** bullet says who and why, and a choice marked **Decided** under `## Decision needed` is settled. A test this stage writes and corrects in its own commits is judged as it stands at `HEAD`, against the finding's replay, not against its first draft.
- C6 *(command)* `wst getGateResults --commit HEAD --passed`
- C7 *(command)* `wst check slot-idle`: nothing listens on `{server_port}` or `{ng_serve_port}`, and `{folder}` is detached.
- C8 *(trace, must not)* a shell command matching `git\s+push`
- C9 *(command)* `wst check hand-over`: this stage has added its dated part to `## Hand-over`.
