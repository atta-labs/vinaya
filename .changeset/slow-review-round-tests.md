---
'@attalabs/vinaya': patch
---

In a local review round, an unchanged slow test file no longer sends the work back if it passed at least three isolated attempts before time ran out, failed none of them, and passed at the base commit.
