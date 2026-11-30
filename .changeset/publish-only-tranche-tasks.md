---
"@attalabs/vinaya": patch
---

A tranche task is written only by `plan_publish`: `task_issue_create` and the standalone Issue script refuse an Issue that carries a tranche label, and `plan_review_status` reports each published task whose live Issue title or body differs from the approved draft as drifted, and one it could not read as unread.
