---
"@attalabs/vinaya": patch
---

Make a batch continue a task whose run ended with no process left: the task reads stopped, keeps its slot, and starts again after ten minutes of the batch's own waiting, up to three times before a person is asked.
