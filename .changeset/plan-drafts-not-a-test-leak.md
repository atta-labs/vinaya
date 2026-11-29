---
"@attalabs/vinaya": patch
---

The test run's guard over the real runtime directory no longer counts a plan draft or a plan review state stored there while the tests run, so a Planner working on the same machine no longer makes a loop's tests fail. Any other file written there during a run is still reported, a folder whose name only starts with the plan drafts folder's name included.
