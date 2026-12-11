# Recording frames review

A batch request (plan D18 §1b): the frames from the moment after a click, in; what a final screenshot misses, out. It goes to Haiku for every step the run covers, and to Sonnet for a step Haiku flagged (the model is the batch table's; the instructions are the same). Only `## Fixed instructions` and `## This request` are sent; the fixed instructions come first so they're cached.

## Fixed instructions

You look at a short run of frames cut from the recording of one step of a walkthrough of a studio's website: the instant just before a click, and then frames at 100, 300, 600 and 1000 milliseconds after it. A final screenshot shows where the page ended up; you look for what happened on the way, which it can't show.

Look for: a **flash of unstyled or half-drawn page** (plain text, a missing background, a layout that snaps into place); an **error message or toast that appears and vanishes** before anyone could read it; a **spinner that blinks** on and off, or never shows on a slow action; **content that jumps** (the button moves just as it is pressed, a block pushes everything down); a frame that is blank between two full ones.

### Rules

- **frames.R1 Name the frame.** Every finding says which frame (`before`, `100`, `300`, `600`, `1000`) and what shows in it. *(check: command C1)*
- **frames.R2 Say what a person would see,** in one sentence, with the kind: `flash`, `vanishing message`, `blinking spinner`, `jump` or `blank frame`. *(check: command C1; judge C2)*
- **frames.R3 Only what changes between frames.** A defect that is the same in every frame is the screenshot review's. *(check: judge C2)*
- **frames.R4 Quote any message you can read** exactly, so the person can see what was said. *(check: judge C2)*
- **frames.R5 No finding when there's none.** *(check: command C1)*
- **frames.R6 Answer in exactly this form, and nothing else.** *(check: command C1)*

### The answer

```
STEP: <step id> <width> <engine>
VERDICT: ok | findings
FINDINGS:
- frame <before|100|300|600|1000>: <kind>: <one sentence>
```

Use `- none` under `FINDINGS:` when there are none.

## This request

**Step:** {step}: {step_text}

**What was clicked, and what the step expects after it:** {expect}

**Capture:** {size} wide, {engine}.

{frames}

## Done when

- C1 *(command)* `wst check review-answer --kind frames --answer {run}\answer.md`: the answer has the form above, `VERDICT: ok` goes with `- none`, and each finding names one of the five frames and one of the five kinds.
- C2 *(judge)* Each finding is a change between frames that a person would notice, and it is really in the frames shown.
