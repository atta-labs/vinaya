---
"@attalabs/vinaya-log-sdk": minor
"@attalabs/vinaya": patch
---

A failed step records its exit code when the agent reports one. `log.agent.stepEnded` accepts `exitCode` and writes it as `vinaya.step.exit_code`; a step given none writes none. A run's recorder passes the exit code a Codex command reports (Claude Code's stream reports none, so its steps record none), and the terminal line's detail reads `exit 1 · <error line>`, or `exit 1` alone.
