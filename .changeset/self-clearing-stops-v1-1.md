---
"@attalabs/vinaya": patch
---

A push held only by the code host's rate limit waits for the reset even after refused commits in the same turn: the commit refusals the publish got past no longer stand in the consecutive count, and still count toward the task total.
