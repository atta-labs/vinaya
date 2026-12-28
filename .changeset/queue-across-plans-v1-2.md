---
"@attalabs/vinaya": minor
---

`bun apps/cli/src/index.ts batch run --all --agent <claude|codex>` works through the open tasks of every published plan, and `bun apps/cli/src/index.ts batch status --all` shows them. The batch starts only when a person runs it. It merges only the tasks it started itself, and only with `factoryMode` on. A task marked `vinaya/blocked` is left alone.
