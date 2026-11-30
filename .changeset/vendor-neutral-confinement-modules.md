---
"@attalabs/vinaya": patch
---

Move the vendor-neutral confinement inputs and the sandbox probe runner out of the worker boundary module into their own isolation modules, and the git directory resolvers into the git connector. One Linux sandbox tool check now takes the tool list it checks. The generated sandbox settings, configuration, environment and probe arguments are unchanged and are pinned by a host-independent test.
