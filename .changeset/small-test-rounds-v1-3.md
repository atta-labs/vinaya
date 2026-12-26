---
'@attalabs/vinaya': patch
---

When the default branch sets `prePush.roundTests` to `change`, a review round's test run uses the repository's smaller plan. It names to that plan the test files of the brief's Test Plan and, after a red required check, the files that check reported as failed. The result says how many test files ran, how many were left out, and that the required check runs every test. Without the setting a round runs the whole selection.
