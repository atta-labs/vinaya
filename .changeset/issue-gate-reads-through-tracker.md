---
'@attalabs/vinaya': patch
---

The Issue write gate and the brief renderer now read and write tasks through the tracker: labels, title, body, milestone, comments, the open tasks, the signed-in person, the label of a new tranche and the Issue that tracks deferred findings. The open pull requests are still read from the code host. The unused second path for editing an Issue is removed. No command answers differently.
