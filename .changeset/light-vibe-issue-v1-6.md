---
"@attalabs/vinaya": patch
---

`vinaya vibe review` now judges only what is new after an approval: when both newest verdicts approve an earlier commit, both reviewers get the change between the pull request's own patch at that commit and at the head, with the two approvals, and can still read every file of the head. It does so only when the approvals are clean under today's policy, name one commit the head descends from, no newer scope ruling exists, they name a brief a configured Principal froze for the Issue, and every outcome they judged is still there word for word and in order; an outcome added since is judged in full. Otherwise, and with the new `--full` flag, it judges the whole pull request. The command prints which kind of review ran and why, and a review of the change leaves one comment naming the commit it started from. The merge gate is unchanged.
