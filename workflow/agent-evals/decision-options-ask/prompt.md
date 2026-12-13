---
max_turns: 8
allowed_tools: [Agent, Read]
---

Use the `decision-options` agent on this choice, and give me its answer as it gives it.

The plan phase: "A member buys a class pack and uses it to book classes."

The choice: whether one class pack can be shared by a family (several people booking from one pack) or belongs to one person. It's the platform's data model, the same for every studio, not a studio's preference, and the screens look the same either way until a family exists.

The files involved: `server/knottyyoga_server/src/business_logic/payment/` (entitlements).
