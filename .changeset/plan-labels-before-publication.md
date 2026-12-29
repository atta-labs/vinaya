---
'@attalabs/vinaya': patch
---

Whole-plan checks now report labels missing from the repository before publication. When automatic approval is enabled and a publication attempt wrote no Issues, rerunning the same build command can correct the plan, review it again and continue publishing.
