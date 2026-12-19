---
"@attalabs/vinaya-log-sdk": minor
---

Add the vocabulary module of closed lists (pause causes, ruling kinds, review finding categories and refusal reasons per check), the verified-pause and judged-tool events with their attributes, the ruling kind and finding categories attributes and the names of the checks a check run ran. Earlier-format `paused`, `resumed` and `verdicts_read` events may carry a cause, ruling kind and finding categories, and a new `tool_judged` event converts to `vinaya.tool.judged`.
