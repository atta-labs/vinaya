---
"@attalabs/vinaya": minor
---

`vinaya studio service install --host-name <name>` keeps team-mode Studio running across reboots on a Linux or macOS server: a systemd user unit or a launchd agent runs the same `studio --serve` command, pinned to the exact version that installed it, and reads its environment from a file under the user's config folder that the command creates empty and never writes a value into. `vinaya studio service remove` removes it and keeps that file.
