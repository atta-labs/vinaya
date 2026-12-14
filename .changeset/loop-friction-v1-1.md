---
"@attalabs/vinaya": patch
---

The Engine's clean-checkout read of its own source checkout now honours the checkout's own exclude list (`.git/info/exclude`), so a file listed only there no longer makes the checkout read as dirty; no other repository or global Git config is read.
