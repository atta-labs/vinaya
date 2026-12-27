---
"@attalabs/vinaya": patch
"@attalabs/vinaya-log-sdk": patch
---

A coding session that shipped a vibe Issue is no longer recorded as working on it after the Issue's pull request is merged or closed. The Log sync, which a marked session now also starts from its tool calls at most once in five minutes, takes the mark off when it sees the pull request ended, wherever it was merged. Later records of the session carry no work reference until it ships another Issue.
