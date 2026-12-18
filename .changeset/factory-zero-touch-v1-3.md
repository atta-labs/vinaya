---
"@attalabs/vinaya": patch
---

Read a task's `Depends-on` and `Conflicts-with` edges only from the labeled spans that open its Dependency rationale, so a labeled span written later in the prose declares no edge; the Issue write gate and the whole-draft check refuse such a span, naming it, and the edge amender writes a changed edge into the opening declaration.
