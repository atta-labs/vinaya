---
'@attalabs/vinaya': patch
---

A small test round now runs before the reviewers when the default branch sets `prePush.roundTests: "change"`: a blocking red test goes back to the Developer and no reviewer starts. Tasks that touch `.github` keep the tests beside the reviewers, and `VINAYA_ROUND_TESTS_TRIAL` tries the new order on one task.
