---
"@attalabs/vinaya": patch
---

The Planner's `plan_draft_from_issues` builds and stores a plan draft from Issues already published, from a tranche slug (its open task Issues) or one Issue number outside a tranche (stored as `issue-<n>`), so a plan written before drafts existed can be checked, reviewed, approved and reported as published. It reads the Issues from the forge, takes the default branch's current commit as the draft's revision, records each task's Issue number and writes nothing to the forge. A tranche with no open task Issue, a title that is not a tranche task title and an Issue that cannot be read are refused by name. A standalone Issue is compared with its own title and labels.
