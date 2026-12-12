---
"@attalabs/vinaya": minor
---

`vinaya vibe ship` no longer runs a plan review. A vibe Issue is a short record of a change that is already finished, so the Planner now stops as soon as the draft passes the whole-draft check, and `--approve` records the Principal's approval and publishes it without reading a review verdict. `plan_approve` and `plan_publish` accept a vibe draft — a single-Issue draft that names a head and carries the `vinaya/vibe` label — once `plan_draft_check` passed at its current fingerprint, and post no review record on its Issue; every other draft still needs an approving review round. The pull request's own checks and code review gate the change.
