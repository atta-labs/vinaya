---
'@attalabs/vinaya': patch
---

A task now goes on by itself after a push of a rebased branch was stopped during its checks, for example by a restart of the computer: the branch goes back to its commit before the rebase, and the next publication starts over.
