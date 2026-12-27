---
"@attalabs/vinaya": patch
---

A review round now records which findings are the same as before: open, carried over, new, resolved and reopened, by each finding's identity and not by its wording. Nothing the loop decides changes. `vinaya stats` uses them to count findings seen again, for runs that record them. The two questions that read "Not known", about checks that fail and then pass on the same code and about findings that stop a run, now answer from what the Log holds.
