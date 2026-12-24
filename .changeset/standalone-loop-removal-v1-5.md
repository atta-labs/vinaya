---
"@attalabs/vinaya": minor
---

Remove the `vinaya-dev-review-loop` command. The package no longer builds, publishes or lists it. Each of its uses has a replacement on the Engine: `vinaya task run <tranche> <n>` (or `vinaya task run --issue <n>` for a backlog Issue) starts a task and continues it after a crash. A paused task continues through the Operator's `task_resume`, or by running `vinaya task run` again. It stops through `task_cancel`, and `vinaya task status` reads where it stands. `vinaya task switch` moves a task to another agent or model.
