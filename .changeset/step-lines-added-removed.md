---
"@attalabs/vinaya-log-sdk": minor
"@attalabs/vinaya": patch
---

An edit or create step records how many lines it added and removed. `log.agent.stepStarted` accepts `linesAdded` and `linesRemoved` and writes them as `vinaya.step.lines_added` and `vinaya.step.lines_removed`; a step given neither writes neither. A run's recorder passes the counts the agent's own tool input gives, and the terminal line reads `Editing <file> +31 −9` or `Creating <file> +48`.
