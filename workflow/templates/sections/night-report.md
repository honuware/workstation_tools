# Format: Night report

The note `Night reports\<yyyy-MM-dd>.md`, one a night (plan D18 §4, Phase 6b.5): one line from each night check that ran. Each check's wrapper writes its own line when it finishes (through `wst`), and the kernel adds a line for a check that was queued and didn't run. A failure becomes a finding, triaged as any other (`Workflow.md` § Findings). It must match this format exactly: the validator compares it against the queue's results.

## Rules

1. **Properties:** `fileClass: Night report`, `date` (the day the night began, M/d/yyyy), `checks` (the number of lines), `failed` (the number of lines that failed).
2. **Layout:** the title `# Night of <M/d/yyyy>`, then one line from the kernel under `## Summary` once the night is over (a count of lines passed, failed and not run, and the list of failed checks), then `## Checks`, one bullet per check in the order they finished.
3. **A check's line** is one bullet, in this form and nothing else: ``- <h:mm AM/PM> **<check name>** (<repo>, `<commit>`): <passed|failed|didn't run>: <the result in one line>``, then, for a failure, ` Finding: [[<the finding note's name>]]`.
4. **The check name** is the repo note's gate table's name for it: `permission matrix`, `monkey crawl`, `tests in random order`, `sanitizers`, `static checks`, `passive security scan`, `slow queries`, `public pages`, `spelling`, `mutation`, `clock edges`, `live site`, and the others 6d adds. A check run on more than one repo has a line for each.
5. **The result** is the check's own summary, from its output, with numbers: `312 routes, 0 without a row`, `12 pages crawled, 0 console errors, 1 blank page`, `ten slowest queries, none slower than last week's by more than 20%`. A check that didn't run says why: `waited behind a gate for 3 hours` or `the memory check never passed`.
6. **A failed line always has a finding.** A check that fails and can't name a finding (it crashed) says `Finding: none, the check crashed: <first error line>`, and the kernel tells the owner in the 9 AM summary.
7. The note is never edited after the night; a rerun adds a line and says `rerun` after the time.
8. Never anyone's email address; never a raw `<` outside a code span (`\<`); commits 7 characters in backticks.

## Example

```markdown
---
fileClass: Night report
date: 12/10/2026
checks: 5
failed: 1
---
# Night of 12/10/2026

## Summary
4 passed, 1 failed, 0 didn't run. Failed: monkey crawl.

## Checks
- 12:40 AM **permission matrix** (knottyyoga, `4be07a1`): passed: 312 routes, 0 without a row, 0 wrong answers.
- 1:12 AM **monkey crawl** (knottyyoga, `4be07a1`): failed: 31 pages crawled, 1 console error, 0 blank pages. Finding: [[2026-12-11 bug Console error on the schedule page with a long class name]]
- 2:05 AM **clock edges** (knottyyoga, `4be07a1`): passed: 5 edges, 0 wrong bookings.
- 3:30 AM **live site** (knottyyoga, `4be07a1`): passed: 20 pages, 0 console errors, certificate expires in 71 days, sitemap valid.
- 4:15 AM **spelling** (knottyyoga, `4be07a1`): passed: 0 unknown words in 41 changed strings.
```

## Facts it must agree with

- `checks` and `failed` equal the number of bullets and the number of `failed` lines; each line's check ran (or was queued and recorded as not run) in `queue\results.log`, on the commit named.
- Each result's numbers come from the check's output, not from memory (`common.R11`).
- Each `Finding:` link names a note in `Findings\` whose `found_commit` is the commit on the line, or says why there is none.
