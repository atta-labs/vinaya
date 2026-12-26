---
'@attalabs/vinaya': patch
---

A test run fails for what its own children write into the runtime directory they default to. Away from CI, another process's write into the real runtime directory is a warning, not a failure.
