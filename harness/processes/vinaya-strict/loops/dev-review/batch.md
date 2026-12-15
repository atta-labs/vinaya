# Batch controller

Status: draft

<!-- VINAYA:CLAIM: apps/cli/src/commands/batch.ts contains:onRecord: (record) => console.log(JSON.stringify(record, null, 2)) -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-start.ts contains:return recordBatch(deps.runtimeDir, deps.repo, identity, planned) -->
Run `vinaya batch run <tranche> --agent <claude|codex>` to validate a published
tranche and record a batch on this host. The command prints the record as JSON,
then keeps running: it dispatches the tranche's tasks until the batch ends (see
Dispatch). Pass `--model` and `--effort` to record those choices; they reach
every task run the batch starts.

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

## Dispatch

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-controller.ts contains:const decisions = await decideTick(batch, deps) -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-controller.ts contains:const forge = await deps.readForge(batch, batch.tasks) -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-controller.ts contains:export const DEFAULT_TICK_INTERVAL_MS = 30_000 -->
The batch process repeats a tick every 30 seconds. A tick reads the code host
afresh (each task's pull request and whether its developer branch exists on the
remote) and this host's run records, asks the eligibility decision which tasks
are ready, and starts each ready task in parallel.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-controller.ts contains:return createTaskStartHandler({ -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-controller.ts contains:agent: () => batch.agent, -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-controller.ts contains:launch: launchFor({ model: batch.model, effort: batch.effort }), -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/start.ts contains:[...taskRunArgsFor(target.ref), '--agent', target.agent, ...launchOptionArgs(options)], -->
The controller launches nothing itself. It starts a task through the task start
handler, built with the batch's agent and a launch that also passes the batch's
model and effort to the task run, so claims, readiness, pause dispositions and
liveness checks stay the one implementation every start shares. The batch never
continues a paused task: the loop resumes a task itself after a ruling.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-controller.ts contains:recordDispatchClaim(deps.runtimeDir, deps.repo, batch, task) -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-controller.ts contains:return { caller: { id: `batch:${tranche}` } } -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-record.ts contains:return runPath(runtimeDir, scope, { area: 'control', file: `dispatch-${taskId}.json` }) -->
Before each launch the batch writes a dispatch claim beside its record, at
`control/dispatch-<task>.json`. The first writer creates it and a later dispatch
finds it. The start handler is asked with a caller that names the batch, so a
repeated dispatch of the same task computes the same request identity and the
handler answers from its own claim instead of launching again.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-controller.ts contains:export const OUTSIDE_RUN_DETAIL = -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-controller.ts contains:(reading.remoteBranch || reading.pullRequest === 'open') -->
A task whose developer branch exists on the remote, or that has an open pull
request, while this host has neither a run record nor a dispatch of its own for
it, is never started. It reads paused for the Principal as a run found outside
this host, because one host cannot see another's driver lock.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-controller.ts contains:const running = inflight.get(task.id) -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-controller.ts contains:const lock = acquireDispatchLock(deps.runtimeDir, scope, task.id, deps.isPidAlive) -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-record.ts contains:export function acquireDispatchLock( -->
One worker per task: inside a process, dispatches of one task share a single
in-flight call; across batch processes on this host, a per-task lock file
(`control/dispatch-<task>.lock`, held by a live process) lets one dispatch run
at a time. Under the lock the dispatch reads this host's run records again and
launches nothing when a run is already there.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-controller.ts contains:export const BATCH_EXIT = { merged: 0, failed: 1, paused: 3, cancelled: 4 } as const -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-controller.ts contains:if (kinds.some((kind) => kind === 'ready' || kind === 'running' || kind === 'published')) return null -->
The batch ends when no task is ready, running or published. It exits 0 when
every task is merged, 3 when any task is paused (a task waiting behind a paused
sibling counts), and 4 when none is paused and any is cancelled. A batch that
cannot move for any other reason exits 1 and names the tasks it is stuck on.

## Merge

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-controller.ts contains:if (disposition.kind !== 'published' || !task || !pullRequest) continue -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-controller.ts contains:if (runs.get(id)?.publishedRound == null) continue -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-merge.ts contains:export function decideMerge(input: MergeInput): MergeDecision { -->
After the dispatch, each tick takes every task that reads published, has a
published round on this host and an open pull request, and asks the merge step
about it. A task in a Developer or review round reads running and a task with a
pause reads paused, so neither is merged.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-merge.ts contains:if (reading.head !== publishedHead) { -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-merge.ts contains:} else if (reading.mergeable !== 'MERGEABLE' || reading.mergeState !== 'CLEAN') { -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-merge.ts contains:if (reading.facts.ci !== 'green') blockers.push( -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-merge.ts contains:if (reading.facts.codeReview !== 'APPROVE') { -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-merge.ts contains:if (reading.facts.security !== 'PASS') -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-merge.ts contains:if (reading.unconsumedSendBack) blockers.push( -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-merge.ts contains:if (reading.rulingAfterPublication) blockers.push( -->
The merge conditions are all required at once. The head the pull request
reports equals the head the run published, which is the tip of the task's
branch read from the remote, because the pull request view can lag a push. The
code host reports the pull request mergeable and clean; a state of unknown is
read again on the next tick and never taken as clean. The checks on the head
and the review gate are green. The newest code review approves and the newest
security review passes that same head, so a verdict on an older head counts for
nothing. No send-back is waiting to be consumed, and no Principal ruling of any
kind was posted after the newest approval.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-merge.ts contains:'--squash', '--match-head-commit', head], -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-merge.ts contains:deps.recordWrite({ action: 'pr merge', -->
The merge is a squash merge that names the published head, so the code host
refuses a head that moved after the read. Each merge the batch makes is
recorded as a forge write. After a merge the next tick reads the pull request
merged and the dependent tasks become ready.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/integration/config/vinaya-config-section.ts contains:return config?.factoryMode === true -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-merge.ts contains:return resolveFactoryMode(loadTrustAnchorConfig(trustAnchor, { quiet: true })) -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-merge.ts contains:return { kind: input.factoryMode ? 'merge' : 'ready_to_merge', head: input.publishedHead } -->
Factory mode is the repository configuration key `factoryMode`, off when
absent. It is read from the default branch's configuration only, as the
Principal list is, so a pull request cannot turn it on for itself. With it off,
a task that meets every merge condition is shown as ready to merge and the batch
merges nothing; it continues once a later tick reads the pull request merged by
a person.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-merge.ts contains:if (input.isReleasePr) -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-merge.ts contains:branch === CHANGESET_RELEASE_BRANCH && -->
The changesets release pull request is never merged by the batch: it is
recognised by its branch and its author, the author resolved from the default
branch's configuration.
