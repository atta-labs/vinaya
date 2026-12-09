---
"@attalabs/vinaya-log-sdk": minor
"@attalabs/vinaya": patch
---

Runs no longer stay open after their process stops. A halted run whose pull request is merged ends `ready`, closed ends `stopped`, and the runner reads the pull request again before sending a red or conflicting one back to the Developer. A run's end closes the pause and round it left open, a later process that carries a run on ends the pause it moved on from, and a ready end is written only by the publication. Superpowers task runs and GSD phase runs record `superpowers` and `gsd` as their process. The new `swept` handle function closes a run no runner ended from its records, marked as the sweep's with its rule; `vinaya stats --sweep [--dry-run]` and the Engine runner's task start use it to close runs whose pull request merged or closed, that a later run of the same task replaced, whose Issue closed, or that exited and stayed quiet seven days. Statistics measures a run carried over several processes over the whole run and shows which runs the sweep ended. `latestOpenStart` is exported. A span and its started event now carry one start time, so a round already ended is never read as open and ended a second time.
