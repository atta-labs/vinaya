---
"@attalabs/vinaya": patch
---

The Engine rechecks CI on the exact commit when the Developer answers a red CI send-back without changing the head. A green recheck continues through the normal approval and publication flow, pending checks use the existing poll budget, and a still-red head pauses with the current failing checks.
