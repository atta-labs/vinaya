---
"@attalabs/vinaya": patch
---

Cancelling a paused task now still works while one GitHub budget is spent: the pull request body and the rulings are read through the REST or GraphQL budget that still has calls left, and when both are spent the cancel refuses naming each reset and writes nothing. The cancel also binds a pause only to an open pull request from this repository whose base is the default branch, and a failed lookup of that pull request refuses the cancel instead of reading as none open.
