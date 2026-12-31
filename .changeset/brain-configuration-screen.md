---
'@attalabs/vinaya': minor
---

`vinaya brain` has a new screen, Configuration. It shows every setting of the Harness, the Log and the Brain in plain words, with the value you use now. The values come from `vinaya.config.json` on the main branch on GitHub; when that cannot be read, from the project folder. On your own computer it also shows the limits you changed only there. The screen only reads: you still change a setting in the file.

The bar of `vinaya brain` shows three small moving hexagons while it catches up with the Log. On a wide screen it shows a calm heartbeat line while no task runs.

The top bar of `vinaya brain` goes away as you scroll down and comes back as soon as you scroll up, on every screen.

The Findings list of `vinaya brain` is short again: under each finding it shows one sentence of the cause, and the opened finding shows the whole text. Proposals is one list like Findings, with the same statuses and filter, in place of three columns.
