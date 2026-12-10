# Format: an option work item's note

Written when a build asks Mason to choose by looking (D10's third kind): one note per option in `Queued\`, named `<item> option <letter>` (today `options.ps1`, `New-DecisionOption`; after the switch, `wst requestOptions`, one `createTask` per option). Its sections are then filled by the option's own stages. It must match this format exactly: the validator compares it against the run record.

## Rules

1. File name and title: `<item> option <letter>` (`Beta 12.4f option A`), letters A, B, C in order; two or three options.
2. Front matter, in this order, nothing else at creation: `fileClass: Work item`, `project`, `repo` (both `"[[…]]"` links copied from the item), `doc`, `phase` (the item's), `depends_on` (a one-entry list, `"[[<item>]]"`), `option_of: "[[<item>]]"`, `option: <letter>`, `option_text: <what this option is>`, `priority` (the item's, `""` when it has none), `status: queued`, `signed_off: false`, `queued: <yyyy-MM-ddTHH:mm:ss>`. Values quoted only where YAML needs it (a leading `[`, a `: ` inside, `true`/`false`/`yes`/`no` as text, an empty value).
3. Body, line for line, each block separated by one blank line:
   1. `# <item> option <letter>`
   2. ``**Option <letter> of** [[<item>]]'s decision (D10): <question>``
   3. `**This option:** <option text>`
   4. `*Built on the item's branch, only as far as the difference shows (enough for the walkthrough and its screenshots), with no code review and no full gates: those come if Mason picks it.*`
   5. `## What I did and why`, `## Walkthrough`, `## Hand-over`, each empty, in that order.
4. No `## Anything you'd like different?`, no `## Sign-off`, no `## Review findings`: an option is never reviewed or signed off on its own.
5. The option's build stage writes `## Hand-over` (see `hand-over.md`). Its walkthrough stage writes `## What I did and why` and `## Walkthrough` (see those files) and runs **no gates**; the Gates writer then adds `## Gates` at the end of the note (there's no `## Sign-off` to put it above) with the one line `No gate has run on this item's branch yet.`
6. The question and option text are copied exactly as given to `requestOptions`, with a raw `<` outside a code span written `\<`.
7. Never anyone's email address. Dates in the body M/d/yyyy; `queued` in the front matter `yyyy-MM-ddTHH:mm:ss`.

## Example

As made (option A of Beta 12.4f):

```markdown
---
fileClass: Work item
project: "[[Knotty Yoga]]"
repo: "[[knottyyoga]]"
doc: C:\Users\mason\Documents\Obsidian\Knotty Yoga\Claude\Beta feedback.md
phase: 12.4f
depends_on:
  - "[[Beta 12.4f]]"
option_of: "[[Beta 12.4f]]"
option: A
option_text: Under the card field, in the card form's error colour
priority: ""
status: queued
signed_off: false
queued: 2026-12-10T11:02:37
---
# Beta 12.4f option A

**Option A of** [[Beta 12.4f]]'s decision (D10): Where the declined-card message shows

**This option:** Under the card field, in the card form's error colour

*Built on the item's branch, only as far as the difference shows (enough for the walkthrough and its screenshots), with no code review and no full gates: those come if Mason picks it.*

## What I did and why

## Walkthrough

## Hand-over
```

After its build and walkthrough (the body from `## What I did and why` on; the front matter has gained the dispatcher's `branch: claude/ky/beta-12.4f-option-a`, `base: claude/ky/beta-12.4f`, `base_commit`, `stage`, `stage_state` and the rest, and `status: option-ready`):

```markdown
## What I did and why

**What changed** (12.4f in *Beta feedback*, option A only):
- **12.4f** The membership checkout shows "Your card was declined. Try another card." directly under the card, in the card form's error colour (`0e6a2b4`).

**Choices I made without asking:** none.

**Noticed, not changed:** nothing.

## Walkthrough

*Run 1, 12/10/2026 3:05 PM: 3 steps, 4 Expects, recording about 58 s.*

![[media/Beta 12.4f option A/run-1/walkthrough.mp4]]

### Part A: A declined card at checkout

**A1.** Sign in as Kit, and open **Memberships**.
![[media/Beta 12.4f option A/run-1/01-a1-memberships.png]]
- Expect: The **Unlimited Monthly** card shows **Buy**.

**A2.** Click **Buy** on **Unlimited Monthly**.
![[media/Beta 12.4f option A/run-1/02-a2-checkout.png]]
- Expect: **Pay** is enabled.

**A3.** Click **Pay**.
![[media/Beta 12.4f option A/run-1/03-a3-declined.png]]
- Expect: Under the card: "Your card was declined. Try another card."
- Expect: **Pay** is enabled again.

## Hand-over

**Option A build, 12/10/2026:**
- **This option changes:** the decline message sits under the card, in the card form's error colour.
- **Files:** `ui/src/app/portal/components/checkout/checkout.component.html`, `ui/src/app/portal/components/checkout/checkout.component.scss`
- **For the walkthrough:** only the membership checkout has it.

## Gates

No gate has run on this item's branch yet.
```

Once Mason has chosen, the option notes are filed in `Completed\` with `status: chosen` (the ticked one) or `status: not-chosen`, `branch` and `migration` emptied and `completed_on: 2026-12-11`; their bodies are not changed.

## Facts it must agree with

- `option_of`, `option`, `option_text`, and the question are those recorded by `requestOptions`; `project`, `repo`, `doc`, `phase` and `priority` equal the item's at that moment.
- The option's branch starts at the item's branch tip when the option was made (`git merge-base --is-ancestor <item branch tip> <option branch>`).
- `## Walkthrough` follows `walkthrough.md` from the option's own `media/<item> option <letter>/run-<n>/walkthrough.json`.
- No gate result is recorded for the option's branch; if one is, the `## Gates` section lists it as `gates.md` says.
