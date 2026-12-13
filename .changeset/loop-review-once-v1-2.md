---
"@attalabs/vinaya": patch
---

A held Engine pause now carries the Developer's accepted `needs_ruling` result, bound to its task, round, head, run generation and escalation, so the escalation packet and `vinaya task run --widen-surface` read one record and name one command on the Engine runner for both Claude Code and Codex. The widening refuses, before it supersedes anything, a missing or stale record, a replayed resolution, a pull request that already exists and a runner other than the pause's own.
