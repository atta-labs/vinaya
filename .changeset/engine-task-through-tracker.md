---
'@attalabs/vinaya': patch
---

The Engine now reads its task (title, labels, frozen brief, objectives, source revision, Developer stop and dismissed findings) through the tracker contract, and its branch, pull request and checks through the code host. A vibe review and the brief check read their Issue the same way, and a tracker out of reach no longer blocks the process while it waits. No command answers differently.
