---
"@attalabs/vinaya": patch
---

A new run starts only for a task whose review record is current. Posting the first frozen brief of a tranche task or of a single Issue — `vinaya task run`, the task tools' start and `vinaya-task-brief` without `--supersede` — is refused when the task's review record is missing or stale, naming which, what changed when stale, and the planner tools that bring the task back (`plan_draft_from_issues`, `plan_review_start`, `plan_approve`, `plan_publish`); nothing is posted and no agent starts. A record that cannot be read refuses as a failed read, never as a missing one. A run already started continues: a superseding brief, a resume, a repair and the push checks never read the record. `brief_render` of a published Issue lists a missing or stale record among the reasons the task cannot start yet; `plan_draft_preview` of an unpublished draft task does not.
