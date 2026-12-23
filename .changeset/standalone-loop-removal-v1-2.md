---
"@attalabs/vinaya": minor
---

Remove the standalone runner and `vinaya task run --rollback`. Every task now runs on the Engine: `"runner": "standalone"` in `vinaya.config.json` and `vinaya task run --runner standalone` are refused with a message saying the runner was removed — delete the setting or the flag and the task runs on the Engine (`vinaya-engine`, or its earlier name `atta-engine`, is still accepted). `--rollback` is refused as an unknown flag; to start a task again on a different agent use `vinaya task switch`. A task with no recorded runner is an Engine task; a task whose record names the removed runner is refused by start, resume and switch, and `vinaya task status` says its run cannot be continued. Every printed continue command now names `vinaya task run`, never `vinaya-dev-review-loop`. When the Engine cannot start, the refusal names the missing Bun or Engine program and what to install.
