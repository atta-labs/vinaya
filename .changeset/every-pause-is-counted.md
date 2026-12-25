---
'@attalabs/vinaya': patch
'@attalabs/vinaya-log-sdk': patch
---

Every pause and every ruling of a run is counted. Each pause of a round now has its own id, so a second one keeps its own start, end and ruling. Runs already recorded count each pause start, with a lost end read as not recorded. A pause the run raised again is counted once in the findings, and a missing pause cause reads `unrecorded`, apart from `unknown`. Stored summaries are read again.
