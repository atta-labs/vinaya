---
"@attalabs/vinaya": patch
---

The start checks read tasks through the tracker contract, with unchanged refusals. The dispatch-readiness check, the existing-work verification, the frozen text check and the reference check ask the tracker for one task, and read the run's saved copy in the automatic checks. Requests that ask for several tasks at once, or for tasks with their pull requests, are made in the code host's folder, each still one request with the same text.
