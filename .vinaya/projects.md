---
sidebar_title: Projects
---
# Projects in this repo

**The project registry.** Declares the projects in this repo and where each
one's specs and per-project state live. The `Project` field on a task (a
forge Issue) resolves against this file.

**Presence of this file means this is a multi-project repo** — the
`Project` field is required on task Issues/PRs that touch a registered
project's path. A project is a `(name, path)` pair you declared — nothing
is derived from the folder tree.

## Registry

| Project | Path | Specs | Per-project state |
|---------|------|-------|---------------------|
| cli | `apps/cli` | `apps/cli/specs/` | (state tracked globally for now) |
| log-server | `apps/log-server` | `apps/log-server/specs/` | (state tracked globally for now) |
| vinaya | `.` | `specs/` | (state tracked globally) |
| vinaya-portal | `apps/vinaya-portal` | `apps/vinaya-portal/specs/` | (state tracked globally) |
| vinaya-studio | `apps/vinaya-studio` | `apps/vinaya-studio/specs/` | (state tracked globally) |
| vinaya-brain | `apps/vinaya-brain` | `apps/vinaya-brain/specs/` | (state tracked globally) |
| ui | `packages/ui` | `packages/ui/specs/` | (state tracked globally) |
| cms | `packages/cms` | `packages/cms/specs/` | (state tracked globally) |
| log-sdk | `packages/log-sdk` | `packages/log-sdk/specs/` | (state tracked globally) |

> The app is being renamed from `vinaya-studio` to `vinaya-brain`; the `vinaya-studio` row and this sentence go with the change that renames it.

Each workspace package that is a work surface gets its own row, so a task's
`Project:` names the package it actually touches rather than the repository
as a whole. `packages/typescript-config` has no row — shared tsconfig only,
never a work surface — and the `vinaya` row is a repository root, not a
package, so this is the intent rather than a universal.

> **vinaya** — transitional, from when this repo had one project. It is
> removed once every open task Issue declares a real project. #104 needs a
> `Project:` field **added**, not remapped: it names its project only inside
> its `**Project(s) + blast radius**` heading, which `projectsFromBody`
> (`harness/processes/vinaya-strict/tools/task-contract/forge/list-tasks.ts:43`) deliberately does not
> read, so a remap-only pass would leave it resolving to nothing.

> **Most `Specs` paths are declared, not yet real** — only `apps/cli/specs/`,
> `apps/log-server/specs/`, `apps/vinaya-studio/specs/` and `packages/log-sdk/specs/` exist. Where a package's specs belong is unsettled: `isSpecFile`
> (`harness/processes/vinaya-strict/tools/file-classify.ts:50`) and `isDocFile` (`:35`) both
> match `apps/**/specs/**` only, so a spec at `packages/<name>/specs/` is
> invisible to `verify-docs` and to tier derivation
> (`harness/processes/vinaya-strict/tools/task-contract/pr-tier.ts:24`). Nothing reads `specsPath` today
> outside `vinaya init product`'s row writer. `isDocFile` also now
> recognizes a package-level `apps/<name>/README.md` / `packages/<name>/README.md`
> (`:36`), independent of this unsettled `specsPath` question.
