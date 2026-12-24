---
"@attalabs/vinaya": patch
---

The archivist's post-merge job records the merge of every task's pull request in the Log, with the merge's own time and the login that merged it, so a task reviewed outside a loop run and merged by a person shows as merged in Mission Control. The generated archivist workflow gives its archive step the Log token; without the secret nothing is sent and the job never fails for it.
