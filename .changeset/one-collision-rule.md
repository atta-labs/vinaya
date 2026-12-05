---
"@attalabs/vinaya": patch
---

The number of pinned files two tasks share, against `planning.collisionThreshold`, is now the one rule that decides whether they must declare `Conflicts-with`, on every path: `plan_draft_check`, the Issue write gate behind `task_issue_create`, `task_issue_edit` and `plan_publish`, and the coherence sweep. Two tasks whose `## Surface` `in:` lists name the same folder, or a folder and its subfolder, are no longer refused for that alone, whether or not they share a Milestone; the write gate no longer reads the Milestone's other open task Issues for it. The coherence sweep now applies the pinned-file count to every pair of open task Issues and reports a pair at or above the threshold with no edge as `file-collision`. A `Conflicts-with` edge declared below the threshold is still accepted and still keeps the two tasks apart.
