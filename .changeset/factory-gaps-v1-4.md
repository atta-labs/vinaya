---
"@attalabs/vinaya": patch
---

A batch now waits ten minutes for a live driver when a task reads as a run that exited on its host, so a run restarted in place no longer ends the batch and leaves its pull request unmerged.
