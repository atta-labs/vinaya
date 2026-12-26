---
'@attalabs/vinaya': patch
---

Plan review now stops after rounds without progress, no longer after a fixed number of rounds. A round makes progress when it leaves fewer blocking findings open than every round since the last approval, and an approval starts the count again. A repository that set `planning.reviewRoundLimit` needs no edit: the key stays valid, but its number now means rounds in a row without progress, so a plan may get more rounds than before. A repository that raised it only to get more rounds should take it out again.
