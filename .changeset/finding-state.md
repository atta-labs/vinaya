---
'@attalabs/vinaya': patch
---

`vinaya findings` now shows whether each finding was judged real or noise, and its state: open, planned, merged and too early to tell, fixed, came back, quiet or dismissed. A finding is called fixed only when enough later work ran without showing it. `--json` also carries the linked tasks and the history.
