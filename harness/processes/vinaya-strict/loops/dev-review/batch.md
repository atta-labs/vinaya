# Batch controller

Status: draft

<!-- VINAYA:CLAIM: apps/cli/src/commands/batch.ts contains:const record = await runBatch(input) -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-start.ts contains:return recordBatch(deps.runtimeDir, deps.repo, identity, planned) -->
Run `vinaya batch run <tranche> --agent <claude|codex>` to validate a published
tranche and record a batch on this host. The command returns the record as JSON
and starts no task. Pass `--model` and `--effort` to record those choices.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-start.ts contains:export const DEFAULT_BATCH_CAPACITY = 1 -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-run.ts contains:maxCapacity: loaded.config?.batch?.maxCapacity -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-run.ts contains:loadConfigChecked('repo-local') -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-run.ts contains:VINAYA_REPO does not match the checkout origin -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-start.ts contains:if (capacityError) throw new Error(capacityError) -->
`--capacity` defaults to one. `batch.maxCapacity` in the repository's `vinaya.config.json` also
defaults to one. A new batch request above that maximum is refused with the
configured value. Start from the target repository's checkout.

## Plan validation

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/tools/sources/forge-adapter.ts contains:return readTrancheSnapshot(config.owner, config.repo, slug) -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/tools/task-contract/forge/derive-from-forge.ts contains:if (issues.length >= LABELED_ISSUE_LIMIT) -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-start.ts contains:for (const { from, to, kind } of graph.unknownEdges) -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-start.ts contains:...cycleFindings( -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/tools/plan-draft/check.ts contains:One closed path per cyclic dependency component -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-start.ts contains:for (const check of [checkIssueRationale, checkEdgeIdsWholeNumbers, checkEdgesInBackticks]) -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-start.ts contains:requireTrancheQualifiedEdges( -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-start.ts contains:the title does not identify a tranche task -->
The forge source supplies the tranche's task Issues and their edges. The
command refuses a snapshot that reaches the forge read limit because it may
be incomplete. The batch holds the open tasks. Closed siblings still count
as tranche members. The command refuses an empty batch and reports a cycle
for each cyclic group of open tasks, unknown edge targets, and Issue
rationale findings before writing a record. An open labeled Issue must have a
task title. Qualify bare task-number edges with a tranche slug when its
Milestone contains multiple tranches.

## Record and identity

<!-- VINAYA:CLAIM: harness/kernel/run-paths.ts contains:scope.repo.owner.toLowerCase() -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-record.ts contains:return runPath(runtimeDir, scope, { area: 'task', file: 'batch.json' }) -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-record.ts contains:const claim = exclusiveCreateFile(path, -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-start.ts contains:dependsOn: open(task) ? resolvedEdges(task.dependsOn, task.issue) : [] -->
The record lives at `<runtimeDir>/batches/<owner>/<repo>/<tranche>/batch.json`.
It holds a schema version, repository, batch ID, creation time, the start
options, and each open task's tranche ID, Issue number and edges. Edges are
recorded as Issue references so an explicit edge to a closed Issue retains
its target when the task is re-cut. The record is published atomically so
concurrent starts agree on which batch owns the tranche.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-start.ts contains:if (existing) return existing -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-record.ts contains:already has live batch -->
A recorded batch holds the tranche's live slot. A repeat with the same tranche,
agent, model, effort and effective capacity returns that record unchanged.
Different options are refused with the live batch ID.
