---
"@attalabs/vinaya": patch
---

The self-hosted flow v2 Engine compares its loaded commit with the trusted default branch tip before continuing. When they differ, the supervisor starts a fresh child from a private detached checkout of the verified tip, without touching the driver checkout, and the child continues the same checkpoint. Failed refreshes preserve the accepted resume decision and retry budget.
