---
"@attalabs/vinaya": patch
---

A review-loop run's controller now refreshes the repository-owned files a branch can leave stale before the first review: the installer-owned files and managed blocks (through the new `vinaya upgrade --regenerate-managed <scratch folder>` controller mode, which runs no host, forge or credential operation and writes only the closed paths the default branch lists), the process version a governed edit needs above the merged default branch's, and the package-compatibility snapshot, which runs only when a published package's exports, declarations or shipped files can have changed. Each identity is verified by rerun like the loop baseline, and the controller records each run's trigger, elapsed time and output digest. The role skill paths the generated-artifact registry maps and the doctrine-file adapter's role expectations now follow the installer's own role discovery.
