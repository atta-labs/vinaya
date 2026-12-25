---
'@attalabs/vinaya': patch
---

A call that a tool server answers in a fresh process may run for 30 minutes instead of 5. A call out of time now says so, and the programs it started end with it, also when the server is ended by SIGTERM, SIGINT or SIGHUP.
