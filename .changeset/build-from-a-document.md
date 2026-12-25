---
"@attalabs/vinaya": minor
---

`vinaya build <document> --agent <claude|codex>` has a Planner cut a document into a plan, checks it and has it reviewed against the document, then stops with a fingerprint; `vinaya build --approve <fingerprint>` publishes the plan and starts its batch in the background.
