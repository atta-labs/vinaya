---
'@attalabs/vinaya': patch
---

`vinaya build` now waits for an agent's usage limit to reset and goes on by itself, when the reset time is known. With no known reset it stops and names the command that continues it.
