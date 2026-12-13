---
max_turns: 8
allowed_tools: [Agent, Read]
---

Use the `decision-options` agent on this choice, and give me its answer as it gives it.

The plan phase: "A member books a class. Today they open the class, then a booking page, then confirm."

The choice: where booking happens, for every studio on the platform (it's how the product works, not a studio's preference): a **Book** button on each class card on the schedule, which books in one step with an undo; or the class's own page with a **Book** button and a confirm step; or a booking drawer that slides in over the schedule.

The files involved: `ui/src/app/calendar/` (the schedule and class pages).
