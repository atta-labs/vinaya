---
"@attalabs/vinaya": patch
---

A command run through the gates' guard that is ended by a signal returns 128 plus that signal's own number: 129 for SIGHUP, 130 for SIGINT, 134 for SIGABRT, 143 for SIGTERM and 137 for SIGKILL. A signal whose number cannot be found returns 143.
