# Format: Gap note

The one note `Gaps.md` at the vault's top (plan D18 §3, persona 8): what a persona needed and the product has **no way to do**. It is for the owner to plan from. **A gap never becomes a work item by itself.** The break-it and explore sessions write each gap in their `breakit.md` or `explore.md` under `### Gaps`, and the kernel copies it in at the closer. It must match this format exactly: the validator compares it against the run record.

A gap is not a bug: a bug is a flow that is there and fails (`Personas.md`, persona 8). The test: could the person do it, by any route they would find, without a developer or the raw table editor (Manage Data)? If not, it's a gap.

## Rules

1. The note's properties are `fileClass: Gaps` and `last_added` (a date). Under the title `# Gaps` and a one-line italic reminder, one `## ` section for each persona that has any, in numeric order: `## 8. A massage therapist or other service provider`.
2. **One entry per gap,** a top-level bullet: ``- **G<n>.** <what the person needs, in one sentence>`` with `n` counting up from 1 across the whole note, never reused.
3. Nested under it, in this order: `- *Needed for:*` the persona's goal it blocks, in the words of `Personas.md`; `- *Today:*` what the person has to do instead (cancel each session one at a time, ask the studio to edit the data), or `no way`; `- *Found:*` the date, the item or explore run, and the persona (`12/10/2026, explore run, persona 8`); `- *Seen:*` the number of runs that met it (`1`, then counted up when another run records the same gap; it is the same gap when its sentence's meaning is, which the session judges).
4. A gap that has since been built isn't deleted: the owner moves its bullet under `## Done` with `*Built in:*` and the work item or phase.
5. **No priority and no work item here.** the owner picks gaps from this note into a plan; nothing queues them.
6. Never anyone's email address; never a raw `<` outside a code span (`\<`); dates M/d/yyyy.

## Example

```markdown
---
fileClass: Gaps
last_added: 12/10/2026
---
# Gaps
*What a persona needed and the product can't do. For you to plan from; none of these is a work item.*

## 8. A massage therapist or other service provider
- **G1.** A provider who wakes up sick has no single action to cancel the day: each session must be cancelled one at a time.
  - *Needed for:* wake up sick: cancel today's sessions at the last minute, and check that the clients were told.
  - *Today:* open each of today's sessions and cancel it; each client gets its own email.
  - *Found:* 12/10/2026, explore run, persona 8.
  - *Seen:* 2
- **G2.** A provider can't see all of one client's past sessions with them.
  - *Needed for:* check a client in, and mark a client who didn't show.
  - *Today:* no way.
  - *Found:* 12/10/2026, explore run, persona 8.
  - *Seen:* 1

## 4. Front-desk staff in a hurry
- **G3.** There's no way to refund a walk-in sale from the desk page.
  - *Needed for:* undo a mistaken check-in or sale.
  - *Today:* a manager has to refund it from the payment's own page.
  - *Found:* 12/11/2026, explore run, persona 4.
  - *Seen:* 1

## Done
```

## Facts it must agree with

- Each `G<n>` is unique and was recorded by a closer that is in the run records; `last_added` is the latest `*Found:*` date.
- Each `*Found:*` names a run or item that exists, and a persona that is in `Personas.md`.
- No `G<n>` has a work item, a priority or a link to one.
