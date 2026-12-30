# Format: What I did and why

Written by the walkthrough stage (and, for an option of a decision, the option's walkthrough stage) under `## What I did and why` in the work-item note, after the walkthrough's last run. It must match this format exactly: the validator compares it against the run record.

## Rules

1. The heading stays `## What I did and why`, then one blank line, then the text, then one blank line before the next `## ` heading. Replace the template's italic placeholder line; never keep it.
2. Three parts, in this order, each a bold lead-in line followed by a bulleted list:
   1. `**What changed** (<phase> in *<plan doc title>*):` then one bullet per change, each naming the plan item(s) it ticks in bold (`**12.4f**`), what a person now sees or gets, and the commit in backticks.
   2. `**Choices I made without asking:**` then one bullet per choice (D10): the choice in bold, its reason, then `Setting:` and either the setting's name and where it lives (Studio Settings or Site Theme) with its default, or `none, an engineering choice`, then `Easy to change.` or `Hard to change later:` with why. If there were none, the line reads `**Choices I made without asking:** none.` with no list.
   3. `**Noticed, not changed:**` then one bullet per thing seen and left alone (with where), by this stage or an earlier one (the `Outside this change:` lines in `## Review findings`, and what `## Hand-over` says was left alone), each with its checkbox under it, `  - [ ] File work item: <title>`, or `**Noticed, not changed:** nothing.` The title says what's wrong in under 60 characters, as a work item's name (none of `\ / : * ? " < > | # ^ [ ]`). If the fix belongs in another repo, name its repo note: `File work item in server_components: <title>`. A page control the app only uses (an element starting `hw-`, from `@honuware/ui`) is `honuware-web-components`'s; `server_components` is the server library and has no pages. A right word the spelling check doesn't know is `workstation_tools`' (its list is `checks\words\<repo>.txt`). List only what's wrong in the product, for a person who uses it or a developer who'd have to fix it: not a check's warning about the walkthrough's own set-up, and not something that works as meant. An item that merges by rule has its whole list filed unread. Never tick one: the owner does, and when he signs off the kernel makes a note in `Filed\` from each and puts its link in the checkbox's place.
   Before writing a bullet, read `known-issues.md` in your run folder: a problem already there (a work item, a filed note or an open finding names it) gets no bullet of its own. Name them all on one last bullet, with no checkbox: `- Already known: **B1** button-name, [[Fix Name the show password button]]; **C2** the header photo 400, [[Fix header avatar request answering 400 on signed-in pages]].` (the step and the check's kind, as `wst check packet` needs, then the link). If every problem is known, that line is the only one.
3. A fix made because the walkthrough caught it goes under **What changed** as its own bullet, starting `**Found by the walkthrough:**`, with the step id (`A3`) where it showed.
4. Plain words, no jargon a studio owner wouldn't know; the doc's exact labels in bold (`**Pay**`).
5. Never anyone's email address: write "the member's address" or `person@example.com`. The seed's addresses stay in the screenshots.
6. Never a raw `<` outside a code span: write `\<` (as `ConvertTo-SafeMarkdown` does) or put it in backticks.
7. Commit hashes are short, 7 characters, in backticks. Dates read M/d/yyyy.
8. No gate counts here (they're in `## Gates`), and no Expect results (they're in `## Walkthrough`).
9. Each choice listed here is also recorded with `wst recordDecision`, word for word the same, and appears again in the completion summary's **Choices made without asking**.

## Example

```markdown
## What I did and why

**What changed** (12.4f in *Beta feedback*):
- **12.4f** A declined card answers 400 with `code: card_declined` as well as the message, and the checkout shows "Your card was declined. Try another card." under the card, in place of "An unexpected error occurred" (`3f9c2ab`).
- **12.4f** A product that doesn't exist (or is no longer on sale) answers 400 with `code: unknown_product`, and the checkout says "This is no longer on sale." with a link back to **Memberships** (`1d6e8b0`).
- **12.4f** Every checkout page (memberships, class packs, workshops) reads the `code`, not the message's wording, so a change to Square's text can't break it (`1d6e8b0`).
- **Found by the walkthrough:** after a decline, **Pay** stayed greyed out, so you couldn't try another card (step A3). It's enabled again once the answer comes back, with a test (`8a0f4d2`).

**Choices I made without asking:**
- **The codes are words, not numbers** (`card_declined`, `unknown_product`), so the server log and the page agree at a glance. Setting: none, an engineering choice. Easy to change.
- **Square's own decline reason isn't shown to the member** ("insufficient funds" and the like stay in the server log). A studio could want it either way, so it's a setting: **Show the card's decline reason**, under Studio Settings ▸ Payments, off by default. Easy to change.

**Noticed, not changed:**
- The **Class Packs** checkout still says "Buy now" where the others say **Buy**. Not part of 12.4f.
  - [ ] File work item: The Class Packs checkout says Buy now, not Buy
```

When there were no choices and nothing noticed:

```markdown
**Choices I made without asking:** none.

**Noticed, not changed:** nothing.
```

## Facts it must agree with

- Every commit hash named here is on the item's branch: `git merge-base --is-ancestor <hash> HEAD` holds, and the hash is the 7-character form `git rev-parse --short` prints.
- Every plan item named (`**12.4f**`) is the item's own `phase`, or a sub-item inside that phase's section of the plan doc; each one marked as built is ticked there.
- Every step id named (`A3`) exists in the latest run's `walkthrough.json` (`steps[].id`).
- Each choice matches a `recordDecision` entry in the run record, with the same setting and default; a setting named here exists in the code on the branch.
- The labels quoted in bold match what the screenshots in `## Walkthrough` show.
