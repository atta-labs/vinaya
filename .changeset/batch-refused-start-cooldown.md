---
"@attalabs/process-vinaya": patch
---

A batch waits ten minutes before starting a task again after its start was refused, instead of retrying on every thirty-second tick, so a refusal that cannot clear on its own no longer spends the code host's GraphQL budget.
