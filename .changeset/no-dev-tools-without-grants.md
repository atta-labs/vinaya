---
"@attalabs/vinaya": patch
---

Fix(harness): A role granted no driver-run tools launches with no `vinaya_dev_tools` server. The Codex and Claude Code launch configs register the driver-run tool server only for a role granted at least one of its tools, so a Codex Plan review round no longer fails on a required server it cannot connect to. Roles with grants keep their registration unchanged.
