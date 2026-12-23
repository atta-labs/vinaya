---
"@attalabs/process-vinaya": patch
---

The Engine no longer reaches into the original loop's entry points. `cancelPausedTask` is the one function that cancels a paused task, in place of `cancelDevReviewLoop`; `task_cancel` calls it, and its refusals start `task_cancel:` instead of naming the removed `--cancel` command. The operations a live Developer turn reads are the Engine's own set, `engineDeveloperOperations`, each the same function as before, and the forge gates' poll limits and the pull request body check come from the modules that define them.
