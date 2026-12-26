---
'@attalabs/vinaya': patch
---

A plan is published whole or not at all when the Issue write gate refuses one of its tasks. `plan_publish` now judges every task it is about to write before it writes the first, and a refusal names each refused task with its findings and says that nothing was written.
