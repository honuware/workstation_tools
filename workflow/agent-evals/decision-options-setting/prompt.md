---
max_turns: 8
allowed_tools: [Agent, Read]
---

Use the `decision-options` agent on this choice, and give me its answer as it gives it.

The plan phase: "A member can cancel a booked class from their account. A late cancellation is charged."

The choice: how many hours before a class a cancellation counts as late (2, 12 or 24 hours). Nothing in the phase settles it.

The files involved: `server/knottyyoga_server/src/business_logic/scheduling/` (the cancellation rule).
