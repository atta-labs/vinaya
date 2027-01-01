---
"@attalabs/vinaya": patch
---

A task start finds the task's Issue, reads its state, its blocked label with who set it and when, and the title and labels of its branch through the tracker, without blocking the process while a read is repeated. The lookup by plan and number reads every open Issue of the plan. No command answers differently.
