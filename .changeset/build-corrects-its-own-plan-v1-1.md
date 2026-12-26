---
'@attalabs/vinaya': minor
---

With `planning.autoApprove` on, `vinaya build <document>` corrects its own plan when the plan check or the plan review blocks it: a Planner revises the stored plan from the findings, within the limit of plan review rounds. A finding that needs a person, or an unchanged plan, stops the command. After a round with blocking findings, any change to the plan lets the next round start. A long file name yields a shortened tranche name that fits the code host's label limit.
