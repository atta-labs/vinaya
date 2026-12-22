---
'@attalabs/vinaya': minor
---

Behaviour change: a `checks` entry whose key is a core check id replaces that check only when it carries a written `reason`. Without one (or with a blank one) `vinaya-check` refuses the whole run before any check starts, at commit, at push and in CI, naming the replaced check and the missing field; `vinaya doctor` reports an error and `vinaya-check --plan` lists it and exits non-zero. With a reason, every run names the replaced check and prints the reason on one line. `vinaya new noop-check` now prints the entry with an empty `reason` to fill. A namespaced check that replaces nothing needs none. An adopter who already replaced a check adds one line to that entry in `vinaya.config.json`:

```json
"reason": "why this core check is replaced"
```
