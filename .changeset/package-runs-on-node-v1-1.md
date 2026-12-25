---
'@attalabs/vinaya': patch
---

The `surface-scope` check of the installed package now runs on Node: it looks for installed dependencies only when the default branch holds the generated-output verifier that needs them. After an install, `vinaya init` says to commit it on a branch of its own, gives the command that makes one, and says to merge it before turning branch protection on.
