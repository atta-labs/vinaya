---
'@attalabs/vinaya': patch
---

A change of a published task is now refused, with the reason, when its task list cannot be read from the code host. Before, the change was written without its brief being graded, and the reason given said the task was not in the list. A start of a task and a run's own repairs are not refused: they skip that check and say the list could not be read.
