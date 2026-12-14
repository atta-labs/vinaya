---
"@attalabs/vinaya": patch
---

A task whose dispatch repair declares a new importer of a pinned file out of scope now starts in the same dispatch. The repair changes text the task's review record judges, so the record, and the record of each task it names, used to go stale and refuse the start. After the repaired text is written, the dispatch posts a refreshed record, with the same fingerprint and review question version, on the repaired task and on each task its record names, but only for a record that was current before the repair; a record that was already stale or missing still refuses, and the plan-repair comment names each record refreshed.
