---
'@attalabs/vinaya': patch
---

A settings file that is not valid now stops every command, git hook and check with one line naming the file, the setting and the reason, instead of running on built-in defaults. This covers `vinaya.config.json`, `~/.vinaya/config.json` and `vinaya.config.local.json`. `vinaya doctor`, `vinaya upgrade`, `vinaya init`, help and `vinaya version` still run. Repair the file to continue.
