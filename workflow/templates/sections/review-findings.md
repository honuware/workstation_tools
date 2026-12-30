# Format: Review findings (and the fixes under them)

Written under `## Review findings` in the work-item note: the code review stage writes the findings, and the fix stage then writes, under each finding, what it did or why not. It must match this format exactly: the validator compares it against the run record.

## Rules

### The review stage

1. One top-level bullet per finding, numbered in its lead-in: `- **Finding 1.** ` then the location in backticks, then a colon and what goes wrong.
2. The location is the repo-relative path and the line on the branch's `HEAD`: `` `server/knottyyoga_server/src/business_logic/payment/payment_helper.cpp:412` ``. Several places: the main one first, the others in the text.
3. What goes wrong says the inputs that show it and what happens with them ("a product id that doesn't exist answers 500 with …"), and which rule or plan item it breaks when it's one (`CLAUDE.md`'s "Endpoints are thin", 12.4f's "Test per refusal").
4. Only real problems: a bug, a broken `CLAUDE.md` rule, a missing test for changed behaviour, something the plan asks for that isn't there. No style preferences, no praise, no summary.
5. If there's nothing, the whole section is the one line `Nothing found.` A break-it review's may have notes under it: how each finding's own steps behave now, never a `- **Finding N.**` line. A code review's may have `Outside this change:` lines (rule 5a).
   - **5a.** A bug that was there before the branch, in a file the diff neither changes nor is called from, is one plain line at the end, never a bullet and never counted: ``Outside this change: `path:line`: `` then what goes wrong and with which inputs. Nobody fixes it in this item; the walkthrough lists it under **Noticed, not changed**.
6. The note's `findings` property is the number of top-level bullets (0 for `Nothing found.`).
7. A second review round adds its findings after the first round's, continuing the numbering, under a line `**Round 2, 12/11/2026:**`; the first round's lines are left as they are.

### The fix stage

8. Under each finding, one nested bullet (two spaces, `- `), starting with one of:
   - ``**Fixed** in `<commit>`:`` what changed, then `Test:` and the test that would have caught it (`TestSuite.TestName`, or the spec file and its `it(...)` text);
   - `**Not fixed:**` why (not a real problem, outside the phase, or needs the owner's decision, in which case it's also under `## Decision needed`).
9. The fix stage never edits the finding's own line.
10. Nothing else is added to the section: the gates go in `## Gates` and the hand-over.

### Both

11. Never anyone's email address; never a raw `<` outside a code span (`\<`). Commits are 7 characters in backticks.

## Example

After the review:

```markdown
## Review findings

- **Finding 1.** `server/knottyyoga_server/src/endpoints/purchase.cpp:88`: an unknown product id is checked in the endpoint, which builds the 400 and its `code` there, and `PaymentHelper::Purchase` still throws `std::out_of_range` for it, so the class-pack endpoint (`class_pack_purchase.cpp:61`), which doesn't have the check, answers 500 for product 999999. Breaks `CLAUDE.md`'s "Endpoints are thin" and 12.4f's "Test per refusal".
- **Finding 2.** `ui/src/app/portal/components/checkout/checkout.component.ts:214`: the page matches on the message text "Card declined" rather than on `code`, so a decline whose message Square words differently (`GENERIC_DECLINE` gives "Authorization error") shows "An unexpected error occurred". 12.4f asks the pages to use the code.
- **Finding 3.** `server/knottyyoga_server/src/business_logic/payment/payment_helper_test.cpp`: no test for the unknown-product refusal's `code`; only the declined card has one.
```

After the fix stage:

```markdown
## Review findings

- **Finding 1.** `server/knottyyoga_server/src/endpoints/purchase.cpp:88`: an unknown product id is checked in the endpoint, ...
  - **Fixed** in `b27c90e`: `PaymentHelper::Purchase` returns the refusal with `code: unknown_product`, and both endpoints only turn it into the 400. Test: `PurchaseEndpointTest.UnknownProductAnswers400WithCode` and `ClassPackPurchaseEndpointTest.UnknownProductAnswers400WithCode`.
- **Finding 2.** `ui/src/app/portal/components/checkout/checkout.component.ts:214`: the page matches on the message text ...
  - **Fixed** in `5a3d1f7`: the page switches on `code`. Test: `checkout.component.spec.ts`, "shows the decline message for any card_declined answer, whatever its text".
- **Finding 3.** `server/knottyyoga_server/src/business_logic/payment/payment_helper_test.cpp`: no test for the unknown-product refusal's `code` ...
  - **Not fixed:** the test is `PaymentHelperTest.UnknownProductHasCode`, added with finding 1's fix in `b27c90e`.
```

A clean review:

```markdown
## Review findings

Nothing found.
```

## Facts it must agree with

- `findings` in the note's properties equals the number of `- **Finding N.**` bullets.
- Each location's file exists on the branch, and the line is within it, at the commit the review ran on (`HEAD` when the review stage closed, in the run record).
- Each `**Fixed** in` commit is on the branch, after the review's commit, and touches the finding's file or its test.
- Each test named exists on the branch (`--gtest_list_tests`, or the `it(...)` text in the spec file), and the gates after the fix ran on a commit that contains it.
- Every finding has exactly one fix-stage bullet once the fix stage closes.
