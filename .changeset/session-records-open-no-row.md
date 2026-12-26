---
"@attalabs/vinaya": patch
---

Mission Control no longer shows a row for a task it knows only from a Claude Code or Codex session's own records. A session keeps its task's mark after the task is merged, so such a row had no title and no pull request, and read as presumed dead. The task appears, with the session's lines, once a review run, a loop run or its pull request is recorded.
