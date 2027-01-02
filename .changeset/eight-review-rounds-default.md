---
'@attalabs/vinaya': patch
---

With no `reviewPolicy.maxRounds` in the team's configuration, every review loop now allows eight rounds. Before, only the version-2 Engine flow did; the version-1 flow, the standalone loop and `review status` stopped after three. A limit you set is honoured as before.
