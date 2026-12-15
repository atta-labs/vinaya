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

## Eligibility

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-eligibility.ts contains:export function decideBatch(snapshot: BatchSnapshot): BatchDecision[] -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-eligibility.ts contains:| { kind: 'waiting_dependency'; unmerged: string[] } -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-eligibility.ts contains:| { kind: 'waiting_conflict'; siblings: string[] } -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-eligibility.ts contains:| { kind: 'waiting_capacity'; inUse: number; capacity: number } -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-eligibility.ts contains:| { kind: 'paused'; reason: PauseReason; detail?: string; addressee: PauseAddressee } -->
The eligibility decision reads one snapshot of the batch's tasks, their pull
requests and their runs, and gives every task exactly one disposition: ready,
running, waiting on a dependency, waiting on a conflict, waiting for capacity,
paused, published, merged or cancelled. It reads no clock, file or network and
launches nothing; the same snapshot always yields the same dispositions, listed
in ascending task number.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-eligibility.ts contains:return task.pullRequest === 'merged' || task.handClosedMerged === true -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-eligibility.ts contains:if (task.pullRequest === 'open') return true -->
A task is ready only when every Depends-on task's pull request is merged as the
code host reports it (or the Principal closed it by hand and the dispatch gate
recognizes that), no Conflicts-with sibling has an open pull request or a run on
this host, the task has no merged pull request and no cancellation, and a
capacity slot is free. A closed Issue or a published run never counts as merged.
A conflict declared on either task blocks both.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-eligibility.ts contains:if (publishedRound !== null) return { kind: 'published' } -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-eligibility.ts contains:return disposition === 'awaiting_ruling' ? 'principal' : 'operator' -->
Every waiting disposition names its reason: the unmerged dependencies, the
conflicting siblings, or the capacity in use. A paused task names its pause
reason and who must act: the Principal for a ruling still owed, the Operator for
every other pause. A pause resolved as cancel reads cancelled. A published run
wins over a live driver, because the Engine runner stays alive after
publication to watch the pull request. A paused or published task holds no
capacity slot, yet its open branch still blocks its Conflicts-with siblings.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-eligibility.ts contains:const inUse = tasks.filter((task) => settled.get(task.id)?.kind === 'running').length -->
Among the tasks that could start, the decision takes ascending task number
until the free capacity is used, and a task that conflicts with one already
taken waits on it. The rest wait for capacity.
