---
'@attalabs/vinaya': patch
---

The start check of a task makes some 380 fewer requests to GitHub in a repository with many plans: it no longer counts the remarks of every plan.
