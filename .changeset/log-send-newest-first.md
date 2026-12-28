---
'@attalabs/vinaya': patch
'@attalabs/vinaya-log-sdk': patch
---

A command's records reach the Log server again when the local copy has grown large: a send takes the newest records first. A new setting, `logs.keepUnsentDays` (30 when absent), keeps a file with an undelivered record longer than `logs.keepDays` when it is the larger of the two; with both at their defaults the local copy is still kept 90 days. Other new settings: `logs.sendSeconds`, `missionControl.quietMinutes` and `missionControl.presumedDeadMinutes`.
