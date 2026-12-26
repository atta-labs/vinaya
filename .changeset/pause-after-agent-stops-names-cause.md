---
'@attalabs/vinaya': patch
---

A run that pauses after an error or a stopped agent now records the cause of the pause in place of `unknown`: the cause the error's type stands for, a crashed agent step, a Developer that stopped changing the code, or a merge conflict left unresolved.
