---
"@attalabs/vinaya": patch
---

Make the Issue write gate refuse a task Issue that mentions `Doc-ack` when a file its Boundary pins matches a doc-owners binding whose document is inside the repository and no matched binding points at a URL. The refusal names each pinned file, the binding line and the document, and tells the Planner to edit that document in the task and drop the `Doc-ack` instruction.
