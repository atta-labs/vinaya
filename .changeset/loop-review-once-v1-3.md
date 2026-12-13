---
"@attalabs/vinaya": patch
---

Principal rulings now carry one kind from a closed list, written into the marker by `vinaya pr rule <pr> --kind <kind> --file <ruling.md>` and its task Issue counterpart `vinaya task rule <issue> --kind <kind> --file <ruling.md>`, which refuse a missing, repeated or unknown kind and a file that brings its own marker before anything is posted. A review's approval now binds to the newest ruling that moves scope (`widen-surface`, `change-objectives`, `waive`, or a historical ruling with no kind) rather than to the newest ruling of any kind, so a `continue` or `answer` ruling resumes the run without voiding an approval, while the consumed ruling and its digest stay recorded for audit. After a non-scope ruling continued a run, the Engine stops, for Claude Code and Codex alike, before any commit or push whose next change reaches outside the task's Surface, naming the path and the ruling.
