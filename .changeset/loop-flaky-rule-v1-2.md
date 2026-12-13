---
"@attalabs/vinaya": patch
---

A failing round test is reclassified from reruns before the Developer is sent back. Each unchanged failing test file runs up to five isolated attempts at the exact head, stopping at the first failure or when its 120-second budget or the round's deadline ends, and then once at the base commit. A file that passes all five head attempts and the base run is logged as flaky and spends no Developer turn. A file that fails at the base commit on the same test cases is pre-existing; a renamed case, a base run that names no failing case, a changed or added test file, an unknown result and incomplete evidence all stay blocking. Claude Code and Codex are told what each rerun observed, test case by test case, and are no longer asked to repeat the file twenty times.
