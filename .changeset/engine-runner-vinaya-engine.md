---
"@attalabs/vinaya": patch
---

The Engine runner is now named `vinaya-engine` (`"runner": "vinaya-engine"`, `--runner vinaya-engine`) and runs on an engine package held in this repository. `atta-engine` is still accepted in configuration, on the flag and in recorded runs, and means the same runner; checkpoints written before the change still resume.
