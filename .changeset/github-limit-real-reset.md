---
'@attalabs/vinaya': patch
'@attalabs/vinaya-log-sdk': patch
---

A run refused for GitHub's hourly GraphQL limit now takes the reset time from the headers of a GraphQL answer that has no request left, and its pause line says that GitHub's request limit is used up and that the run goes on by itself. Mission Control shows such a task as running.
