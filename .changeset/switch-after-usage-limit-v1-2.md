---
"@attalabs/vinaya": patch
---

A resume after a switch launches the switched agent with its own model: the Operator's resume takes the agent and the model as one pair from the held pause record, and when the agent comes from the escalation record instead it passes no recorded model, so a model recorded for one agent is never launched under another.
