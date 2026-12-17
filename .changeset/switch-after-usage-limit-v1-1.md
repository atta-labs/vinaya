---
"@attalabs/vinaya": patch
---

A switch to another agent ends the old agent's usage-limit wait at once: the Engine's post-halt watch compares the agent the usage-limit pause names with the agent the held pause record now names, and when they differ it claims the resume without waiting for the old agent's reset.
