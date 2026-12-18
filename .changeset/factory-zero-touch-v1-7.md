---
"@attalabs/vinaya": patch
---

A run paused on red CI that a ruling of kind `rerun` continues now asks the code host once to rerun the failed jobs of the paused head's required check, then reads that head's CI again and continues, waits or pauses from that read. A ruling of any other kind asks for no rerun, a replayed or resumed run never asks twice for one ruling, and a request the code host refuses is named in the driver log while the pause stays.
