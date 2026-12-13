---
"@attalabs/vinaya": patch
---

The self-hosted flow v2 Engine checks its loaded loop sources against the trusted default branch before continuing. When the sources change, the supervisor fast-forwards the clean driver checkout and starts a fresh child from the same checkpoint. Failed refreshes preserve the accepted resume decision and retry budget, and unrelated default-branch changes leave the running child in place.
