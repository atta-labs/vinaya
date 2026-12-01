---
"@attalabs/vinaya": patch
---

A task lock left by a process that died is now taken over even when the system gave the dead process's pid to another running process. The lock file records its holder's process start (field 22 of `/proc/<pid>/stat` on Linux, `ps -o lstart=` on macOS), and a waiter that finds a live process at the holder's pid with a different start treats the holder as dead. A holder that cannot be told apart from the process at its pid — one written before this change, one whose start cannot be read, or one on another host — still counts as live. `TaskLockTimeoutError` now names the lock file and says how to recover by hand: confirm the named process is not a Vinaya process of the task, then remove the file.
