---
"@attalabs/vinaya": patch
---

Every continue command that task_resume, task_status and a pause comment print now names the runner the task runs on: a task run by the Engine gets the `vinaya task run … --runner vinaya-engine` command instead of `--runner standalone` or `vinaya-dev-review-loop --resume`, and a task whose runner cannot be read gets the Engine command.
