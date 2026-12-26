---
'@attalabs/vinaya': patch
---

A draft pull request on a task's branch means the task is still in review: a start, a restart, a cancel, the wait at a usage limit, the batch and the pre-push hook read the task as one with no pull request yet, and the batch still starts no task that conflicts with it.
