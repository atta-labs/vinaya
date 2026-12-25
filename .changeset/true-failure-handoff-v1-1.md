---
'@attalabs/vinaya': patch
---

A Developer sent back by a failed round of tests is told the failing test case and its own error. The recorded result of a refused test run now names, for each failing file, its failing cases and each case's error, read from the report the file's runner wrote, and the round's finding, its log line and the Developer's prompt are built from that record. An error line a passing test printed is no longer quoted, and when no failure can be found the Developer is told so, with the path of the run's log.
