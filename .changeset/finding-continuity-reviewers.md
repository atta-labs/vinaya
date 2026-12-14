---
"@attalabs/vinaya": patch
---

Both Engine reviewer seats, on Claude Code and on Codex, can now say which open finding a new finding continues. Each finding in the structured review result carries a `continues` field, null when it continues nothing and read as null when an older result omits it. The Engine honours the claim only for an open identity in the same file, once per round, and treats an absent, unknown, closed or wrong-file value as no claim without rejecting the review. On an Engine flow v2 run the reappearance stop is now decided from the finding ledger: an identity that was closed and blocks again pauses the run under its recorded identity, and an identity that stayed open from the previous reviewed round never counts as reappeared, however it is worded.
