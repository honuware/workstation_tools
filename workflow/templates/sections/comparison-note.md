# Format: the comparison note (D10)

Written once every option of a decision is built and walked through, as a note of its own in the work vault's `For you\` folder (today the dispatcher's `Compare` action: `Get-OptionDecisionLines` and `New-ComparisonNote`/`Get-ComparisonLines`; after the switch, the dispatcher session). Mason ticks one option in it. It must match this format exactly: the validator compares it against the run record.

## Rules

1. File: `For you\<title>.md`, where the title is `<item>: <question>` and the file name is the title with each of `\ / : * ? " < > |` replaced by `-` (`Beta 12.4f- Where the declined-card message shows.md`). Refuse to overwrite a note of that name.
2. Front matter, in this order: `kind: comparison`, `created: <yyyy-MM-ddTHH:mm:ss>`, `item: "[[<item>]]"`, `options:` with one `  - "[[<option item>]]"` line per option in letter order, then `chosen:` left empty. Then `---`.
3. Body, in this order:
   1. `# <item>: <question>` (the title, with its colon), then a blank line.
   2. `## The decision`, with no blank line after it, then: ``**For** [[<item>]]: <question>``, a blank line, one `- **Option <letter>:** <option text>` line per option, and, if there's a default, a blank line and `**My default:** <default>`. Then a blank line.
   3. `## Which one?`, with no blank line after it, then `*Tick one. The other options' branches are deleted, and the chosen one carries on.*`, then one `- [ ] Option <letter>: [[<option item>]]` line per option. Then a blank line.
   4. `## Recordings`, then for each option: `### Option <letter>`, then its latest run's recording `![[media/<option item>/run-<n>/<recording>]]` (or `*No recording.*`), then a blank line.
   5. `## Step by step`, then the steps as tables:
      - every step id from every option's latest run, in the order first met (option A's steps first, then any only a later option has);
      - a new table whenever the Part changes (the Part of the first option that has the step): a blank line, `### Part <label>` (**label only, no title**, unlike the Walkthrough section) and a blank line, then the header `| Step | Option A | Option B |` and `|---|---|---|` (one column per option);
      - a row per step: `| **<id>** <step text> | <cells> |`, the text from the first option that has the step; a cell is that option's screenshots as `![[media/<option item>/run-<n>/<file>\|360]]`, separated by spaces, or `-` when the option has no such step or no screenshot for it.
4. Inside the table, every `|` in step text is written `\|`, and the embed's width separator is `\|360`. A raw `<` outside a code span is `\<`.
5. The note ends with the last table row (no trailing text).
6. Two or three options, never one or four; every option must have a finished walkthrough run.
7. When Mason ticks one (`- [x] Option B: …`), whoever carries the choice on sets `chosen: <letter>` and adds `decided_on: <yyyy-MM-dd>` in the front matter and moves the note, unchanged otherwise, to `Completed\<yyyy>\<MM>\`.
8. A month after the choice, media clean-up replaces this note's embeds of a decided option's media with one line, `*Screenshots and recording removed on <M/d/yyyy>.*`, where the first one was.

## Example

```markdown
---
kind: comparison
created: 2026-12-10T16:40:12
item: "[[Beta 12.4f]]"
options:
  - "[[Beta 12.4f option A]]"
  - "[[Beta 12.4f option B]]"
chosen:
---
# Beta 12.4f: Where the declined-card message shows

## The decision
**For** [[Beta 12.4f]]: Where the declined-card message shows

- **Option A:** Under the card field, in the card form's error colour
- **Option B:** A banner across the top of the checkout, above the order summary

**My default:** A: it sits where the person is already looking when they press Pay

## Which one?
*Tick one. The other options' branches are deleted, and the chosen one carries on.*
- [ ] Option A: [[Beta 12.4f option A]]
- [ ] Option B: [[Beta 12.4f option B]]

## Recordings
### Option A
![[media/Beta 12.4f option A/run-1/walkthrough.mp4]]

### Option B
![[media/Beta 12.4f option B/run-1/walkthrough.mp4]]

## Step by step

### Part A

| Step | Option A | Option B |
|---|---|---|
| **A1** Sign in as Kit, and open **Memberships**. | ![[media/Beta 12.4f option A/run-1/01-a1-memberships.png\|360]] | ![[media/Beta 12.4f option B/run-1/01-a1-memberships.png\|360]] |
| **A2** Click **Buy** on **Unlimited Monthly**. | ![[media/Beta 12.4f option A/run-1/02-a2-checkout.png\|360]] | ![[media/Beta 12.4f option B/run-1/02-a2-checkout.png\|360]] |
| **A3** Click **Pay**. | ![[media/Beta 12.4f option A/run-1/03-a3-declined.png\|360]] | ![[media/Beta 12.4f option B/run-1/03-a3-declined.png\|360]] |
| **A4** Scroll back to the top of the checkout. | - | ![[media/Beta 12.4f option B/run-1/04-a4-banner.png\|360]] |
```

After Mason ticked B on 12/11/2026 (now in `Completed\2026\12\`; only these lines differ):

```markdown
chosen: B
decided_on: 2026-12-11
```

```markdown
- [ ] Option A: [[Beta 12.4f option A]]
- [x] Option B: [[Beta 12.4f option B]]
```

## Facts it must agree with

- `item`, the question and the default are the item's own (`options_question`, `options_default`); each option's text is its option item's `option_text`.
- Each option's run is the **latest** finished run in `media/<option item>/`; the recording name, step ids, step text, Parts and screenshot names come from that run's `walkthrough.json`, and every embedded file exists.
- A `-` appears exactly where that option's run has no such step, or the step has no `shots`.
- `chosen` matches the single ticked box; `decided_on` is the day the choice was carried on, and the item's `## Options` line (see `options.md`) gives the same letter and date.
