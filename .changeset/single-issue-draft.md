---
"@attalabs/vinaya": patch
---

A single-fix Issue outside any tranche is drafted, checked, previewed, reviewed and approved before it is written. `plan_draft_submit` accepts a one-task draft marked `singleIssue`, under a draft name of the Planner's choosing; its preview shows the title as written, with no tranche label, and the brief that Issue's start freezes. `plan_publish` writes it as one Issue with its review record, so it can start at once, and after an interruption adopts an open Issue only when it has no tranche label, equals the preview, was created after the publication began and is the only one that does. `task_issue_create` now refuses every Issue that was not published from an approved draft, naming `plan_draft_submit` and `plan_publish`; its validate-only mode and `task_issue_validate` still grade the text.
