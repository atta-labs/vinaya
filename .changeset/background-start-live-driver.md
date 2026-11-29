---
"@attalabs/vinaya": patch
---

`vinaya task run --background` no longer takes ownership of a task whose driver is still running. A background start first asks the task's driver lock whether a live process holds it. When one does, the start takes no control-store epoch, fences no effect and launches nothing: it returns the newest recorded background run when that run's controller is still live, and otherwise refuses, naming the driver's pid and pointing at `vinaya task status`. Before this change a background start read only the run record at the task's current epoch, which a running driver's effect epochs never carry, so it took the next epoch while the driver was posting and the driver's write of a landed post was refused as stale. With no live driver, a background start reattaches, refuses, restarts or starts fresh exactly as before.
