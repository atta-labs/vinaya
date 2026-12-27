---
'@attalabs/vinaya': minor
---

New command `vinaya pause`, with an optional `--reason`, pauses this computer until `vinaya pause --lift`. While it is paused no task run starts, by any way, and Vinaya merges no pull request from it; a batch waits and goes on by itself after the lift. A run already going goes on. Only a configured Principal can lift the pause, and neither pausing nor lifting works inside an agent session Vinaya started.
