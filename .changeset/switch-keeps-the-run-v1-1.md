---
"@attalabs/vinaya": patch
---

A switch to the other agent no longer drops a run's saved state that is in order but was left in write-ahead mode. When a saved state cannot be read, the switch now says so.
