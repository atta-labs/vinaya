---
"@attalabs/vinaya": patch
---

A batch hands over to new loop source even when its own checkout moved: it compares the default branch's tip with the revision it loaded, not the one its checkout holds now.
