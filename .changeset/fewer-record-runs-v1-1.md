---
"@attalabs/test-selection": minor
---

A test whose record is outdated or incomplete, or whose last recording failed, is now also selected by what the record it has says it read, so a selection can hold more tests. `test-selection-record --merge` takes `--earlier <file>`: a test that could not be recorded keeps its entry from that record, marked `earlier`.
