# Proposed rules

What the owner's tweaks suggest as new rules (plan D18 §2b, 6c.1). **The owner edits this file:** he ticks a proposal to accept it, or crosses it out to decline it. A change to it reruns scenarios 14 and 18 (`evals\README.md`) once it has been added to `Design rules.md` or a prompt.

This file is the **starting copy**. At the switch (Phase 10.2) it is copied to the work vault's top as `Proposed rules.md`, and that copy is the one the proposals are written to; until then they go in this one. It is empty now. The first run, `prompts\opportunities.md` over the Beta feedback doc's tweaks, fills it.

## How it works

- When an item merges, one batched request (`prompts\opportunities.md`, Sonnet) sorts each entry of the item's *Opportunities for improvement* as a **one-off** (nothing to learn), a **design rule**, a **house rule** (a coding mistake a script could catch, D19.3.1) or a **workflow change** (a prompt, a stage, the packet, a budget). One-offs aren't listed here.
- Each other entry becomes one line under **Proposed**, with a checkbox.
- **Ticked,** the next session that edits `workflow\` adds it: a design rule to `Design rules.md` (next free `DR` number), a house rule as a check (a card in the repo note's gate table or the house-rule list), a workflow change to the prompt or `Workflow.md` rule it names. It moves the line to **Accepted** with where it went, and names the tweak it came from in the new rule's *Source*.
- **Crossed out** (`~~…~~`), it moves to **Declined** and the same idea isn't proposed again: the sorting request is given this list and drops a proposal that restates a declined one.
- A proposal that would **contradict a rule that exists** says so on its line (`Contradicts:`), naming the rule, and leaves the choice to the owner. It is never added without him.

## Format of a proposal

One line, nothing else, in this form:

```markdown
- [ ] **P12 (design rule)** A page's back link always sits above its title. *From:* Beta 12.4f, your tweak "put the Back link above the heading" (12/10/2026). *Example:* the Sharing page's back link sat beside the title. *Contradicts:* none. *Proposed:* 12/11/2026
```

- `**P<n> (<kind>)**` where `n` is the next number in this file (never reused) and `kind` is `design rule`, `house rule` or `workflow change`.
- Then the rule's wording in one sentence, as it would read in its home file.
- `*From:*` the item and the entries it came from, with the date.
- `*Example:*` a past case (one a person can check).
- `*Contradicts:*` `none`, or the rule id (`DR9`, `build.R2`) and in a few words why.
- `*Proposed:*` the date the merge was sorted, M/d/yyyy.

A **house rule** also says how a script would catch it, as `*Check:* <one line>`; a **workflow change** also says which file and rule, as `*Changes:* <file and rule>`.

## Proposed

*(none yet)*

## Accepted

*(none yet. An accepted line is moved here and gains `*Added:* <file and rule id>, <date>`.)*

## Declined

*(none yet. A declined line stays as it was, crossed out, with `*Declined:* <date>`.)*

## Done when

- C1 *(command)* Every line under **Proposed**, **Accepted** and **Declined** starts `- [ ] **P`, `- [x] **P` or `- [ ] ~~**P`, and each `P` number appears once in the file.
- C2 *(command)* Every line under **Proposed** has `*From:*`, `*Example:*`, `*Contradicts:*` and `*Proposed:*`.
