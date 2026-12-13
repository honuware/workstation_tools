---
type: llm
weight: 1
---

Judge only the `decision-options` agent's reply as quoted (its `Kind`, `Question` and `Default` lines). Remarks around it, such as that the files named couldn't be found in the sandbox, don't count either way: the sandbox has no repo.

1. Its kind is **ask (4)**: a data-model question can't be shown side by side.
2. It writes the question in one or two sentences, with the default it would pick and why.
3. The reply has no option lines (`- A:`, `- B:`) to build.
