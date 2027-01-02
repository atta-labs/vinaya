---
'@attalabs/vinaya': patch
---

Checks, git hooks and audits now ask for each setting by name through one settings library, instead of reading `vinaya.config.json` in their own ways. Your settings file works as before. A value a setting cannot take, such as `reviewPolicy.maxRounds: 0`, now stops these programs with the same one-line message a broken file gets.
