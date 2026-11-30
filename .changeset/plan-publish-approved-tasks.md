---
"@attalabs/vinaya": patch
---

An approved plan is published from its stored draft by the Planner's `plan_publish` tool: each approved task is written as the exact Issue the preview shows, through the Issue write gate with the draft's tasks given to the brief render, and its Issue number is recorded in the draft. A task's Issue number no longer counts toward the draft's fingerprint or the task's change hash, so recording it keeps the approval in force.
