---
"@attalabs/vinaya": patch
---

On the Engine, a run paused for an agent's usage limit waits out a recorded reset and resumes by itself on every repeat, however far away the reset is, with no count of automatic resumes, on Claude Code and Codex. The wait is slept in slices of at most 30 seconds, so a cancel ends it within one slice, and a merged or closed pull request ends it with no resume claimed. The resume is claimed once, as `driver-self`, only after the pull request is read as open and the pause's resolution is read as absent; a read that fails never lets the claim through, and a claim that failed after recording its resolution is read back rather than made again. A pause that records no valid reset stays until a ruling or a cancel. The claim advances no ruling ordinal. The standalone loop keeps its two-resume count and six-hour bound.
