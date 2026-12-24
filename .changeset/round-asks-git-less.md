---
"@attalabs/vinaya": patch
---

A review round starts fewer git processes. Deciding whether the approvals still cover a repaired head reads each commit's own patch once instead of up to four times, and a Log line that names the head no longer computes a diff it does not use.
