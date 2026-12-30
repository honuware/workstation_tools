---
fileClass: Filed issue
kind: Bug
ready: false
priority:
size: small
repo: "[[corner_shop]]"
filed_from:
filed_on: {{DATE:MM/DD/YYYY}}
problem:
work_item:
---
# {{TITLE}}

*Fill in what you know; every part may be left empty except the first. No `priority` means the project's. Then tick `ready` above: within a minute or so it's in the work queue (`views/Queue.base`). If it isn't, `problem` says why. To drop it, delete this note.*

## Phase 1 — {{TITLE}}

### What happens
- 

### What should happen instead
- 

### Where, and how to make it happen
*The page, who was signed in, and the steps.*
- 

### The owner's notes
*Anything else: what to leave alone, how it should look, choices you've already made. These decide.*
- 

### To do
- [ ] Find the cause and fix it, with a test that fails without the fix.
- [ ] Write the walkthrough below: one click or field per line, and an Expect for each thing to see. Write "Nothing to see" and why if no page, email or endpoint changes.

### Walkthrough
*Written by the build.*

**Done when**
- C1 *(judge)* What should happen instead, happens; what happened before no longer does.
- C2 *(judge)* Every one of the owner's notes is followed, or answered in the work item's `## Hand-over`.
- C3 *(command)* The repo's gates for an item pass on the branch.
