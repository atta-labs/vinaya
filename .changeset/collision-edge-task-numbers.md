---
"@attalabs/vinaya": patch
---

A `Conflicts-with` edge that names a sibling task of the same tranche by its task number is honoured by the pinned-file collision check, in either direction and wherever the Issue write gate runs, exactly as an edge written with the sibling's Issue number. A task number never matches a task of another tranche, and a task whose own title cannot be read stays refused.
