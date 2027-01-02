---
'@attalabs/vinaya': patch
---

`vinaya config set <name> <value>` and `vinaya config unset <name>` change a setting in `vinaya.config.json`, or with `--own` in your own file. Each shows the difference and asks before writing, needs `--yes` where there is no terminal, and commits nothing. Both are refused inside an agent's run.
