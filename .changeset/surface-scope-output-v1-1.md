---
"@attalabs/vinaya": patch
---

A passing check's own warnings are shown as warnings instead of turning its pass into an error: the surface-scope check reports each refused generated commit, and a default-branch verifier that cannot be loaded, as warning findings. When a check's standard error holds output that is not a check finding, the error now quotes the first such line instead of printing a bare status.
