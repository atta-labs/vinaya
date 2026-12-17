---
"@attalabs/vinaya": patch
---

The ruling watch no longer stalls silently: every `gh` read ends within a time bound, and the watch writes a still-watching line at least every ten minutes while it waits for a ruling.
