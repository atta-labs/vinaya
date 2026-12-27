---
'@attalabs/vinaya': minor
---

A task whose Issue carries the label `vinaya/blocked` is no longer started, by any way; the refusal names who set the label and when. A batch shows such a task as held and starts the others, and `vinaya task status` lists it. A run already going, and the merge of its pull request, are not stopped. Removing the label is enough to let the task start.
