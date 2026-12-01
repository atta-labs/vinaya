---
"@attalabs/vinaya": patch
---

Each vendor's dispatch login now lives in its adapter instead of the shared worker boundary module. The Codex adapter holds the staged Codex home, the login refresh and reuse, the authentication preflight and the access-token resolver, and exports the preflight and plugin install a dispatch uses as one Codex-only dependency object. Codex's documentation-gate hook plugin has its own Codex adapter module, and Claude's credential-store service name, configuration directory resolver and container-mode token login sit in the Claude adapter. Authentication behaves as before.
