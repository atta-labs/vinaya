---
"@attalabs/vinaya": patch
---

Each vendor's standalone sandbox now lives in its adapter instead of the shared worker boundary module. The Claude adapter holds the sandbox settings builder, the confinement resolver and the sandbox probe reader; the Codex adapter holds the sandbox configuration builder, the confinement resolver and its probe reader. The probe switch and the per-agent configuration paths sit in the cross-vendor agents layer, and the worker boundary module holds only the after-turn check. An architecture test refuses any other source file under the kernel's isolation folder that imports a vendor adapter, and the isolation specification states what a third vendor adds. Generated sandbox settings and configuration are unchanged.
