---
'@attalabs/vinaya': patch
---

A test file that fails in a hook, which Bun reports with no test name, now has the error Bun printed in its progress line and in a red CI job's line, in place of `(unnamed)`.
