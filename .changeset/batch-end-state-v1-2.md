---
"@attalabs/vinaya": patch
---

A finished task no longer reads paused from a pause it recovered from: its status, escalation read and start hold read treat a pause as over once the task's driver log records, after the pause, the run's finish or its pull request's merge.
