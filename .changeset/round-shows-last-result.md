---
"@attalabs/vinaya": patch
---

A round that closes again after being reopened now reads with its last result. The Log reader keeps a second close and still drops a record sent twice, and the stats answers count a round green once its run records that every review passed.
