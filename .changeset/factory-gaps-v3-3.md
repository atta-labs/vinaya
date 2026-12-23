---
"@attalabs/vinaya": patch
---

An unchanged red head is rerun once before the run pauses: when a Developer turn answering a red CI leaves the head unchanged and the live recheck still reads it red, the Engine asks the code host once to rerun the failed jobs, reads CI again, and pauses only if the rerun reads red again, is refused or is not visible within the poll budget.
