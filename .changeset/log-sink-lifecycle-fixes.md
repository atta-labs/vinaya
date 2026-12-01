---
"@attalabs/vinaya": patch
---

A Log sink's background warmup no longer replaces the process's `console.warn`: its repository lookup stays quiet on its own, so a warning other code prints meanwhile is never swallowed. The run recorder registers its exit drain once, however often it is asked for. One exit drain flushes each registered writer once — drains running together share one pass, a record that lands after a pass began still gets a trailing pass, and a later drain flushes again. Live delivery to a Log server drains the very queue file the sink appended to, and `vinaya-log-send` hands the drain the queue it filled.
