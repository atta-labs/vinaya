---
'@attalabs/vinaya': patch
---

A run whose process is killed while it waits is replaced by one that waits again. A replacement of a paused run returns to the same pause in every repository, not only in Vinaya's own source, and a replacement of a published run watches its pull request until it is merged or closed.
