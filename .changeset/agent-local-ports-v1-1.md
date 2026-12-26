---
'@attalabs/vinaya': minor
---

A repository can set `agentLocalPorts` to `true` in `vinaya.config.json`, so that an agent with a shell of its own can listen on this machine's ports and connect to them. On macOS this opens every port of the machine. It is off unless the default branch's configuration turns it on.
