---
'@attalabs/vinaya': patch
'@attalabs/vinaya-log-sdk': patch
---

A command's records reach the Log server again when the local copy has grown large: a send takes the newest records first. A record that was never sent now stays in the local copy for `logs.keepUnsentDays` (30 when absent) instead of `logs.keepDays`, and is deleted after that. New settings: `logs.keepUnsentDays`, `logs.sendSeconds`, `missionControl.quietMinutes` and `missionControl.presumedDeadMinutes`.
