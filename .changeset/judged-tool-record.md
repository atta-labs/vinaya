---
"@attalabs/process-vinaya": patch
---

Each Developer tool call the Engine observes now writes one `tool_judged` event naming the round, the tool and the checks that judged the call, with the refusing check and its reason for a refused call. Each Developer tool declares its ordered gates beside its definition, and a failed event write is narrated without changing the call's result or the refusal ledger.
