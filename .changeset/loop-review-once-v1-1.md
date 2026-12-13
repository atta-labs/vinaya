---
"@attalabs/vinaya": patch
---

The Engine keeps a just-expired Codex usage-limit reset on the same day. A refusal that names an undated clock time at most sixty seconds before the receipt, including one just after midnight, uses that instant, so the watch waits only the reset slack and resumes instead of arming a wait for the next day. A clock time further past is still the next occurrence, an explicit date is read as written, and Claude Code's reset epoch is unchanged.
