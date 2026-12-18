---
"@attalabs/vinaya": patch
---

Task Issue headers can declare an optional coding agent and model. The Issue write gate checks the agent, requires an agent when a model is named, and rejects a model that dispatch recognizes as belonging to the other agent.
