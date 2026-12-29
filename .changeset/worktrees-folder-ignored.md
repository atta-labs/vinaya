---
'@attalabs/vinaya': patch
---

`git add -A` no longer picks up the worktree of a running task: when the loop makes or reuses one, it adds `/.worktrees/` to the repository's own `info/exclude` file, on this computer only.
