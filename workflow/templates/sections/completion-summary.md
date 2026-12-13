# Format: the completion summary (in the plan doc)

Written by the merge stage, once the gates have passed on the merged tree, at the end of the item's phase section **in the plan doc** (not the work-item note), from a JSON file with `built`, `choices`, `review`, `tweaks` and `gates` (today `merge_item.ps1 -Summary`, `Get-CompletionSummary`/`Write-CompletionSummary`). It must match this format exactly: the validator compares it against the run record.

## Rules

1. Place: at the end of the item's phase section, the section being the heading whose text starts with the phase (`#### 12.4f …`, or `Phase 13`) down to the next heading of the same or a higher level. Skip back over the section's trailing blank lines, then insert one blank line and the summary. **Nothing else in the plan doc changes**: removing the blank line and the summary gives back the doc byte for byte (line endings kept as the doc has them).
2. The first line, exactly:
   ``**Completed <M/d/yyyy>** (<item>, merged as `<commit>`; [the work item's note](<obsidian link>) has the screenshots and recording for a month):``
   - the date is the day it's written;
   - `<commit>` is the first 7 characters of the merge commit (`HEAD` in the slot when the summary is written: the merge, or the last fix on top of it);
   - an item whose note has no walkthrough run (its `## Walkthrough` is the template's placeholder line or empty) ends the parenthesis at the link instead, as no recording backs those words: ``… [the work item's note](<obsidian link>)):``;
   - the link is `obsidian://open?vault=<vault name>&file=<the note's name, without .md>`, both parts URI-escaped (space `%20`). **The name only, no folder:** the note moves to `Completed\yyyy\MM\` after the ci stage, and Obsidian finds a note by its name wherever it is (item names are unique). Today's code puts in the `Active/` path, which breaks once the note moves; the kernel doesn't.
3. Then exactly five bullets, in this order, with these labels: `Built`, `Choices made without asking`, `Code review`, `Your tweaks`, `Gates on the merged tree`. None may be missing (the summary is refused).
4. Each bullet:
   - no lines: `- <label>: none.`
   - one line: `- <label>: <line>` on one line;
   - two or more: `- <label>:` then each line nested, `  - <line>`.
5. Lines are short, one fact each, in plain words. A raw `<` outside a code span becomes `\<`.
6. **Built**: what was built, by plan item. **Choices made without asking**: each choice from `## What I did and why`, with its setting in brackets: `(setting: <name>, <where>, <default>)` or `(setting: none, an engineering choice)`. **Code review**: each finding in a few words and what happened (`fixed`, `not fixed: …`), or none. **Your tweaks**: each of Mason's tweaks and what was done, or none. **Gates on the merged tree**: each gate's result line exactly as `wst getGateResults` gives it for the merged commit.
7. Never anyone's email address. No screenshots or embeds here: the link carries them.

## Example

At the end of `#### 12.4f A refused signup gets a code` in `Beta feedback.md`, just before `#### 12.4g Ownership tests`:

```markdown
A declined card or an unknown product answers 400 with a `code` as well as the message, and the checkout pages use the code. Test per refusal; the walkthrough shows a declined card (the sandbox's declining card).

**Completed 12/12/2026** (Beta 12.4f, merged as `9d41b7e`; [the work item's note](obsidian://open?vault=Agent%20Work&file=Beta%2012.4f) has the screenshots and recording for a month):
- Built:
  - A declined card and an unknown product answer 400 with a `code` (`card_declined`, `unknown_product`) as well as the message
  - The membership, class-pack and workshop checkouts read the code; the decline shows in a banner at the top (option B)
  - Pay is enabled again after a decline
- Choices made without asking:
  - The codes are words, not numbers (setting: none, an engineering choice)
  - Square's own decline reason stays in the server log (setting: Show the card's decline reason, Studio Settings ▸ Payments, off by default)
- Code review:
  - The class-pack endpoint answered 500 for an unknown product: fixed
  - The page matched on Square's wording, not the code: fixed
  - No test for the unknown-product code: added with the first fix
- Your tweaks:
  - The decline message in red: done
  - Say which card was declined: done
- Gates on the merged tree:
  - knottyyoga Windows (pinned b4da168): 6374 passed
  - knottyyoga Linux (pinned b4da168): 6374 passed
  - knottyyoga ui Windows: 5366 passed
  - knottyyoga ui Linux: 5366 passed

#### 12.4g Ownership tests
```

With single lines and empty parts:

```markdown
**Completed 12/12/2026** (Beta 12.4g, merged as `4b8e21c`; [the work item's note](obsidian://open?vault=Agent%20Work&file=Beta%2012.4g) has the screenshots and recording for a month):
- Built: A second member gets 404 from every route that takes another person's id or a row id (tests only)
- Choices made without asking: none.
- Code review: none.
- Your tweaks: none.
- Gates on the merged tree:
  - knottyyoga Windows (pinned b4da168): 6398 passed
  - knottyyoga Linux (pinned b4da168): 6398 passed
```

## Facts it must agree with

- The merge commit is `git rev-parse HEAD` in the slot at the moment of writing; it contains the item's branch (`git merge-base --is-ancestor <branch tip> <merge>`), and `master` is fast-forwarded to it afterwards.
- Each gate line matches the `wst getGateResults` row for the merged commit, character for character; every gate the repo note lists (`gates: ky-item` is two, both Linux: Windows runs nightly on `master`, OQ-40) is there, and all passed.
- **Choices made without asking** matches the `recordDecision` entries and `## What I did and why`; **Code review** has one line per `- **Finding N.**` in `## Review findings`; **Your tweaks** has one line per ticked tweak under `## Anything you'd like different?`.
- The link's `file=` is the note's name, and exactly one note in the work vault has that name.
- The plan doc outside the inserted lines is unchanged (the validator diffs it against its copy from the start of the stage).
