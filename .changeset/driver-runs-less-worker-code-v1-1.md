---
'@attalabs/vinaya': patch
---

Nothing of a task's branch runs before its protected changes are judged, and its commit hooks get no credentials.

- The controller's commit in a task's worktree, and the build of a missing command line before it, run with a short named environment and with `core.fsmonitor` off.
- The tracked git hook folder `.vinaya/hooks/` is a protected administrative path: a task publishes a change to it only when its Surface names that folder.
- A protected change the Surface does not name is refused when the Developer asks to publish or to run the checks, before anything is built, committed or run.
