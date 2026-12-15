---
"@attalabs/vinaya": patch
---

Make `vinaya batch run` start the tasks a merge made ready in the same tick, and record the batch as completed, with each task's outcome, its Principal ruling count and the batch's wall time, only when every task's pull request is merged or the task is cancelled.
