---
"@attalabs/vinaya": patch
---

`vinaya task status --follow` prints the driver log's backlog and fresh lines without waiting for the look through the local Log folder for the task's runs. The view waits for that look for at most half a second before the backlog and on each poll; a look still running then goes on beside the view, and the view switches to the task's records on the first poll after it ends, printing no line twice and dropping none. A run already known to be the task's is read by each poll alone, without reading any other run.
