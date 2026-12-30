# Format: Break it

Written under `## Break it` in the work-item note (plan D18 §3). The break-it stage writes `{run}\breakit.md` in this format and `submitBreakit --file` copies it in (an explore run's `explore.md` has the same format with one persona). Afterwards the kernel adds each finding and triage's decision; the break-it fix and its review write under each finding. It must match this format exactly: the validator compares it against the run record.

## Rules

1. Top to bottom, one blank line between blocks:
   1. The italic header line: `*Break it, <M/d/yyyy h:mm AM/PM>: personas <n, n and n>, <attempts> attempts, <findings> findings, <gaps> gaps.*` The numbers are counts of the plan items, the `wst recordFinding` calls that were accepted, and the entries under `### Gaps`. A refused duplicate isn't counted, unless an earlier run of this stage recorded it (it's listed); nor is one replaced with `--replaces`.
   2. `**Surface:**` and a bullet each for `page <route>`, `endpoint <method> <path>` and `email <template>` from `surface.md`, or `none` after a group with nothing. Nothing at all changed a user can reach: the whole section is the one line `Nothing a user can reach changed.`
   3. One `### Persona <n>: <name>` block for each persona played, in numeric order. Under it, `**Plan**` then a numbered list, then `**Result**` then a numbered list with the same numbers.
   4. `### Findings`, a list of the findings recorded (below).
   5. `### Gaps`, only if there are any (`gap-note.md`'s entry format).
2. **A plan item** is one line, specific to the item: what the person tries, the surface line it aims at in backticks, and what would count as a finding. *"Double-click **Pay** on the new confirm step (`page /my/membership`): a second charge, or a second booking."*
3. **A result** starts with one of: `held:` (it did what it should, including a proper refusal) and what it did; `broke:` the finding's number (`B2`) and the inputs that show it; `couldn't try:` and why.
   - Something found outside the planned attempts (a console error on opening the page, a crash seen in passing) is added to that persona's **Plan** as its next number, marked `*(seen in passing)*`, with a `broke:` result under the same number. Never an unnumbered line, and never tacked onto another attempt's `held:` line: every finding has its own numbered `broke` result.
4. **A finding** is one top-level bullet: ``- **B<n>.** `<kind>` `<page>` `<element>`: [[<the finding note's name>]]``, numbered from 1 in the order recorded, then the title as the note has it. The kernel adds, nested under it, triage's decision as `- Decision: ` and one of `fix in the item`, `new work item [[<name>]] at <priority>`, `dropped: did not reproduce`, `duplicate of [[<finding>]]`, or `waiting for the night cap`, with `because` and the reason in one sentence. A finding of kind `security` also says `Told at once.`
5. **The fix stage** writes, under a finding whose decision is `fix in the item`, one nested bullet starting ``**Fixed** in `<commit>`:`` what changed, then `Test:` and the test (the replay script's conversion, with where it lives), or `**Not fixed:**` and why. Never edits the finding's own line.
6. **The review of that fix** adds its findings under the finding they're about, as `review-findings.md` does (`- **Finding N.**` in a nested bullet), and the fix stage's second pass answers each the same way. A second round starts a line `**Round 2, <M/d/yyyy>:**`.
7. The owner may write a line under any finding starting `<name>-` (the owner's name and a dash); no stage edits it. It is read at the merge (kind `a finding you disagreed with`).
8. **Skipped:** an item that reached the stage with nothing to try writes the one line above. An item that went on without it (the stage stopped, or a budget ran out) says so as the section's first line: `**Not completed:** <why>. <what was tried>`.
9. Never anyone's email address (`person@example.com` at most); never a raw `<` outside a code span (`\<`). Commits are 7 characters in backticks; dates M/d/yyyy.

## Example

After the break-it stage and triage:

```markdown
## Break it

*Break it, 12/10/2026 11:42 PM: personas 2, 3 and 6, 21 attempts, 2 findings, 1 gap.*

**Surface:**
- `page /my/membership`
- `page /my/membership/change`
- `endpoint POST /api/subscription/upgrade`
- `email upgrade_confirmation`

### Persona 2: A member who makes mistakes

**Plan**
1. Double-click **Confirm** on the upgrade panel (`page /my/membership/change`): two charges, or a second upgrade.
2. Press Back after **Confirm** answers and press **Confirm** again (`page /my/membership/change`): the upgrade repeated.
3. Refresh the page in the middle of **Confirming...** (`endpoint POST /api/subscription/upgrade`): the member charged and still shown the old tier.

**Result**
1. held: the second click did nothing; one charge in Square's sandbox.
2. broke: B1. After Back the panel was still open with **Confirm** enabled, and a second **Confirm** answered 400 "Already on this membership" with no explanation of the charge.
3. held: the page showed the new tier after the refresh.

### Persona 3: A hostile member with an account

**Plan**
1. Change the subscription id in the upgrade request to another member's (`endpoint POST /api/subscription/upgrade`): their membership upgraded or shown.
2. Send a price of 1 cent in the request body (`endpoint POST /api/subscription/upgrade`): a charge of 1 cent.

**Result**
1. broke: B2. The upgrade answered 200 and moved the other member's seat to the new tier.
2. held: the price in the body was ignored.

### Persona 6: A keyboard-only or screen-reader user

**Plan**
1. Tab through the **Change membership** panel (`page /my/membership/change`): a control with no focus outline, or a trap.

**Result**
1. held: every control took focus in reading order.

### Findings
- **B1.** `friction` `/my/membership/change` `button:Confirm`: [[2026-12-10 friction After Back the Confirm button is still live]]
  - Decision: new work item [[Confirm stays live after Back]] at 4 Low, because the fix is a change of flow (the panel must close on Back), not a small fix on the page the item changed.
- **B2.** `security` `/api/subscription/upgrade` `field:subscription_id`: [[2026-12-10 security Another member's subscription can be upgraded]]
  - Decision: fix in the item, because the endpoint is in the item's surface and the fix is one ownership check. Told at once.
  - **Fixed** in `4be07a1`: `SubscriptionHelper::Upgrade` refuses a subscription the caller doesn't own with 404. Test: `SubscriptionUpgradeEndpointTest.AnotherMembersSubscriptionIs404`.

### Gaps
- No way to see what an upgrade would have charged without starting it twice.
```

Nothing a user can reach changed:

```markdown
## Break it

Nothing a user can reach changed.
```

## Facts it must agree with

- The header's numbers equal the plan items counted, the findings recorded in the run's `wst.jsonl` and accepted, and the gap entries.
- Each persona block is one of the personas the stage was told to play (2, 3 and 6 in an item; the one `{persona}` in an explore run), in numeric order.
- Every `B<n>` named in a result is in `### Findings`, and every finding there is the finding note of that name in `Findings\` with the same kind, page and element.
- Each decision line matches the finding note's `decision` property, and a `new work item` names a note that exists with the priority triage's rules give the kind.
- Each ``**Fixed** in `<commit>` `` is on the branch after the review's commit and changes the finding's file or its test, and `wst check fix-replays` says its replay passes on `HEAD` and fails on the code before the fixes.
- No finding has `reproduced: not reproduced` and appears here except as `dropped: did not reproduce`.
