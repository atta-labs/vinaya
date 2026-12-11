---
"@attalabs/vinaya": patch
---

A plan review round started from an installed package now reads the Plan reviewer's doctrine and grants from the process folder the package ships. The seat folder was computed from the launcher's own directory, which in a built install names a folder the package does not carry, so every plan review round failed there. It is now named by the same rule the other roles use, and a source checkout still reads its own process folder.
