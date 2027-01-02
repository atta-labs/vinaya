# 0014. The kernel and the process sit under harness

**Status:** Accepted

**Date:** 2026-10-31

## Context

Record [0012](0012-harness-and-processes-sit-at-the-repository-root.md) put the generic machinery in a root `harness/` folder and each process in a root `processes/` folder, and left `apps/` and `packages/` in place until each piece was retired. Since then the generic machinery and the Vinaya process have both grown, and most of the code that runs the developer-review loop still sits in `apps/cli/src`, `packages/aeg-core` and `packages/aeg-forge-state`, where generic code and Vinaya-only code are mixed. A reader cannot tell from a path whether a file is generic or belongs to the process, and the one import test that exists only checks files already under `harness/`.

The code that will move is large, and it will move in many separate changes. Each change needs a fixed destination, a rule that decides where a given file goes, and a measure that shows the mixing going down and never up.

## Decision

We will hold all generic machinery and every process under one `harness/` folder: a kernel at `harness/kernel/` that never names a process or a role, and each process at `harness/processes/<name>/`. The Vinaya process, today at `processes/vinaya/`, becomes `harness/processes/vinaya-strict/`. Every later move lands in this tree:

```
harness/
  kernel/                      generic; never names a process or a role
    config/{schema,loader}
    dev-process-socket/{contract,loader}
    loops/
      runtimes/{atta-engine,standalone}
      batch/                   planned, empty
    handlers/                  planned, empty
    connectors/{agent-launch,filesystem,git,forge,sandbox,log,checkpoint}
    adapters/
      agents/{claude-code,codex}
      reviewers/
      code-host/github/
      tracker/{github-issues,linear,file}
    tools/{host,catalog,run,change,pull-request,sources,batch,evidence,human-decision}
    gates/{checks,ring0-hooks,ring1-ci,ring2-audits}
    log/{schema,client}
    telemetry/
    improver/                  planned
    isolation/
    effects/
    evals/
    conformance/{unit,live-matrix}
  processes/
    vinaya-strict/             today's processes/vinaya, renamed
      process.yaml
      integration/
      loops/dev-review/        the flow, its actions, its seats and the process's own drivers
      tools/{task-contract,plan,pr-report}
      thinking/{architect,planner}
      executing/{operator,developer,code-reviewer,security-reviewer}
      retrospecting/{archivist,tranche-archivist}
      artifacts/
      checks/
      evals/
apps/
  cli/                         commands only
  log-server/
  vinaya-portal/
packages/
  sources/
  typescript-config/
  the published packages, under their names, until separately scoped work retires them
```

`harness/kernel/loops/runtimes/standalone/` stays empty until a generic runtime that knows no process is extracted, which is separate work.

These rules decide where a file goes:

- The kernel never names a process or a role.
- A driver that imports the process's round assessment, chooses its reviewers or interprets its stops belongs to the process, whichever runtime runs it.
- A tool's code is placed first by what it knows: generic code on the kernel's side, Vinaya-only code on the process's. It is then placed at the lowest common folder of its callers: the `tools/` folder of that side when callers share nothing lower, a role's own `tools/` folder when only that role calls it.
- Only a role the harness launches, one listed in `roles` in `process.yaml`, gets a grants file and an output schema. An interactive role gets doctrine alone, with neither; a `tools/` folder of its own is code, placed by the rule above.
  <!-- VINAYA:CLAIM: harness/processes/vinaya-strict/process.yaml contains:# The role folders the harness launches; each is declared by its folder name under provides.roles. -->
- The check runner, its registry and its rings are the kernel's; which checks run is the process's.
- Tracker and code-host adapters are the kernel's; how a task writes its dependency and conflict edges is the process's.
- Tests that prove a kernel guarantee live under the kernel, tests of Vinaya policy live under the process, and a test that loads both is an integration test that lives with the process.
- A published package keeps its name, its exports and its installed behaviour, and anything it re-exports ships inside its own tarball or through a declared dependency.
- The moves change no behaviour and build no planned folder.

A counted ratchet measures the mixing. In every non-test source file of the code that is not a process, it counts each process name, each role name and each import of a process or of a package this tree retires, and compares each file's count with a committed baseline that may only shrink, checked against the pull request's base on every pull request.

## Considered options

- Keep the two root folders of the superseded record. The kernel and the process stay siblings at the root, but the mixed code in `apps/` and `packages/` has no fixed destination, and nothing measures whether a change reduces the mixing.
- Move everything in one change. The final shape arrives at once, but the change is too large to review, and a behaviour change hidden in a move cannot be told apart from the move itself.
- Fix the destination tree and its placement rules now, and move piece by piece under a counted ratchet. This is the chosen option: each move is small and behaviour-neutral, the destination of every file is decided by a rule rather than by the change that moves it, and the ratchet shows the count only going down.

## Consequences

Every later move has a fixed destination and a rule that decides it, so two changes cannot place the same kind of code in two homes. The ratchet makes each move prove it added no process or role name to the kernel's side, and a change that lowers a count lowers the baseline in the same change. A relocated import or path string keeps its count rather than reading as growth, and an old path kept as a pure forwarding entry hands its count to its new owner. Until the moves are done, the counted names remain in the baseline, and the repository holds code in both the old and the new places. The root `README.md` layout tree changes with the moves that change the layout, not with this record.

