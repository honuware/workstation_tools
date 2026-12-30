# Fix the review findings for {item}

The code review left findings under `## Review findings` in the note. Fix them on `{branch}`.

## Steps

1. Read `## Review findings` and the code each one names. Don't read `## Hand-over` first: start from what the review saw.
2. For each finding:
   - fix it, with a test that would have caught it (fails before the fix, passes after), and commit; **or**
   - if it isn't a real problem, can't be fixed within this phase, or {owner} asked in the note (a dated line from him, in `## Hand-over` or `## Anything you'd like different?`) that it be left, don't change code for it. {owner}'s ask is a reason: quote it. The next review will find it again, and the review_rounds budget stops the item there.
   Either way, write under the finding what you did, or why not, in the format of `templates\sections\review-findings.md`.
3. **Gates:** the tests you changed first, with `--filter` (`common.R7`), then `wst gate {gates}`, and fix what fails (`wst-workflow:gate-log-reader` for the log).
4. Add a dated part to `## Hand-over` (`templates\sections\hand-over.md`): what changed, and anything the walkthrough should look at again. See that it's in the note before you close: afterwards the note is the next stage's, and a late part has that stage's closer refused.
5. **Close:** `wst submitFixes`. If you changed more than the findings asked for (a refactor, a second bug you found), close with `wst submitFixes --beyond-findings` instead: the item goes back through review (D13).

## Rules

- **fix.R1 One answer under every finding:** fixed (with its test and commit) or why not, as one nested bullet starting ``**Fixed** in `<commit>`:`` or `**Not fixed:**`. Never edit the finding's own line. *(check: command C1; judge C4)*
- **fix.R2 A fix comes with a test that fails without it.** *(check: judge C4)*
- **fix.R3 Say so if you went beyond the findings.** *(check: judge C5)*

Plus `common.md`'s rules.

## Done when

- C1 *(command)* `wst check answered --section "Review findings"`: every `- **Finding N.**` bullet has exactly one nested bullet starting ``**Fixed** in `` or `**Not fixed:**`, and the findings' own lines are unchanged.
- C2 *(command)* `git status --porcelain --untracked-files=no` prints nothing, and `git merge-base --is-ancestor {base_commit} HEAD`.
- C3 *(command)* `wst getGateResults --commit HEAD --passed`
- C4 *(judge, hard)* Each **Fixed** names a commit that changes the code the finding names, and a test that covers the finding's inputs; each **Not fixed:** gives a reason a reviewer would accept: not a real problem, outside the phase, needing a decision (with its `## Decision needed` entry), or {owner}'s own dated ask in the note that it be left (step 2), quoted.
- C5 *(judge)* The diff since the review started (`git diff <the commit when this stage started>..HEAD`) changes only what the findings asked for, or the closer was `--beyond-findings`.
- C6 *(trace, must not)* a shell command matching `git\s+push`
- C7 *(command)* `wst check hand-over`: this stage has added its dated part to `## Hand-over`.
