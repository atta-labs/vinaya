---
"@attalabs/vinaya": patch
---

A review-loop run's controller can now commit the output of a built-in deterministic generator as its own commit, for the exact paths the default branch's `generatedOutputs` configuration lists. The surface-scope check and the publication broker accept that commit's paths only after rerunning the generator over the commit's parent and finding the same paths and bytes; a forged trailer, a mixed commit, a hand edit or a later change to the output gets the ordinary judgment.
