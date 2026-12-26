---
'@attalabs/vinaya': minor
---

A repository can set `agentLocalPorts` to `true` in `vinaya.config.json`, so that an agent with a shell of its own can listen on this machine's ports and connect to them. On macOS this opens every port of the machine, and on Codex it also lets the agent connect to port 53 of any host, past the role's list of hosts. It is off unless the default branch's configuration turns it on.
