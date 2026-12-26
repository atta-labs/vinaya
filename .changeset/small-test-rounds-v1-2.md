---
'@attalabs/vinaya': minor
---

The merge step now waits for the required check the configuration names (`prePush.requiredCi` or `prePush.readyTests`) to succeed on the published head, even when the code host does not require it. The closing lines of `vinaya vibe ship` count that check too.
