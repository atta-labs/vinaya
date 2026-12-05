---
"@attalabs/vinaya-log-sdk": minor
---

Add `vinaya-log install claude-code` and `vinaya-log install codex`. The first merges the hook command into the project's Claude Code settings; the second writes a local Codex plugin and registers it with Codex's plugin commands, or prints them when `codex` is not on the path. Both keep what is already there and change nothing when run again.
