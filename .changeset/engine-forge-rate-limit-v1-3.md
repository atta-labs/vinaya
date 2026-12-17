---
"@attalabs/vinaya": patch
---

When a GitHub rate limit stops an Engine child during startup, the supervisor waits for the reset and relaunches the same continuation without spending an infrastructure retry.
