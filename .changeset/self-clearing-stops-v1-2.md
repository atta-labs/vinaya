---
"@attalabs/vinaya": patch
---

Refuse a start on an Engine source checkout that is not clean before the run holds the task reservation, so the batch holds the task, tells it once with the runner's own stop line, and starts it again once the checkout, counting untracked files, changes.
