---
"@attalabs/vinaya": patch
---

A batch run survives a failed code host read: the tick that could not read decides, dispatches and merges nothing, the run writes the failed read and its error as one line, and reads again on the next tick.
