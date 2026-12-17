---
"@attalabs/vinaya": patch
---

A push the pre-push hook refused now returns each failing check's findings to the Developer: the indented finding lines the hook printed under the check's line are kept beside it, whatever their words, within the line bound and the per-line redaction, and the refusal's own message names the first failing check and its first finding.
