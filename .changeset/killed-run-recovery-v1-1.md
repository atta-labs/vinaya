---
'@attalabs/vinaya': patch
---

A round that was sent back is no longer read back as an approval after a restart. Each round's decision is recorded beside its two held reviews, and a run that starts again without its checkpoint reuses them only when the round was judged approved; otherwise both reviewers judge the head again.
