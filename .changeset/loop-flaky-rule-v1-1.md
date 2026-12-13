---
"@attalabs/vinaya": patch
---

On the Engine (flow v2), a child that crashes while the task holds a Principal pause is replaced by one that returns to that same pause, with its escalation identity and checkpoint intact, before any Developer or Reviewer turn; a valid ruling then claims the durable resolution once. A SIGTERM that stops a child holding a pause ends the child and its supervisor with no new launch, restart charge or resolution claim, and leaves the pause available to continue. An active child crash still spends one retry of the durable budget, and a held pause record that is unreadable or names another task or agent is refused with a driver-log line, on Claude Code and Codex alike.
