---
"@attalabs/vinaya": minor
---

`vinaya studio --serve --host-name <name>` starts Studio's server in team mode, meant to sit behind the team's own proxy: on the loopback address, answering only the named host names, on port 3008 or exactly `--port`, refused rather than moved when that port is taken. It makes no one-time link, opens no browser, and prints one line naming its address and host names. It runs only from an installed package; from a checkout it exits 2.
