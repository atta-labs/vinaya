---
"@attalabs/vinaya": patch
---

`vinaya vibe check` lists every fast failure of a branch in one run: Biome over the changed files, the registered checks and the affected type check, each run to its end in a throwaway worktree of a private commit that includes the uncommitted files, with each step's time and no tests. `vinaya vibe ship --agent` runs the same steps on the commit to ship and stops with every finding before any Planner starts.
