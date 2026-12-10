# Format: Options (the item's `## Options` section)

Written in the work-item note of an item whose build asked Mason to choose by looking (D10's third kind): first by the build stage when it asks for options (today `options.ps1`, `New-DecisionOption`; after the switch, `wst requestOptions`), then, once Mason ticks one in the comparison note, one line is added by whoever carries the choice on (today `Invoke-OptionChoice`; after the switch, the dispatcher session). It must match this format exactly: the validator compares it against the run record.

## Rules

1. Place: a section `## Options` directly **above the note's first `## ` section** (above `## What I did and why`), so it's near the top. If the note already has one, it's replaced, never duplicated.
2. Before the choice, the section is, line for line:
   1. `## Options`, with **no** blank line after it (today's `Set-NoteSectionText` writes none);
   2. `**Decision (D10):** <question>`;
   3. a blank line;
   4. one line per option, in letter order: `- **Option <letter>:** <what it is> ([[<item> option <letter>]])`;
   5. if there's a default: a blank line, then `**My default:** <default>`, the default as given, starting with its letter (`A: it sits where …`);
   6. a blank line, then `*Each option is built and walked through; a comparison note in For you then asks you to pick one.*`;
   7. a blank line before the next `## ` heading.
3. Two or three options, lettered A, B, C in order; never one, never four. The default, when given, must be one of the letters.
4. The question and each option's text are copied exactly as given to `requestOptions`, with a raw `<` outside a code span written `\<`.
5. After the choice, the section is rewritten with **one** blank line after `## Options`, the same lines as before, then a blank line and:
   ``**You chose option <letter>** on <M/d/yyyy> ([[<item> option <letter>]]): its code is now on `<item's branch>`, and the build carries on from there.``
6. Nothing else is ever added here: the build stage's account of what it built after the choice goes in `## Hand-over` and `## What I did and why`.
7. At the same time the item's properties read `status: waiting-options`, `options_question: <question>` and `options_default: <default>` (empty string when none); after the choice, `status: active`, `stage: build`, `stage_state: pending`, `chosen_option: <letter>: <option text>`.

## Example

Before the choice (the build of Beta 12.4f asked on 12/10/2026):

```markdown
# Beta 12.4f

**Plan:** [12.4f A refused signup gets a code *(the Phase 2 carry-over)*](obsidian://open?vault=Knotty%20Yoga&file=Claude%2FBeta%20feedback), in `Beta feedback.md`.

**Touches:** repos: knottyyoga · hot files: none · migration: none · depends on: nothing

## Options
**Decision (D10):** Where the declined-card message shows

- **Option A:** Under the card field, in the card form's error colour ([[Beta 12.4f option A]])
- **Option B:** A banner across the top of the checkout, above the order summary ([[Beta 12.4f option B]])

**My default:** A: it sits where the person is already looking when they press Pay

*Each option is built and walked through; a comparison note in For you then asks you to pick one.*

## What I did and why
```

After Mason ticked option B on 12/11/2026:

```markdown
## Options

**Decision (D10):** Where the declined-card message shows

- **Option A:** Under the card field, in the card form's error colour ([[Beta 12.4f option A]])
- **Option B:** A banner across the top of the checkout, above the order summary ([[Beta 12.4f option B]])

**My default:** A: it sits where the person is already looking when they press Pay

*Each option is built and walked through; a comparison note in For you then asks you to pick one.*

**You chose option B** on 12/11/2026 ([[Beta 12.4f option B]]): its code is now on `claude/ky/beta-12.4f`, and the build carries on from there.

## What I did and why
```

With no default, rule 2.5's two lines (the blank line and `**My default:**`) are left out:

```markdown
## Options
**Decision (D10):** Where the declined-card message shows

- **Option A:** Under the card field, in the card form's error colour ([[Beta 12.4f option A]])
- **Option B:** A banner across the top of the checkout, above the order summary ([[Beta 12.4f option B]])

*Each option is built and walked through; a comparison note in For you then asks you to pick one.*
```

## Facts it must agree with

- The question, each option's text and the default are the item's `options_question`, the option items' `option_text`, and the item's `options_default`, as `requestOptions` recorded them.
- Each `[[<item> option <letter>]]` is an existing option work item whose `option_of` is this item and whose `option` is that letter.
- The chosen letter and date are those of the ticked box in the comparison note and its `decided_on` property (`yyyy-MM-dd` there, `M/d/yyyy` here).
- The branch named is the item's `branch`, and after the choice its tip equals the chosen option's branch tip at the time (`git rev-parse`), with the option branches deleted.
