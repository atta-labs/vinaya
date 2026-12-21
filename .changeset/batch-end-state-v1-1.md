---
"@attalabs/vinaya": patch
---

A batch's final table and its completion line come from the same read: the tick that completes the batch writes its per-task table and merge lines before the completion line, and a start that finds the completed record writes one line per task from it.
