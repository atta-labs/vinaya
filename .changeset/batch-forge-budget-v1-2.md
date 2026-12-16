---
"@attalabs/vinaya": patch
---

A batch reads the code host less often while nothing changes: the wait doubles from the tick interval up to five minutes, a change in a task's run reading or a dispatch returns it to the tick interval, and a read refused for a rate limit waits until the reset the refusal reports (five minutes when none is read) and then reads again.
