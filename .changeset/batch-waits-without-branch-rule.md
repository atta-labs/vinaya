---
'@attalabs/vinaya': patch
---

In a repository without a branch rule, a batch no longer merges before the tests end. When the code host requires no check, the merge step now waits until every check, commit status and workflow run on the head has finished and passed, and until two minutes after the newest workflow run was created.
