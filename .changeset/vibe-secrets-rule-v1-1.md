---
'@attalabs/vinaya': patch
---

A vibe review is no longer refused for a passed secret scan while the pull request's other checks still run or have failed: the security reviewer gets one rule for its secrets line, taken from the scan's own result. A refusal for a missing clean claim now shows how the security summary opens and what the scan's result was.
