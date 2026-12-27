---
'@attalabs/vinaya': patch
---

The required check can run beside the reviews on a draft pull request: in the order that runs the small tests first, the driver opens the task's pull request as a draft when the reviewers start, sends a failure to the Developer together with their findings, and marks the draft ready only after both approvals.
