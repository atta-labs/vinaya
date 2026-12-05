---
"@attalabs/vinaya": patch
---

The brief `plan_draft_preview` shows for a tranche task is now the brief that task's first start freezes, apart from the Issue number. Its Goal line carries the task's own title and its pull request title carries the `[<slug>] <n> — ` prefix once, where the preview used to show the prefix on the Goal and twice on the pull request title. Its Project line names only the projects, read by the same parser the tranche start reads them with; a single Issue's brief whose header reads `**Project:** <names>` no longer shows a stray `**` before them. A task with no Issue yet shows its Issue as `#TBD`, never as a number.
