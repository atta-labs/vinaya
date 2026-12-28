---
"@attalabs/vinaya": patch
---

`vinaya stats` counts every model a seat ran on. A turn that reported no model now counts under the model it was asked to run, even when the seat's other turns reported one, and a turn that reported two models counts under both. Stored summaries are read again from the Log server once.

Tokens are no longer counted twice where a run's input already held its cache reads. In the Brain's Statistics, only a check that judged the change counts as a failure: one that was cancelled, timed out or gave no answer is named apart. Runs that a test file started are left out.

An approved task that goes back to its developer, as when a required check fails, shows as running and no longer as ready to merge.

Mission Control's Now line names the checks while they run, and says when the reviewers have finished and the round is still open.

A reviewer whose verdict is not recorded shows as finished and no longer as done. A review that ended without both approvals, or stopped early, says so in plain words.
