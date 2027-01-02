---
'@attalabs/vinaya': patch
---

Checks, git hooks and audits now ask for each setting by name through one settings library, instead of reading `vinaya.config.json` in their own ways. Your settings file works as before. A `principals` list with an empty login in it is refused.
