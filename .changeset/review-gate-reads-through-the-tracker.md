---
'@attalabs/vinaya': patch
---

The review gate, review posting and the changed-path check now read a task through the tracker contract, not by asking GitHub about an Issue directly. The same pull requests pass and are refused, with the same messages, and what the run's saved copy holds is still answered with no request.
