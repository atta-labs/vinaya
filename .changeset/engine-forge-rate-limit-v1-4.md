---
"@attalabs/vinaya": patch
---

Stop a push refused by the code host's rate limit from counting toward the Developer's refusal bound: the refusal waits for the reset, and a `tooling_unavailable` report after it pauses for the infrastructure and resumes on its own instead of reaching the Principal.
