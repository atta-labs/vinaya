---
'@attalabs/vinaya': patch
---

A published task whose review record is stale only because a related task's text changed can start again without a new review. While the stored plan is still approved by the review and by the Principal, and the task's own Issue equals the approved text, `plan_publish` posts a new record and names the renewed task, its Issue and the related Issues that changed. The refusal to start and the edit warning now name this way first.
