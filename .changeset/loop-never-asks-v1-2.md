---
"@attalabs/vinaya": patch
---

The Engine now accepts a Developer `needs_ruling` question only when it names a scope decision (`amend_brief`, `widen_surface` or `supersede_task`); a question the brief already settles is refused with the instruction to decide it and record an assumption. Blocked claims are routed on the controller's own observation, and authenticated Developer tool refusals and refused questions are counted once each in a durable per-task ledger that stops the task at three consecutive or twenty total refusals.
