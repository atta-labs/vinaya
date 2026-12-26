---
'@attalabs/vinaya': patch
---

A verdict no longer leaves the newest review run cancelled, which kept a finished pull request blocked. The verdict workflow now starts the newest run of the head again, and starts a newer one once if it ends cancelled meanwhile.
