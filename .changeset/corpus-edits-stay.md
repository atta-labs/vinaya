---
"@attalabs/vinaya": patch
---

A task can change the hand-written part of the loop scenario corpus again. The publication step put the whole file back whenever a Developer edited it, so a task that deletes loop files could never remove them from the list. It now puts back only an edit to the digests or the layout, which the generator writes itself.
