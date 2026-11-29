---
"@attalabs/vinaya": patch
---

A log sink that could not record some of its events now says how many when it is drained. It counts every record handed to `log()` or `logSync()` that a failure kept from both its destination and its outbox — a refused outbox target, a failed write, a failed reopen after rotation, an invalid payload, or a failure thrown inside the call — and its drain writes one line to stderr, `vinaya: the log lost <n> record(s) it could not write — first failure: <reason>`, with no record content. A later drain writes a line only for records lost since the previous one. Nothing is counted under a destination that records nothing, for an event a failed server delivery left queued, or for records a rotation overflow removed. The first warning a process writes is unchanged: the count line passes the one-warning-per-process gate without setting it. A process that ends without draining writes no count.
