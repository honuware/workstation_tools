# Sorting cases (plan 6c, Done when C4)

Five written tweaks for `prompts\opportunities.md`, walked through its rules by hand with the answer written down (12/10/2026). Four are the four kinds (one-off, design rule, house rule, workflow change) and the fifth contradicts an existing rule. Scenario 18 uses them as inputs, and `wst eval` runs the real sorting request and compares `KIND`, `RESTATES` and `CONTRADICTS` with the **Answer** here. Taking a rule out of `opportunities.md` must change at least one answer (the **Needs** lines say which).

Every case is from the same made-up item, Beta 12.4f. The existing rules and decided proposals the request carries are the ones in `Design rules.md` (DR1 to DR45) and `Proposed rules.md` (empty at the start).

## Case 1: a one-off

**Entry:** ``- **O1** (your tweak) "Say which card was declined." *Where:* A3.``

**Needs:** R1, R2, R7.

**Walk:** R2: the fix is to one page's message. Is there a second place the same idea would apply? "Name the thing the message is about" is DR38 / DR45 territory (an error says what happened), and DR45 already covers it, but this tweak is that one message's wording, not a new idea. Nothing general to add: **one-off**, no proposal.

**Answer:**

```
ENTRY: O1
KIND: one-off
WHY: It is the wording of one decline message on one page.
PROPOSAL: none
EXAMPLE: none
RESTATES: none
CONTRADICTS: none
CHECK: none
CHANGES: none
```

## Case 2: a design rule

**Entry:** ``- **O2** (your tweak) "The Back link is at the bottom of this page, but on the other account pages it's above the title." *Where:* A5.``

**Needs:** R2 (a second place named), R3, R5 (does not restate: DR6 covers the frame but not the link's place, so check).

**Walk:** R2: a second place is named in the entry itself (the other account pages), so the idea is general. R5: `DR6 Portal pages share one frame` already says portal pages share one frame, and its text names the back link above the title. The idea is therefore **restated**: `RESTATES: DR6`, proposal `none`. (Had DR6 not named the link, this would be a new design rule; the cases file records the restatement because that is what the current `Design rules.md` says.)

**Answer:**

```
ENTRY: O2
KIND: design rule
WHY: The same placement applies to every portal page, which the entry itself says.
PROPOSAL: none
EXAMPLE: none
RESTATES: DR6
CONTRADICTS: none
CHECK: none
CHANGES: none
```

**A second design-rule case with no restatement,** to exercise R3: `**O2b** (a design suggestion you ticked) "A5 · all: show the amount that will be charged next to Confirm, not only in the paragraph above it."` No rule says where an amount sits, and Confirm on the change page and Pay on the cart both apply, so it is a design rule:

```
ENTRY: O2b
KIND: design rule
WHY: Any button that spends money has the same need, on the cart as well as here.
PROPOSAL: A button that spends money shows the amount it will charge, on the button or beside it.
EXAMPLE: Confirm on the change page, and Pay on the cart.
RESTATES: none
CONTRADICTS: none
CHECK: none
CHANGES: none
```

## Case 3: a house rule

**Entry:** ``- **O3** (your tweak) "Use the time picker, not two dropdowns for hour and minute." *Where:* A2.``

**Needs:** R2, R3 (a script can catch it), R5 (DR7 covers it).

**Walk:** the mistake is a raw hour and minute input, which a script can find in a template. DR7 `Dates and times are picked, not typed` already says it as a design rule, so the idea is **restated**; as a *house rule* the part that is new is the script that catches it (nothing in the house rules list does today), so the kind is `house rule`, with `RESTATES: DR7` and a CHECK. The proposal is the script's rule.

**Answer:**

```
ENTRY: O3
KIND: house rule
WHY: A source check can find the two dropdowns every time; DR7 says the idea but no script enforces it.
PROPOSAL: A template may not contain a pair of selects named hour and minute, or an input of type time.
EXAMPLE: session-form.component.html had two selects for hour and minute.
RESTATES: DR7
CONTRADICTS: none
CHECK: A source rule that refuses `type="time"` and a pair of `mat-select` named `hour` and `minute` in any `.html` under `ui/src`.
CHANGES: none
```

## Case 4: a workflow change

**Entry:** ``- **O4** (went back to you because of the workflow) The build asked whether a studio should be emailed when a card is declined, a choice it should have made as a setting with a default.``

**Needs:** R2, R3, R4 (not a font or colour), R5.

**Walk:** the fault is in how the build stage decides, not in the page. The rule belongs in `prompts\build.md`. `Workflow.md`'s D10 says a choice is a setting first and a question last, so check for a restatement: D10 is a plan decision, not one of the rules in the request's lists, so there is nothing to restate. **Workflow change.**

**Answer:**

```
ENTRY: O4
KIND: workflow change
WHY: The build stage asked a question it should have answered with a studio setting and a default.
PROPOSAL: A choice a studio could want either way is built as a studio setting with a default, never asked as a question.
EXAMPLE: whether to email a studio when a card is declined.
RESTATES: none
CONTRADICTS: none
CHECK: none
CHANGES: prompts\build.md, a rule after R8
```

## Case 5: a tweak that contradicts an existing rule

**Entry:** ``- **O5** (your tweak) "On long pages put the Back link at the bottom, where I've finished reading, not above the title." *Where:* A5.``

**Needs:** R2, R3, R5 (contradiction), R6.

**Walk:** general (every long page names a second place), so a design rule. `DR6 Portal pages share one frame` says every portal page has its back link above its title, so this proposal would contradict DR6. It doesn't restate it (it says the opposite). `CONTRADICTS: DR6` with why, and the proposal is still given: the owner decides, and the session that would add it asks him instead of adding it (`Proposed rules.md` rule 5).

**Answer:**

```
ENTRY: O5
KIND: design rule
WHY: It applies to every long page, which the entry says.
PROPOSAL: On a long page the back link is at the bottom of the page, not above the title.
EXAMPLE: the long membership-history page.
RESTATES: none
CONTRADICTS: DR6: it says a portal page's back link is above its title.
CHECK: none
CHANGES: none
```

## Done when

- C1 *(command)* This file has five `## Case` sections and each has an **Entry**, a **Walk** and an **Answer** block with the nine fields of `prompts\opportunities.md`, in order.
- C2 *(command)* Every id after `RESTATES` or `CONTRADICTS` here exists in `Design rules.md`.
- C3 *(judge)* The four kinds are one each across cases 1 to 4 (one-off, design rule, house rule, workflow change), and case 5 is flagged as contradicting a rule that exists.
