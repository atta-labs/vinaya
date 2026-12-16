---
"@attalabs/vinaya": patch
---

Make a restarted `vinaya batch run` reconcile every task from the code host and this host's run records before it dispatches or merges, and never start a task again while its launched process is alive, its Engine run is in flight or its pull request is open. A batch record that cannot be read refuses the restart with its path.
