---
"@attalabs/vinaya": patch
---

The Planner records the Principal's approval of the reviewed plan with `plan_approve`, which takes a tranche and a fingerprint and is refused when no draft is stored, when the fingerprint is not the stored draft's or when the latest review round did not approve it. `plan_review_status` reports whether the Principal approved the current fingerprint, and an approval for an earlier fingerprint does not apply to a changed draft. `plan_publish` writes nothing unless the review and the Principal both approved the stored draft's current fingerprint.
