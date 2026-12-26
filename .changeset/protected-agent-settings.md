---
'@attalabs/vinaya': patch
---

A task now changes an agent's settings only when its Surface names them. `.claude/settings.json`, everything under `.claude/hooks/` and `.codex/`, and `.mcp.json` are protected administrative paths: a push or the `surface-scope` check refuses a change to one that the task's Surface does not name. A refused push lists the files and says what to do next. A change under `.codex/` now starts the agent-configuration security scan.
