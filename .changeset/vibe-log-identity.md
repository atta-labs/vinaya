---
"@attalabs/vinaya": patch
"@attalabs/vinaya-log-sdk": patch
---

A vibe task's review run and its forge change records now carry the same qualified Issue reference (`owner/repo#N`) while the pull request stays the change, so Mission Control shows one task. The review records its title, reviewer models, start, end and exit, including a refused or failed review. Mission Control reads a qualified Issue reference for the repository stamped on the record, keeps reading bare numbers, and keeps a merged or closed task for one hour. The lockfile resolves the CLI's Log SDK dependency at the version its manifest names.
