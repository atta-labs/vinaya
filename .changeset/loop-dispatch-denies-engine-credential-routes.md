---
"@attalabs/vinaya": patch
---

A confined Claude loop dispatch now denies the same credential locations as an Engine role. Its `sandbox.credentials.files` entries are built from `CREDENTIAL_HOME_ROUTES`, each resolved under the real home directory, in place of a separate hand-written list of five. That adds GnuPG, a netrc file, the files a git `store` credential helper reads, and the system credential stores' files, and widens the `gh` token file to the whole `~/.config/gh` directory. None of these routes covers the scratch directory where the agent's own login is staged.
