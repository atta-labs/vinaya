---
"@attalabs/vinaya": patch
---

An Engine review-loop finding that names no open finding it continues is now continued by position: it takes the nearest open blocking finding in its file within 19 lines (inclusive), the earliest-raised one on a tie, whichever reviewer seat raised either, and each open finding is continued once per round. A valid explicit claim is applied first and reserves its finding. A finding outside the window, in another file or with no usable line starts a budget of its own unless a valid claim continues it, so a reworded finding that moves a few lines no longer restarts its fix budget and a distant one is never merged into it. A finding that is worded exactly like an open one no longer continues it on that wording alone.
