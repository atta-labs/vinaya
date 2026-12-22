---
'@attalabs/vinaya': patch
---

A hook step that cannot run now stops the commit, the commit message or the push and ends its output with one line naming the hook, the step and what to do next. The self-hosted pre-push hook no longer reads a changed-files or test-selection program that crashed, or a change git could not be read for, as nothing changed.