## Where it is applied

`harness/kernel/tests/architecture-ratchet.ts` holds the token list, the matching rule, the scope walk, the baseline writer and the base comparison. It reads the committed baseline from `harness/kernel/tests/architecture-baseline.json` and the ownership map from `harness/kernel/tests/ownership-map.json`. `harness/kernel/tests/architecture.test.ts` keeps the import checks and compares the counts with the baseline. The build job of `.github/workflows/ci.yml` runs the ratchet test and the base comparison on every pull request.

The registered `atta-labs/architecture` check runs before local reviews for every change. A rename or deletion can change a comparison even when the changed file contains no code. The check runs the same Bun test file and calls the counted architecture and long import comparison functions used by the build job. It compares with the merge base of the current commit and `BASE_SHA`, or with the merge base of the current commit and `origin/main` when `BASE_SHA` is unset. It reports each failed test and each comparison refusal as one finding, preserving any line breaks in refusal text. A failed test's finding holds what Bun printed before its result line and the reason Bun prints right after it, such as a timeout. A test run that ends without a verdict fails the check, and so does an unreadable base. If one comparison throws, the check reports that it ended without an answer and still runs the other comparison.

<!-- VINAYA:CLAIM: vinaya.config.json contains:"run": "./harness/kernel/tests/architecture-check.ts", -->
<!-- VINAYA:CLAIM: harness/kernel/tests/architecture-check.test.ts contains:scope: 'full', -->
<!-- VINAYA:CLAIM: harness/kernel/tests/architecture-check.test.ts contains:expect(spec).not.toHaveProperty('include') -->
<!-- VINAYA:CLAIM: harness/kernel/tests/architecture-check.ts contains:const ref = process.env.BASE_SHA?.trim() || 'origin/main' -->
<!-- VINAYA:CLAIM: harness/kernel/tests/architecture-check.ts contains:run('git', ['merge-base', '--', 'HEAD', ref]) -->
<!-- VINAYA:CLAIM: harness/kernel/tests/architecture-check.ts contains:comparisonFindings('counted architecture', compareBase, base) -->
<!-- VINAYA:CLAIM: harness/kernel/tests/architecture-check.ts contains:comparisonFindings('long import', compareLongImportsToBase, base) -->
<!-- VINAYA:CLAIM: harness/kernel/tests/architecture-check.ts contains:justFailed.details.push(line) -->
<!-- VINAYA:CLAIM: harness/kernel/tests/architecture-check.ts contains:comparison against ${base} ended without an answer. -->

<!-- VINAYA:CLAIM: harness/kernel/tests/architecture-ratchet.ts contains:const source = git(root, ['show', `${rev}:${SPLIT_MAP_PATH}`]) -->
<!-- VINAYA:CLAIM: harness/kernel/tests/architecture-ratchet.ts contains:const [headSplitMap, baseSplitMap] = [readSplitMap(root, 'HEAD'), readSplitMap(root, base)] -->
<!-- VINAYA:CLAIM: harness/kernel/tests/architecture-ratchet.ts contains:if (carriedFromBase(baseSplitMap, old, destinations)) continue -->
<!-- VINAYA:CLAIM: harness/kernel/tests/architecture-ratchet.ts contains:const allowance = paths.reduce((sum, path) => sum + (baseBaseline[path] ?? 0), 0) -->
<!-- VINAYA:CLAIM: harness/kernel/tests/architecture-ratchet.ts contains:split.effective += effective -->
The base comparison reads `harness/kernel/tests/split-map.json` as a regular JSON file from the head commit, and reads the same file from the base commit to recognise a carried entry. The map declares an old path and an array of destination paths in the ratchet's scope. The comparison adds up the effective counts across those files and compares the result with the sum of their distinct base entries. A destination with a new path has zero base allowance, even when Git pairs it with a rename. The repository-wide total remains capped by the base total.

<!-- VINAYA:CLAIM: harness/kernel/tests/architecture-ratchet.ts contains:Remove the stale entry. -->
<!-- VINAYA:CLAIM: harness/kernel/tests/architecture-ratchet.ts contains:Combine its destinations into one entry. -->
<!-- VINAYA:CLAIM: harness/kernel/tests/architecture-ratchet.ts contains:Include the rename destination in this split or remove the declaration. -->
<!-- VINAYA:CLAIM: harness/kernel/tests/architecture-ratchet.ts contains:Remove the split declaration or the conflicting ownership-map entry. -->
The comparison refuses malformed entries, old paths with no base entry, and entries with no new destination path. An entry whose old path and destinations are identical in the base commit's split map is carried: the comparison skips it before every per-entry refusal and does not pool its files, so each of them is compared against its own base entry like any file outside a split. Only an entry the change adds or edits must name a new destination. A malformed split map and a repeated old path are refused whether or not an entry is carried. Combine repeated declarations for an old path into one entry. An old path cannot also be its own destination. Each path can belong to only one split and must be absent from both sides of the ownership map. A rename conflicts with the split when a file needs the pooled allowance to pass its ordinary comparison. If the renamed file needs that allowance directly, include the rename destination in the split or remove the declaration. If an owner needs that allowance through a transfer, remove the split declaration or the conflicting ownership-map entry. A rename destination compared as part of another split uses that split's pooled allowance.
