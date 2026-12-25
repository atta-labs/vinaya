---
'@attalabs/vinaya': patch
---

The agent-config security scan now says when it failed: a scanner that exits with an error and prints nothing on its standard output is a failed scan, not a report. A long report keeps its beginning and its end, and the security reviewer is told to raise from it only what the pull request adds or makes worse.

The directory to scan is added as the last argument of `securityScan.command`. A scanner that takes the folder as an option needs that option last in the configured command, for example `["npx", "--yes", "ecc-agentshield@1.6.0", "scan", "--path"]`.
