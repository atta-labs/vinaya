---
"@attalabs/vinaya": patch
---

Make `vinaya batch run` merge a pull request whose newest Principal ruling after the approvals is a `rerun`, `continue` or `answer`: only the other ruling kinds, and an untyped or malformed ruling marker, hold the merge.
