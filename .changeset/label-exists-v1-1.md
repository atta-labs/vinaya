---
'@attalabs/vinaya': patch
---

A label is found however many labels the repository has. Each place that asks whether one label exists now reads it by its name instead of searching the first page of the label list, so publishing a second task of a tranche no longer tries to create a label that exists, and adopting a tranche finds a label past the first hundred.
