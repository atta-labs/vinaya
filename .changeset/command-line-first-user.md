---
"@attalabs/vinaya": patch
"@attalabs/vinaya-log-sdk": patch
---

Command-line fixes for a first install: `--help` works on every command and `--version` and `-v` print the version; an unknown option is refused instead of ignored; `vinaya studio` points at `vinaya brain`. The `new` scaffolds refuse to write outside a repository. `quickstart` stops on the default branch and its refusal proof now fails a real commit. A batch that cannot start because `gh` is signed out says so instead of retrying forever. Refusals about the Principal list name the sign-in when GitHub cannot be read. Running from the home folder no longer reports a recorder failure, Node 22 no longer prints a SQLite warning, `eject` removes the folders it empties, and the published package no longer contains the build computer's folder path.
