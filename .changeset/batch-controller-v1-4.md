---
"@attalabs/vinaya": patch
---

Make `vinaya batch run` dispatch the tranche's ready tasks through the task start path, one worker per task, until every task is merged, cancelled or paused.
