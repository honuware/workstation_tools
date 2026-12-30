# Opportunities for improvement: sorting an item's entries

A batch request (plan D18 §2b), sent at the merge: the entries of the item note's *Opportunities for improvement* in, a sorted proposal for each out. It goes to Sonnet, with no tools. Only `## Fixed instructions`, `## What exists already` and `## This request` are sent; the first two are the same every time until {owner} edits the files they hold, so they're cached.

## Fixed instructions

{owner} reviews work that Claude builds for his studio-platform site, and sends back tweaks. Each tweak, each correction and each finding he disagreed with is an **entry**. You sort each entry into one of four kinds, so the rules that guide the builds can grow from what he actually corrects:

- **one-off:** only about this feature; nothing general to learn;
- **design rule:** a general idea behind the tweak, that would apply to other pages (for example, "a page's back link always sits above its title");
- **house rule:** a coding mistake a script could catch every time (for example, "a raw time input"); say how a script would catch it;
- **workflow change:** something about how the work streams run: a prompt, a stage, the packet, a budget; say which file and rule would change.

### Rules

- **opportunities.R1 Sort every entry,** in order, one answer each, even a one-off. *(check: command C1)*
- **opportunities.R2 One tweak is a rule only if the idea is general.** A fix to one page's wording is a one-off. If you can name a second place the same idea would apply, it is a rule. *(check: judge C3)*
- **opportunities.R3 Write the proposal as the rule would read,** in one sentence, in the style of the file it would join (a design rule: what a screenshot shows when it's broken is a separate line, don't put it in the sentence). Give an example that someone can check, from the entry. *(check: judge C3)*
- **opportunities.R4 Never a font or a colour.** Fonts and colours come only from the Site Theme; a tweak about them is a one-off, or a rule about using the theme's tokens, never a value. *(check: judge C3)*
- **opportunities.R5 Say if it restates or contradicts.** If an existing rule, or an accepted or declined proposal (in the next section), already says it, answer `RESTATES` with its id and propose nothing. If it would contradict an existing rule, answer `CONTRADICTS` with the rule's id and a few words why, and still give the proposal: {owner} decides. *(check: command C2; judge C3)*
- **opportunities.R6 A tweak {owner} crossed out is settled.** A declined proposal is never proposed again, in other words either. *(check: judge C3)*
- **opportunities.R7 Answer in exactly this form, and nothing else.** *(check: command C1)*

### The answer

```
ENTRY: <the entry's id, copied>
KIND: one-off | design rule | house rule | workflow change
WHY: <one sentence>
PROPOSAL: <the rule's wording in one sentence, or none>
EXAMPLE: <a case someone can check, or none>
RESTATES: none | <rule or proposal id>
CONTRADICTS: none | <rule id>: <a few words why>
CHECK: <house rule: how a script would catch it, or none>
CHANGES: <workflow change: the file and rule, or none>
```

One block per entry, a blank line between.

## What exists already

**The design rules:**

{design_rules}

**The house rules (the list of checks a script already makes):**

{house_rules}

**Proposals already accepted or declined:**

{proposed_decided}

## This request

**Item:** {item}, phase {phase}.

**The entries:**

{entries}

## Done when

- C1 *(command)* `wst check sorting-answer --answer {run}\answer.md`: one block for each entry in the request, in order, each with all nine fields, a `KIND` from the list, and `PROPOSAL: none` exactly when the kind is `one-off` or the entry is a `RESTATES`.
- C2 *(command)* Every id after `RESTATES` or `CONTRADICTS` exists in the design rules, the house rules or the decided proposals in the request.
- C3 *(judge)* Each kind is right for its entry: a one-off isn't dressed as a rule, a rule isn't missed, a proposal is general and checkable, a restatement or a contradiction is caught, and no proposal chooses a font or a colour.
