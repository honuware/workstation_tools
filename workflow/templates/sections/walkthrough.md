# Format: Walkthrough

Written by the walkthrough stage (and the tweaks stage, after it reruns the walkthrough) under `## Walkthrough` in the work-item note, from the latest finished run in `media/<item>/run-<n>/`. It must match this format exactly: the validator compares it against the run record.

## Rules

1. Write it from the **latest** run that has a `walkthrough.json` (the highest `run-<n>` that finished), never an earlier one, and never from memory of what the run did.
2. Layout, top to bottom, with one blank line between blocks:
   1. The italic header line: `*Run <n>, <M/d/yyyy h:mm AM/PM>: <steps> steps, <Expects> Expects, recording about <length>.*`
      - The time is `started` from `walkthrough.json`, in local time, `M/d/yyyy h:mm tt` (`12/10/2026 2:14 PM`).
      - `<steps>` is the number of entries in `steps`; `<Expects>` is `expectCount`. Both are plain numbers, even when 1 ("1 steps").
      - `<length>` is from `recordingSeconds`: under 60, `45 s`; otherwise `<minutes> min <seconds> s` (`2 min 48 s`, `3 min 0 s`). With no `recordingSeconds`, drop `, recording about …` and end `… Expects.*`.
   2. Only if `failed` is more than 0: `> [!warning] <failed> of <expectCount> Expects didn't hold in this run (marked below).`
   3. Only if `crossedMidnight` is true: `> [!warning] This run crossed midnight, so the day's figures changed partway through: run it again.`
      - Then, only if `networkChanged` has any step: `> [!warning] The machine's network changed under the browser at <steps>, so the page lost requests: run it again.` `<steps>` are its step ids, in order, joined with commas and a last ` and ` (`at A3`, `at A3 and B1`, `at A3, B1 and C2`); an empty id reads `before the first step`, and when it comes first the `at ` is dropped. It's the line the run itself printed at its end.
   4. The recording, if `recording` is set: `![[media/<item>/run-<n>/<recording>]]`.
   5. Only if `spelling` is set (the run's walkthrough script turned the spelling check on): one line, `Spelling: nothing unknown in <files> changed files.` when `spelling.words` is empty, otherwise `> [!warning] Spelling: <n> unknown words in <files> changed files: <word> (<file>), <word> (<file>), ...` with each word and file copied from `spelling.words`, in order, and one blank line after.
   6. For each step, in the order of `steps`:
      - when its `part` differs from the previous step's: `### Part <label>`, plus `: <title>` when that Part has a title in `parts`; then a blank line;
      - `**<id>.** <step text>`;
      - each of its screenshots on its own line, `![[media/<item>/run-<n>/<file>]]` (no width);
      - each Expect on its own line: `- Expect: <text>` if it held, `- **Didn't hold:** <text> (saw: <detail>)` if it didn't (drop ` (saw: …)` when `detail` is empty);
      - only if the step has `checks` (the run had the kit's per-step checks on): one line, `- <checks.line>`, copied word for word (it begins `Checks: `); then, for each of `checks.emails` that has a `screenshot`, a line `- Email "<subject>": ![[media/<item>/run-<n>/<screenshot>]]`; and, for each of `checks.unused` (an expected finding that never happened), `- Expected but not seen: <text>`;
      - a blank line.
3. No trailing blank lines at the end of the section's content; one blank line before the next `## ` heading.
4. Embeds are vault-relative and start `media/`, with the item's name exactly as the note's file name (spaces kept): `![[media/Beta 12.4f/run-2/03-a3-declined.png]]`. Never a `C:\` path, never a Markdown image link.
5. Step text, Part titles, Expect text, `detail`, `checks.line`, email subjects and spelling words are copied **word for word** from `walkthrough.json`, with one change: a raw `<` outside a code span becomes `\<` (`ConvertTo-SafeMarkdown`). Nothing else is reworded, merged, reordered or left out; a step with no screenshots and no Expects still gets its `**<id>.**` line.
6. Nothing else goes in this section: no commentary, no summary of which Expects mattered (that's for `## What I did and why`).
7. Never anyone's email address, even if a step's text has one: the step text in the walkthrough script must not contain one in the first place.

## Example

```markdown
## Walkthrough

*Run 2, 12/10/2026 2:14 PM: 6 steps, 9 Expects, recording about 2 min 48 s.*

![[media/Beta 12.4f/run-2/walkthrough.mp4]]

Spelling: nothing unknown in 4 changed files.

### Part A: A declined card at checkout

**A1.** Sign in as Kit, and open **Memberships**.
![[media/Beta 12.4f/run-2/01-a1-memberships.png]]
- Expect: The **Unlimited Monthly** card shows **Buy**.
- Checks: 15 captures. Findings: axe 1 (color-contrast); phone 1 (covered-button).

**A2.** Click **Buy** on **Unlimited Monthly**.
![[media/Beta 12.4f/run-2/02-a2-checkout.png]]
- Expect: The checkout lists **Unlimited Monthly** and the saved card **VISA ...0002**.
- Expect: **Pay** is enabled.

**A3.** Click **Pay**.
![[media/Beta 12.4f/run-2/03-a3-declined.png]]
- Expect: Under the card: "Your card was declined. Try another card."
- Expect: **Pay** is enabled again.
- Checks: 15 captures, 2 changed, 13 seen before. Findings: none. Expected: 2. Slow requests: POST /api/purchase_pay_card/41 1204 ms. Emails: 1 (0 placeholders, 0 dead links).
- Email "Your payment was declined": ![[media/Beta 12.4f/run-2/emails/email-a3-01.png]]

**A4.** Open **My Membership**.
![[media/Beta 12.4f/run-2/04-a4-my-membership.png]]
- Expect: "You don't have a membership yet."

### Part B: Shown by Playwright

**B1.** Ask the server to buy product 999999, which doesn't exist.
- Expect: The answer is 400.
- Expect: Its `code` is `unknown_product`.

**B2.** Open the checkout for a product taken off sale.
![[media/Beta 12.4f/run-2/05-b2-off-sale.png]]
- Expect: "This is no longer on sale." with a link to **Memberships**.

## Gates
```

A run in which the decline message was wrong, and which crossed midnight (started just before the kit's 11:45 PM cut-off and ran long). Everything after the callouts is laid out as above, apart from the marked Expect:

```markdown
*Run 2, 12/10/2026 11:44 PM: 6 steps, 9 Expects, recording about 16 min 20 s.*

> [!warning] 1 of 9 Expects didn't hold in this run (marked below).

> [!warning] This run crossed midnight, so the day's figures changed partway through: run it again.

![[media/Beta 12.4f/run-2/walkthrough.mp4]]

### Part A: A declined card at checkout

...

**A3.** Click **Pay**.
![[media/Beta 12.4f/run-2/03-a3-declined.png]]
- **Didn't hold:** Under the card: "Your card was declined. Try another card." (saw: An unexpected error occurred)
- Expect: **Pay** is enabled again.
```

A step whose text has a `<` outside code: `**C2.** Type \<none> in **Promo code**.`

## Facts it must agree with

All from the run's `walkthrough.json` (the recorder's output in `media/<item>/run-<n>/`), never retyped:

- `<n>`: the run folder's number; `started`, `recordingSeconds`, `recording`, `crossedMidnight`, `networkChanged`.
- The step count is `steps.length`; the Expect count is `expectCount`; the failed count is `failed`. The validator recounts the lines: `- Expect:` lines plus `- **Didn't hold:**` lines equal `expectCount`, and `- **Didn't hold:**` lines equal `failed`.
- Each step's `id`, `text`, `part`, `shots` (file names, in order), and each Expect's `text`, `ok` and `detail`; each Part's `label` and `title` from `parts`.
- Every embedded file exists in that run folder.
- Each step's `checks` (from the kit's checks, `packet/checks`): the line is the kit's own `stepLine(checks)`, and the validator rebuilds it from the same record, so it must agree exactly:
  - the capture count is `checks.captures.length` (15 with every size and both engines); `changed` is the captures whose `baseline` is `changed`; `seen before` is those whose `seen.send` is false;
  - `Findings:` counts each distinct finding once across `captures[].findings`, `live`, `slowPhone` and the emails' findings, leaving out any marked `expected`, any with severity `info`, and the emails' (those are on the `Emails:` part), grouped by `source` in this order: layout, axe, LayoutLens (`layoutlens`), errors, phone, slow phone (`slow-phone`), spelling, platform, keyboard, text at 200% (`text200`), time zone and language (`locale`), model review (`review`: the batch's answers, written by the kernel once the screenshot batches are in); each group lists up to four distinct `kind`s. Two findings are the same when their source, kind and selector are (without a selector, their detail minus a trailing `<n> ms`);
  - `Expected:` is the distinct findings marked `expected`; `Slow requests:` lists the distinct `speed` findings (the first three, `<METHOD> <path> <n> ms`); `Emails:` counts `checks.emails`, their `placeholders` and their `links` with `ok` false;
  - a finding the step did not list as expected fails the stage when its `severity` is `error` and its source is `errors` (an unexpected console error, uncaught exception, failed request or server error), `axe` or `layout` (an unexplained accessibility or layout finding; an `axe` one inside a frame from another site, like YouTube's player, is `info`), `email` (a `{placeholder}` or a dead link); other findings (warnings, `LayoutLens`, `phone`, `slow phone`, spelling) are listed in the line but are the review's to weigh. The run's totals are `checks.findings` and `checks.errors` in `walkthrough.json`;
  - every embedded email screenshot exists in the run folder.
- Screenshot names come from the kit (`01-a1-memberships.png`: a two-digit running number, the step id in lower case, then the shot's name); copy them, never rename them.
