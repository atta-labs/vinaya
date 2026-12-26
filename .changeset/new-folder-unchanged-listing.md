---
'@attalabs/test-selection': patch
---

A path added or deleted inside a new folder no longer selects every test that listed a folder far above it: it reaches a test through that listing only when the name directly below the listed folder appears or goes, or when the test listed it recursively. It still reaches every test whose recorded run read the new folder or anything beneath it.
