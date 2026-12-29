---
'@attalabs/vinaya': patch
---

The first plan in a new repository no longer fails because the Planner cannot read the form of a task: the prompts of `vinaya build` now hold the whole task template. Running the same build again repairs a plan the whole-plan check refused, when it has no review round, approval or Issue. A refused task brief now shows the form of a Part line, and the template says how to name files at the top of a repository and a folder that does not exist yet.
