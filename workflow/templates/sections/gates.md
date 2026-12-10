# Format: Gates

Written by the walkthrough stage (and the tweaks stage, after rerunning gates) under `## Gates` in the work-item note, from what the build queue recorded for the item (today `packet.ps1 -Write`, `Get-GateLines`; after the switch, `wst getGateResults`). It must match this format exactly: the validator compares it against the run record.

## Rules

1. One bullet per gate: the **latest** result the queue recorded for this item for that gate, and only this item's (results recorded for `master` or another item never count).
2. Order: by when each gate's latest result was recorded, oldest first.
3. Each bullet is ``- <result line> (on `<commit>`)``, where the result line is copied exactly as the queue wrote it, for example `knottyyoga Windows (pinned b4da168): 6371 passed`, and `<commit>` is the commit the gate ran on, as the queue recorded it (the short hash, 7 characters).
4. If that commit is not the branch's current `HEAD` (neither hash is a prefix of the other), the bullet ends instead `` (on `<commit>`; the branch has moved on since, so this needs a rerun) ``.
5. If the queue recorded no commit for a row, the bullet is just `- <result line>`.
6. If no gate has run for the item at all, the whole section is the one line `No gate has run on this item's branch yet.` (no bullet).
7. A failed gate is written as recorded, `FAILED:` and all. Never round, re-add or reword a count ("6,371", "about 6,400", "all passed" are all wrong), and never drop a failed gate or one that needs a rerun.
8. A raw `<` outside a code span becomes `\<` (a failing test's name can carry one).
9. Nothing else in the section: no commentary on the counts, no "Windows: N passed. Linux: M passed." summary line (that belongs in the hand-over and the completion summary).

## Example

All four knottyyoga gates on the branch's latest commit, `3f9c2ab`:

```markdown
## Gates

- knottyyoga Windows (pinned b4da168): 6371 passed (on `3f9c2ab`)
- knottyyoga Linux (pinned b4da168): 6371 passed (on `3f9c2ab`)
- knottyyoga ui Windows: 5361 passed (on `3f9c2ab`)
- knottyyoga ui Linux: 5361 passed (on `3f9c2ab`)

## Try it yourself
```

After a tweak moved the branch to `7c2e4f1` and only the Angular gates were rerun:

```markdown
## Gates

- knottyyoga Windows (pinned b4da168): 6371 passed (on `3f9c2ab`; the branch has moved on since, so this needs a rerun)
- knottyyoga Linux (pinned b4da168): 6371 passed (on `3f9c2ab`; the branch has moved on since, so this needs a rerun)
- knottyyoga ui Windows: 5363 passed (on `7c2e4f1`)
- knottyyoga ui Linux: 5363 passed (on `7c2e4f1`)
```

A failed gate, and a gate whose lint step failed:

```markdown
- knottyyoga Windows (pinned b4da168): FAILED: 1 of 6372 failed (PaymentHelperTest.DeclineCodeForUnknownProduct) (on `3f9c2ab`)
- knottyyoga ui Windows: FAILED: 5361 passed; lint failed (on `3f9c2ab`)
```

Nothing run yet:

```markdown
## Gates

No gate has run on this item's branch yet.
```

## Facts it must agree with

- Every result line, gate and commit comes from `wst getGateResults` for this item (today: the rows of `%LOCALAPPDATA%\workstation_tools\queue\results.log` whose item column is the item's name: started, stream, gate, exit code, minutes, result line, log, item, branch, commit). The validator compares each bullet with the latest row per gate, character for character.
- `HEAD` is `git rev-parse --short HEAD` in the item's slot worktree, read when the section is written.
- The counts and the `(pinned …)` honuware commit are the queue's, read from the gate's log with fixed patterns; a session never computes them.
