---
"@attalabs/vinaya": patch
---

Make `vinaya batch run` try a refused task start again only after what refused it changes: a rate limit waits for its reset, an unreachable code host, a timeout or a thrown start error waits one minute doubling to fifteen, and any other refusal waits for a change of the task Issue, the default branch's commit or the main checkout's uncommitted tracked changes.
