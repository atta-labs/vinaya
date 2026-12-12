---
"@attalabs/vinaya-log-sdk": minor
---

A Claude agent's input tokens now count every input token, as OpenTelemetry defines `gen_ai.usage.input_tokens`: the uncached input, the cache read and the cache creation added together, with the cache read still recorded alone beside it. Before, the Claude Code hook left the cached input out, so a Claude session's input read far smaller than a Codex session's for the same work. Codex's figures are unchanged: its input already counted its cached input. Every run a Claude Code or Codex hook writes now carries the folder its session ran in, relative to the repository root (`.` at the root), as `vinaya.work.folder`, and a run start can name the projects its task names, carried on every record as `vinaya.work.projects`.
