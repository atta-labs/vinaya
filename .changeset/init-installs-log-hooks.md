---
"@attalabs/vinaya": minor
"@attalabs/vinaya-log-sdk": minor
---

`vinaya init` registers the Vinaya Log hooks for Claude Code in `.claude/settings.json` and for Codex in `.codex/hooks.json`, merged beside every setting and hook already there, pinned to the Log SDK version this release depends on. `vinaya upgrade` replaces an earlier version's Log hook instead of adding a second, `vinaya doctor` warns about a missing or different Log hook by file and event, and `vinaya eject` leaves the hooks and names the files. An existing `.claude/settings.json` now gets the transcript `Stop` hook merged in rather than being left without it. The Log SDK exports the merge it uses (`mergeCommandHooks`), its read-only check (`inspectCommandHook`) and `logHookHost`, and `vinaya-log install` now replaces an earlier version of its own hook.
