---
'@attalabs/vinaya': patch
---

A push right after a sibling task's merge is no longer refused for a close-out comment that is still being written. The coherence check requires the comment from 30 minutes after the merge, and until then the branch check prints a warning that names the Issue.
