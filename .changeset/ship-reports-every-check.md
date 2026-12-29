---
'@attalabs/vinaya': patch
---

In a repository without a branch rule, `vinaya vibe ship` now reports every check. Its closing line used to say the checks were still running for good; it now says which checks failed, that some are still running, that all passed, or that no check has reported yet.
