---
"@attalabs/vinaya": patch
---

Make a batch merge or continue a task whose run ended with its pull request open: a pull request that meets every merge condition is merged, or reads ready to merge with factory mode off, and a run with work left on it (a review not finished, a send-back with no answer, a conflict or red checks) reads stopped and is started again after ten minutes of the batch's own waiting, within the same limit of three starts.
