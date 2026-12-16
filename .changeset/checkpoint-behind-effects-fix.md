---
"@attalabs/vinaya": patch
---

A re-entered run resumes in its own checkpointed round instead of refusing for effects an earlier run generation recorded at higher input versions, and a pause raised again after its escalation's decision was consumed takes a new escalation id, so `task_cancel` and `task_resume` can act on it.
