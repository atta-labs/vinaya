---
"@attalabs/vinaya": minor
---

`vinaya vibe ship --agent` asks the Planner only for a title, a few lines on what changed and why, and one to three outcome sentences, on Claude Code and Codex alike. The command composes the rest of the light vibe Issue from the branch diff: the Project line from the changed paths' registered projects, the Surface from their directories, the pinned files from the changed files, the `vinaya/vibe` label and the draft's head. It stores and checks that draft through the Planner tool server. A branch whose stored draft already records a published Issue is refused before the Planner starts, naming that Issue, so no later `--approve` publishes a second one.
