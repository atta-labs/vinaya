---
"@attalabs/vinaya": patch
"@attalabs/vinaya-log-sdk": patch
---

Record every infrastructure pause and name its cause: a pause decided by the ready push or the CI read now writes its `paused` event at the run's end, and the Log's list of pause causes gains `forge-unreadable`, `ci-not-finished`, `ci-setup-failed`, `evidence-not-written` and `run-setup-failed`.
