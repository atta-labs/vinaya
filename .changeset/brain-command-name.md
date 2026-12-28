---
"@attalabs/vinaya": minor
---

The app is called Vinaya Brain everywhere, and its command is now `vinaya brain`. `vinaya studio` is gone, with no alias. On a server, `vinaya brain install` and `vinaya brain remove` replace `vinaya studio service`: `install` first stops and deletes a service installed under the old name and renames its environment file, so no credential is typed again. Running `install` again now restarts a running service, so it moves to that version. `vinaya brain --help` prints the usage and starts nothing.
