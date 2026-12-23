---
"@attalabs/vinaya": minor
---

`vinaya findings` prints the findings observed in the repository's run summaries, each with its count, denominator, rate, the runs and tasks behind it, its cost and the threshold it was judged against, followed by a coverage report naming the sources read, a source that could not be read and the time range covered. It takes `--project`, `--process-version`, `--model`, `--host`, `--tranche`, `--since`, `--until` and `--json`, and never writes anything but the statistics layer's local summary store. The `findings` key of `vinaya.config.json` sets its thresholds (`minRuns`, `count`, `rounds`, `minutes`), each a positive number with a documented default.
