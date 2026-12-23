---
"@attalabs/process-vinaya": patch
---

Move the read-only agent session and the staging of a read-only copy of one commit into a shared module, so plan review and any other caller start the same fresh session. The staging takes optional extra read-only files.
