---
'@attalabs/vinaya': patch
---

A registered check can tell that it judges a vibe ship: `vinaya vibe check --committed`, which every `vinaya vibe ship` runs, now sets `VINAYA_VIBE_SHIP=1` for the checks. A commit, a push, CI and a plain `vinaya vibe check` do not set it.
