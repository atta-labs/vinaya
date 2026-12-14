---
"@attalabs/vinaya": patch
---

A task review record now stays current when the task's own text, or the text of a task it names, differs from what the record names only in its `## Surface` lines or its `Depends-on` and `Conflicts-with` edges. `plan_publish` posts a hash of the reviewed parts without those three, and a hash of each of them; a change to the Objectives, Premises, Test plan, Stop conditions, labels, pinned files or the `Out:` clause still makes the record stale, and a record posted without the new hashes is judged as before. `plan_review_status`, and the output of the first brief, name each Surface or edge change accepted without review.
