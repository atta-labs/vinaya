---
"@attalabs/vinaya": patch
---

The Planner's `plan_publish` posts a review record on each approved published task, as a comment marked `vinaya:plan-review:v1` that edits nothing on the Issue. It names the approved fingerprint, the review question version, the hash of the task's published text and the hash of the published text of each task it depends on or conflicts with. A change to a task makes its own record and the records of the tasks related to it stale, a change to the review question version makes every record stale, and an unrelated task stays current. `plan_review_status` reports each published task's record as current, stale (naming what changed), missing or unread.
