---
'@attalabs/vinaya': patch
---

The Engine's own git commands no longer start a program named in `core.fsmonitor`, and no hook of a task's worktree runs while the Engine merges or rebases onto the default branch, undoes either, or creates, resets or catches up the worktree. The hooks of its commit and publication push run as before.
