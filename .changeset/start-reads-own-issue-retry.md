---
'@attalabs/vinaya': patch
---

A task's start now survives a short loss of the connection to GitHub while it reads the task's Issue: the read is made again after two, five and fifteen seconds. No write is repeated.
