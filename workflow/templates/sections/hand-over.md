# Format: Hand-over

Written by each stage for the next (D13) under `## Hand-over` in the work-item note: the build stage always, an option's build stage, and any later stage with something the next one must know. The code review never reads it. It must match this format exactly: the validator compares it against the run record.

## Rules

1. Each stage adds **its own block at the end** of the section and never edits an earlier stage's block. The first block replaces the template's italic placeholder line.
2. A block starts with a bold lead-in line naming the stage and the date: `**Build, 12/10/2026:**` (stage names: Build, Build after the choice of option A/B/C, Option A/B/C build, Fix, Walkthrough, Restack, Merge). Then bullets. One blank line between blocks.
3. The build stage's block has these bullets, in this order, each starting with its bold label:
   1. `**Built:**` what was built, with the plan items it ticks (`12.4f`) and the commits (7 characters, backticks);
   2. `**Gates:**` then, nested, each gate's result exactly as `wst getGateResults` gives it after the `): ` (for `toy-test passed on bee5526 (2026-12-12 01:19): toy tests: 8 passed`, that's `toy tests: 8 passed`), then `` (on `<commit>`) ``: the same lines `## Gates` gets;
   3. `**For the next stages:**` anything the fix and walkthrough stages must know (a seed the walkthrough needs, a flaky test, a file deliberately left alone), or `nothing`;
   4. in `knottyyoga` only, and not for an item made from a finding: `**Helpdesk:**` the AI helpdesk's tools, guides and eval cases added for the feature, and what was left and why, or `nothing changes for anyone who'd ask` (build.R7). A block without it is still in this format: the build's C13 looks for it.
4. A build that asked for options (D10) writes, in place of all three of rule 3's bullets, these three, in this order: `**Built so far:**`, `**Left after the choice:**`, and `**Waiting on:** the options for "<question>"`. No **Gates:** (the gates run when the build finishes, after the choice) and no **For the next stages:** (the options' builds read **Left after the choice:**).
   The build that runs again after the owner's choice (the same item, its branch now the chosen option's tip) finishes the item: its block is rule 3's bullets, under `**Build, after the choice of option <letter>, <M/d/yyyy>:**`. Rule 5 is never its: that is the option item's own block.
5. An option's build block (an option item's `option` stage, not the item's build after the choice) has: `**This option changes:**`, `**Files:**` (repo-relative paths in backticks) and `**For the walkthrough:**`.
6. The fix stages (fix, breakit-fix, design-fix) always write a block, before they close (`wst check hand-over`). Any other later stage writes one only if the next stage needs something; it says what, in one or two bullets. The walkthrough and tweaks stages don't write here: the section isn't theirs (`state.md`), and their closers are refused for any change to it. Only an option's walkthrough names each Expect of the shared phase this option can't meet, one line each: `- **Not in this option:** <step id>: <the Expect, word for word> <why>` (`wst check run --all-held` reads these).
7. Facts only: no opinions on the code's quality (that's the review's), no account of the reasoning that led there (that's `## What I did and why`).
8. Never anyone's email address; never a raw `<` outside a code span (`\<`). Dates M/d/yyyy.
9. A block whose one bullet is `**Stopped:**` is the kernel's: it writes one when a stage calls `wst escalateToHuman --reason`, with that reason as given. No stage writes or edits one, and these rules aren't checked against it.

## Example

```markdown
## Hand-over

**Build, 12/10/2026:**
- **Built:** 12.4f. `PaymentHelper` answers a refused signup with a `code` (`card_declined`, `unknown_product`) as well as the message, the three checkout pages read the code, and the tests for each refusal (`1d6e8b0`, `3f9c2ab`).
- **Gates:**
  - knottyyoga Windows (pinned b4da168): 6371 passed (on `3f9c2ab`)
  - knottyyoga Linux (pinned b4da168): 6371 passed (on `3f9c2ab`)
  - knottyyoga ui Windows: 5361 passed (on `3f9c2ab`)
  - knottyyoga ui Linux: 5361 passed (on `3f9c2ab`)
- **For the next stages:** the walkthrough's declined card is the sandbox's declining card on file; add it to the member with `knottyyoga_test_helper --command=add_declining_card` after seeding. The class-pack checkout's "Buy now" wording is deliberately untouched (not 12.4f).

**Fix, 12/10/2026:**
- **For the walkthrough:** finding 2's fix changed the unknown-product message to "This is no longer on sale."; the plan doc's step B2 already says so.
```

A build that stopped for options:

```markdown
**Build, 12/10/2026:**
- **Built so far:** the server side of 12.4f, with its tests (`3f9c2ab`): both refusals carry a `code`.
- **Left after the choice:** the three checkout pages read the code and show the message where the chosen option puts it; their specs; the gates.
- **Waiting on:** the options for "Where the declined-card message shows".
```

An option's build:

```markdown
**Option A build, 12/10/2026:**
- **This option changes:** the decline message sits under the card, in the card form's error colour.
- **Files:** `ui/src/app/portal/components/checkout/checkout.component.html`, `ui/src/app/portal/components/checkout/checkout.component.scss`
- **For the walkthrough:** only the membership checkout has it; the class-pack and workshop checkouts still show the old message until the choice.
```

## Facts it must agree with

- Every commit named is on the item's branch, in the 7-character form.
- Every gate line under **Gates:** is a `wst getGateResults` row's result (the text after its `): `), character for character, followed by `` (on `<commit>`) `` with that row's commit.
- Plan items named are in the item's phase.
- File paths exist on the branch (`git ls-files`).
- The question under **Waiting on:** is the `--question` this build gives `requestOptions`, word for word (it becomes the item's `options_question` only when `requestOptions` succeeds).
