---
"@attalabs/vinaya": patch
"@attalabs/vinaya-log-sdk": patch
---

Following a run while it is being written no longer reports a record as lost when the record was saved in a file the read had already passed or had not listed. Each read of the local copy takes a second look for the lower-numbered records its first pass missed and hands them in the same read. A record that is in no file is still reported as a gap.
