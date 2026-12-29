---
'@attalabs/vinaya-log-sdk': minor
---

Log readers can report whether they still hold records behind a missing writer sequence. Mission Control uses that signal to save complete pictures even when the reader discards duplicate events.
