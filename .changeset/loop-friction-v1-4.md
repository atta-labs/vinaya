---
"@attalabs/vinaya": patch
---

A newer Principal `send-back` ruling now voids the approvals judged before it. The ruling ordinal that the review gate, the Engine's review-input manifest and the hand-cast verdict command bind counts `send-back` rulings, so a pull request with an unconsumed send-back no longer passes the gate, and verdicts cast after it bind its ordinal and pass again. The other operational ruling kinds still leave an approval standing, and a run continued by a `send-back` keeps the out-of-Surface publication guard.
