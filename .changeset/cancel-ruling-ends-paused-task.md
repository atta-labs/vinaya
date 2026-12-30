---
'@attalabs/vinaya': patch
---

A ruling of the kind `cancel` ends a paused task instead of continuing it. A `--resume` or `task_resume` of a pause whose newest ruling is a `cancel`, or one whose kind cannot be read, is refused and records no decision.
