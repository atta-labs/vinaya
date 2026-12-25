---
'@attalabs/vinaya': patch
---

`vinaya build --approve` and `vinaya vibe ship --approve` now stop when a published Issue differs from the approved text, naming the task and the Issue, and go on when the same command is run after the repair. Other warnings of a publication are printed. `plan_publish` names each task that got no review record in `withoutReviewRecord`.
