# Format: Proposed rules

The vault's `Proposed rules.md` (plan D18 §2b): what the owner's tweaks suggest as new rules. The sorting request's answer (`prompts\opportunities.md`) adds proposals; **the owner** ticks or crosses them out; the next session that edits `workflow\` adds the accepted ones. `Proposed rules.md` in this folder is the starting copy and has the same text as this format's rules; this file is the format with its example. It must match this format exactly: the validator compares it against the run record and the item notes.

## Rules

1. Three sections, in this order, always present: `## Proposed`, `## Accepted`, `## Declined`, each with `*(none yet)*` when empty (the italic placeholder is removed when the first line is added).
2. **A proposal** is one top-level line under `## Proposed`, written by the kernel, in this form and nothing else: ``- [ ] **P<n> (<kind>)** <the rule's wording, one sentence>. *From:* <item>, <what the entry was, with the date>. *Example:* <a case someone can check>. *Contradicts:* <none, or the rule id and why>. *Proposed:* <M/d/yyyy>``. `n` counts up from 1 in the file and is never reused; `kind` is `design rule`, `house rule` or `workflow change`. A house rule ends with ` *Check:* <how a script would catch it>`, and a workflow change with ` *Changes:* <the file and rule>`.
3. **Ticked:** the owner changes `- [ ]` to `- [x]`. The next session that edits `workflow\` adds the rule to its file (a design rule: `Design rules.md`, next free `DR` number, its *Source* naming the proposal and the tweak; a house rule: the repo's house-rule list; a workflow change: the prompt or `Workflow.md` rule it names), moves the line under `## Accepted`, and appends ` *Added:* <file and rule id>, <M/d/yyyy>`. It then reruns scenarios 14 and 18.
4. **Crossed out:** the owner wraps the line's text, from `**P` to the end, in `~~`, and leaves the box unticked. The next such session moves it under `## Declined` and appends ` *Declined:* <M/d/yyyy>`. The sorting request is given the Accepted and Declined lines, and drops a proposal that restates one.
5. **A contradiction** is never added without the owner: its `*Contradicts:*` names the existing rule, and the session that would add it asks him in `## Decision needed` of the item it is working on instead.
6. Nothing else edits a proposal. The owner may write a `<name>-` line under one; it is read at the next sorting.
7. Never anyone's email address; never a raw `<` outside a code span (`\<`); dates M/d/yyyy.

## Example

```markdown
# Proposed rules

## Proposed
- [ ] **P13 (workflow change)** A choice a studio could want either way is built as a studio setting with a default, never asked as a question. *From:* Beta 12.4f, went back to you because of the workflow (12/11/2026). *Example:* the build asked whether a studio should be emailed when a card is declined. *Contradicts:* none. *Proposed:* 12/11/2026. *Changes:* `prompts\build.md`, a rule after R8.
- [ ] **P14 (house rule)** A template may not contain a literal hour and minute input. *From:* Beta 12.4f, your tweak "use the time picker" (12/10/2026). *Example:* `session-form.component.html` had two selects for hour and minute. *Contradicts:* none. *Proposed:* 12/11/2026. *Check:* a source rule that refuses `type="time"` and a pair of `mat-select` named `hour` and `minute`.
- [ ] **P15 (design rule)** A modal's close control is at its top right and is the first thing a screen reader reaches. *From:* Beta 12.4f, your tweak "the X is at the bottom" (12/10/2026). *Example:* the card-removal dialog. *Contradicts:* DR30 (focus order follows reading order): the close control would come first, ahead of the title. *Proposed:* 12/11/2026

## Accepted
- [x] **P12 (design rule)** A button that starts work is enabled again as soon as the answer comes back, whatever the answer. *From:* Beta 12.4f, caught by the walkthrough (12/10/2026). *Example:* **Pay** stayed greyed out after a decline. *Contradicts:* none. *Proposed:* 12/11/2026. *Added:* `Design rules.md` DR19's text and a new DR46, 12/12/2026

## Declined
- [ ] ~~**P11 (design rule)** Cards are rounded at 16 px. *From:* Beta 12.4a, your tweak "the corners look sharp" (12/9/2026). *Example:* the Sharing card. *Contradicts:* none. *Proposed:* 12/10/2026~~ *Declined:* 12/11/2026
```

## Facts it must agree with

- Each `P<n>` is unique in the file, and a line is in the section its checkbox says (open under Proposed, `[x]` under Accepted, struck through under Declined) once a session has moved it.
- Each `*From:*` names an item whose note has the entry it quotes, and each `*Added:*` names a file and rule id that exist.
- A proposal's `*Contradicts:*` names a rule id that exists in `Design rules.md`, a prompt or `Workflow.md`, or says `none`.
- A proposal restating an Accepted or Declined line is a fault in the sorting (scenario 18 catches it).
