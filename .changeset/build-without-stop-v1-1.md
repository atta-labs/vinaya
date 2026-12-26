---
'@attalabs/vinaya': minor
---

New configuration key `planning.autoApprove`, off by default and read from the default branch's configuration only. With it on, one run of `vinaya build <document>` goes on after an approving plan review: it records the configuration's approval, publishes the Issues and starts the batch. The approval is stored and posted as the configuration's, never as the Principal's.
