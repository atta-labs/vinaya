---
'@attalabs/vinaya': patch
---

`vinaya config list` shows every setting by group with its value and source, or with `--changed` only those that differ from the default. `vinaya config get <name>` explains one: value, source, default, lock and any own value not used. Both give JSON with `--json`, and neither prints a secret header value.
