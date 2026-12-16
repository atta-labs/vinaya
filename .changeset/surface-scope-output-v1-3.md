---
"@attalabs/vinaya": patch
---

A batch merges a pull request whose newest code review approval and security review pass judged an earlier head when the published head carries the same own patch, as a merge of the default branch that adds no task change does. A head that adds a task change, or whose own patch cannot be read, still waits.
