---
'@attalabs/vinaya': patch
---

A task lock left by a dead process is now taken over when the waiting process was given the same process id, as often happens in a restarted container. The two process starts are compared, so a lock the waiting process itself holds is still never taken over.
