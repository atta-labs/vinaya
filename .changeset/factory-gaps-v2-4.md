---
"@attalabs/vinaya": patch
---

A Developer's edit to a path the default branch declares as a generated output is no longer refused as outside the Surface: the scope boundary leaves declared generated outputs out, and before the controller's generated commit the edit, committed or uncommitted, is put back to the base content with a new commit and the generator then writes the path. The publish result names the paths put back; any other path outside the Surface, and a failing generator, still refuse.
