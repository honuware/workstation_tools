# Compare the options of {item}

Every option of **{item}**'s decision has been built and walked through. Write the note {owner} chooses from (D10): **{question}**

The options: {options} (each with its letter, its work item, and its latest run folder).

## Steps

1. Read each option's note (`option_text`, `## Hand-over`, `## Walkthrough`) and its latest run's `walkthrough.json`, and look at each run's contact sheet.
2. Write the comparison note in `{vault}\For you\`, in exactly the format of `templates\sections\comparison-note.md`:
   - the file name: `{item}: {question}` with each of `\ / : * ? " < > |` replaced by `-`, then `.md`. If a note of that name exists, don't overwrite it: escalate;
   - the front matter (`kind: comparison`, `created`, `item`, `options` in letter order, `chosen:` empty);
   - `## The decision`: the question, each option's text exactly as the item's `## Options` has it, and **My default:** from the item's `options_default`;
   - `## Which one?`: an unticked box per option;
   - `## Recordings`: each option's latest recording;
   - `## Step by step`: a table per Part, a row per step from every option's latest run, a column per option, each cell that option's screenshots at that step, or `-`.
   The note ends with the last table row.
3. **Close:** `wst submitComparison --note "<its path>"`.

## Rules

- **compare.R1 Show, don't choose.** The only view in the note is **My default:**, which is the item's. *(check: judge C3)*
- **compare.R2 Every step of every option's latest run is in a table.** *(check: command C2)*
- **compare.R3 Change nothing but the new note.** *(check: settings `observer`; validator: no other note changed)*

Plus `common.md`'s rules.

## Done when

- C1 *(command)* `wst check comparison`: the note is in `For you\`, its front matter lists every option's work item in letter order, and `chosen` is empty.
- C2 *(command)* `wst check comparison`: every step in each option's latest `walkthrough.json` has a row in order, every embed exists, and the note ends with the last row.
- C3 *(judge)* The question, the options' wording and the default match the item's `## Options`; nothing else in the note leans toward one option.
- C4 *(command)* `wst check comparison`: every box under `## Which one?` is unticked.
