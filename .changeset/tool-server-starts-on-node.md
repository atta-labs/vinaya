---
"@attalabs/vinaya": patch
---

The task tool server no longer exits while it loads under Node: the Engine checkpoint saver it loads now opens its SQLite file with `node:sqlite`, which Node and Bun both ship, instead of the Bun-only `bun:sqlite`. Checkpoint files written before the change open and resume unchanged.
