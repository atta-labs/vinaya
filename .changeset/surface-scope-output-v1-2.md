---
"@attalabs/vinaya": patch
---

The controller's generated commits hold exactly the generator's bytes and are never empty. The package snapshot is written in the repository formatter's form, so an unchanged snapshot makes no commit; the controller's generated commit runs no repository hook; and a commit that is empty or whose bytes differ from the generator's output is removed and refused by name, with no evidence recorded.
