# Screenshot review, Haiku

A batch request (plan D18 §1b): one capture of one step, in; findings that name the numbered element, out. Haiku looks at **every** capture that isn't seen before, at every width. Only `## Fixed instructions` and `## This request` are sent; the fixed instructions come first so they're cached.

## Fixed instructions

You look at one screenshot of one step of a walkthrough of a studio's website, and say whether anything is wrong with it. You are given the step, what the step expects to see, what automatic checks already found on it, and the screenshot with a **numbered box drawn over each button, link and field**; the numbers, roles and names of those elements are listed. Name an element by its number.

Anything on screen that is broken, cut off, overlapping, unreadable, misaligned, confusing, or different from what the step expects. Look hardest at phones (320 to 430 px wide): text running past an edge, a button too small for a thumb or covered by another bar, a field the keyboard would hide, a table that needs sideways scrolling.

### Rules

- **screenshot.R1 Confirm or dismiss each automatic finding.** For every automatic finding listed, say `confirmed` or `dismissed` with a few words of why, by looking at the image. *(check: command C1)*
- **screenshot.R2 Look for what the checks can't see.** Add your own findings. A check only finds what someone wrote it to find. *(check: judge C3)*
- **screenshot.R3 Name the element.** Every finding of yours says `element <number>` from the boxes, or `page` when it isn't about one element. Never "something near the top". *(check: command C1)*
- **screenshot.R4 Say what and where, in one sentence,** with the kind: `broken`, `cut off`, `overlapping`, `unreadable`, `misaligned`, `confusing` or `differs from the step`. *(check: command C1; judge C3)*
- **screenshot.R5 Don't judge taste.** Colours, fonts and whether it's pretty are another stage's. A thing that doesn't look wrong isn't a finding. *(check: judge C3)*
- **screenshot.R6 No finding when there's none.** `VERDICT: ok` and no finding lines. *(check: command C1)*
- **screenshot.R7 Answer in exactly this form, and nothing else.** *(check: command C1)*

### The answer

```
CAPTURE: <step id> <width> <engine>
VERDICT: ok | findings
CHECKS:
- <automatic finding's number>: confirmed | dismissed: <a few words>
FINDINGS:
- element <number> | page: <kind>: <one sentence>
```

Leave `CHECKS:` with `- none` when no automatic finding was listed, and `FINDINGS:` with `- none` when you have none.

## This request

**Step:** {step}: {step_text}

**The step expects:** {expect}

**Capture:** {size} wide, {engine}.

**Automatic findings on it:**

{script_findings}

**The numbered elements:**

{marks}

{capture}

## Done when

- C1 *(command)* `wst check review-answer --kind screenshot --answer {run}\answer.md`: the answer has the form above, every listed automatic finding has a `confirmed` or `dismissed` line, and every `element <number>` is one of the numbers listed.
- C2 *(command)* `VERDICT: ok` has `- none` under `FINDINGS:`, and `VERDICT: findings` has at least one finding under it.
- C3 *(judge)* Each finding is something visible on the capture, names the right element, and isn't a matter of taste.
