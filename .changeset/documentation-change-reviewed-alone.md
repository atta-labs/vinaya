---
"@attalabs/vinaya": patch
---

A change confined to a task's `## Documentation` section, such as the Principal's `task_documentation_edit`, now makes only that task's own review record stale. Each review record `plan_publish` posts names, beside each related task's hash, the hash of its text outside that section, so the related tasks' records stay current; a record posted before that line keeps judging the whole text. A later review round judges such a task alone, without its related tasks, and `plan_publish` then posts a new record on that task only. Any other change still stales the related tasks' records and brings them into the next round.
