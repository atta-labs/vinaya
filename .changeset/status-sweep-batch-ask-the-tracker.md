---
'@attalabs/vinaya': patch
---

Status, the sweep and a batch now read tasks and their comments through the tracker contract, not by asking GitHub about an Issue directly. No command answers differently, apart from two limits that are gone: a status lists every open task, not only the newest 200, and a batch queue no longer refuses to plan at 1000 open Issues.
