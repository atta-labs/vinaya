---
'@attalabs/vinaya': patch
---

A batch of the installed package now starts on Node. It runs no source checkout around the package, starts its tasks with its own installed command line instead of whatever `vinaya` the PATH holds, and removes a stale driver lock without Bun.
