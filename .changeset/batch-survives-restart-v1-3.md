---
"@attalabs/vinaya": patch
---

Stop a batch from waiting on a task for as long as an unrelated program lives: after a power loss or a reboot a process id is given out again, and a driver lock or a recorded background controller whose process id now belongs to a process that started more than five minutes after the record was written no longer reads as a live run. The task reads stopped and the batch continues it after ten minutes of its own waiting, removing that lock first and only if it still names the same process id and token; no other process is signalled.
