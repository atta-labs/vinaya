# Batch controller

Status: draft

<!-- VINAYA:CLAIM: apps/cli/src/commands/batch.ts contains:onRecord: (record) => console.log(JSON.stringify(record, null, 2)) -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-start.ts contains:return recordBatch(deps.runtimeDir, deps.repo, identity, planned, deps.onCreated) -->
Run `vinaya batch run <tranche> --agent <claude|codex>` to validate a published
tranche and record a batch on this host. This batch is one plan's; one batch over
every published plan is described under "The batch over every plan", and what
this page says of a batch holds for it except where that section says otherwise.
The command prints the record as JSON,
then keeps running: it dispatches the tranche's tasks until the batch ends (see
Dispatch). Pass `--model` and `--effort` to record those choices; they reach
every task run the batch starts, except that a task whose Issue names an agent
runs as described under Agent and model per task.

Add `--background` to start the batch in its own session, with no parent in the
terminal or app that ran the command, so ending that terminal or app ends
neither the batch nor its task runs. The command returns once the batch process
has recorded itself and prints its process id, its log file, the command that
follows the log (`tail -f <log file>`) and the command that stops the batch
(`kill <process id>`). A batch that ends before it is running makes the command
print what the batch wrote and exit non-zero, a plan that does not validate
included. The log file is private to the user and lives in the batch's runtime
folder.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-start.ts contains:export const DEFAULT_BATCH_CAPACITY = VINAYA_SETTINGS['batch.maxCapacity'].default -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-run.ts contains:return withPersonalSettings(config, ['batch.maxCapacity'])?.batch?.maxCapacity -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-run.ts contains:loadConfigChecked('repo-local') -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-run.ts contains:VINAYA_REPO does not match the checkout origin -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-start.ts contains:if (capacityError) throw new Error(capacityError) -->
`--capacity` defaults to one. `batch.maxCapacity` in the repository's `vinaya.config.json` also
defaults to one. A new batch request above that maximum is refused with the
configured value. Start from the target repository's checkout.

`batch.maxCapacity` in your own `vinaya.config.local.json` is the ceiling for a
batch you start on that computer, higher or lower than the team's, unless
`hardSettings` locks it. A value the team's file would refuse ends the start,
naming the file and the setting. A batch that already runs keeps the number it
started with, whatever the file says later. A session with a role, a CI job and
a linked worktree use the team's ceiling, as with the personal limits.

## Plan validation

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/tools/sources/forge-adapter.ts contains:return readTrancheSnapshot(config.owner, config.repo, slug) -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/tools/task-contract/forge/derive-from-forge.ts contains:fetchTrancheIssuesAsync(owner, repo, slug, source), -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-start.ts contains:for (const { from, to, kind } of graph.unknownEdges) -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-start.ts contains:...cycleFindings( -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/tools/plan-draft/check.ts contains:One closed path per cyclic dependency component -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-start.ts contains:for (const check of [checkIssueRationale, checkEdgeIdsWholeNumbers, checkEdgesInBackticks]) -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-start.ts contains:requireTrancheQualifiedEdges( -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-start.ts contains:the title does not identify a tranche task -->
The forge source supplies the tranche's task Issues and their edges through
`readTrancheSnapshot`. The tracker reads every page of labeled Issues, and a
failed read prevents the batch from starting. The batch holds the open tasks. Closed siblings still count
as tranche members. The command refuses an empty batch and reports a cycle
for each cyclic group of open tasks, unknown edge targets, and Issue
rationale findings before writing a record. An edge that names an Issue outside
the tranche by its number (`#<n>`) is not unknown: the record keeps it. A bare
task number that names no task of the tranche, or an edge qualified with
another tranche's slug, is refused; the refusal says to write that Issue's
number as `#<n>`. An open labeled Issue must have a task title. Qualify bare task-number edges with a tranche slug when its
Milestone contains multiple tranches.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-start.ts contains:export const PUBLISHED_ISSUE_PAUSE_MS = 5_000 -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-start.ts contains:export const PUBLISHED_ISSUE_FURTHER_READS = 12 -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-background.ts contains:export const BATCH_PUBLISHED_ISSUES_ENV -->
The code host's list may not yet hold an Issue that `vinaya build` has just
published. The build hands the published Issue numbers to the batch start, and
the background process receives them through its environment. While the list
misses one of them, open or closed, the start pauses 5 seconds and reads again,
at most 12 further reads (about one minute). It validates the plan only once
the list holds them all. After the last read it refuses, naming each published
Issue not found together with the other findings. A start by hand is given no
Issue numbers: it reads once and does not wait, so a plan with no open tasks is
refused at once.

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

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-start.ts contains:if (existing) return correctedRecord(existing, deps) -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-record.ts contains:already has live batch -->
A recorded batch holds the tranche's live slot. A repeat with the same tranche,
agent, model, effort and effective capacity returns that record unchanged, except
that edges naming a number that is no Issue are taken again from the plan (`loop.md`).
Different options are refused with the live batch ID.

The running batch also records its process beside the batch record, in
`<runtimeDir>/batches/<owner>/<repo>/<tranche>/control/batch-process.json`: the
first process, which is the one to stop, the current one, each with the start
time and command it was captured with, and the log file when the batch runs in
the background. The record is created exclusively before the first tick and
removed when the batch ends. While either process it names is alive by that
identity, a second `--background` start prints the same process id and log file
and starts nothing, and a second start in the foreground is refused naming both.
A start whose own parent is the recorded current process, or the recorded first
process while the current one is gone, is the move onto new loop source and takes
the current place; when the first process is gone, the surviving current process
is named first from then on. A process that hands the batch over to the first
process (see Moving onto new loop source) leaves the record in place, because the
batch still runs. A record whose two processes are gone, as after a signal or a
reboot, is taken over by the next start.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-start.ts contains:const completed = held && completion && completion.batchId === held.id ? held : null -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-start.ts contains:if (noOpenTask && completed && findings.length === 0) return completed -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-start.ts contains:const { folder } = setAsideBatch(deps.runtimeDir, scope, completed.id) -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-record.ts contains:return join(dirname(folder), `${scope.batch}.completed-${batchId}`) -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-run.ts contains:onCompletedBatchSetAside: ({ completedBatchId, folder, openTasks, batchId }) => -->
A batch with a completed record beside it holds no live slot, so a start reads
it before comparing options. The start takes and validates the tranche snapshot
as for a new batch. When the tranche still has open task Issues, the batch
folder is renamed, never deleted, to `<tranche>.completed-<batch ID>` beside it,
a fresh record is written as a first start writes it, and the start prints one
line naming the completed batch, that folder, the open task count and the new
batch, whatever options the completed batch was started with. When the tranche
has no open task Issue, nothing is set aside or recorded and the start returns
the completed record, so the batch ends as completed. A planning finding refuses
the start and leaves the completed batch in place. Of two starts at once, the
rename succeeds for one only, and both adopt the one fresh record.

## Eligibility

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-eligibility.ts contains:export function decideBatch(snapshot: BatchSnapshot): BatchDecision[] -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-eligibility.ts contains:| { kind: 'waiting_dependency'; unmerged: string[] } -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-eligibility.ts contains:| { kind: 'waiting_conflict'; siblings: string[] } -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-eligibility.ts contains:| { kind: 'waiting_capacity'; inUse: number; capacity: number } -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-eligibility.ts contains:| { kind: 'held'; reason: string; short?: RoomAmount[] } -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-eligibility.ts contains:/** A live run holds the pause and goes on by itself after the answer. */ -->
The eligibility decision reads one snapshot of the batch's tasks, their pull
requests and their runs, and gives every task exactly one disposition: ready,
running, stopped, waiting on a dependency, waiting on a conflict, waiting for
capacity, held, paused, published, merged or cancelled. It reads no clock, file or network and
launches nothing; the same snapshot always yields the same dispositions, listed
in ascending task number.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-eligibility.ts contains:return task.pullRequest === 'merged' || task.handClosedMerged === true -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-eligibility.ts contains:if (task.pullRequest === 'open') return true -->
A task is ready only when every Depends-on task's pull request is merged as the
code host reports it (or the Principal closed it by hand and the dispatch gate
recognizes that), no Conflicts-with sibling has an open pull request or a run on
this host, the task has no merged pull request and no cancellation, and a
capacity slot is free. A closed Issue or a published run never counts as merged.
A conflict declared on either task blocks both. A dependency on an Issue outside
the batch waits until the code host reports that Issue closed as completed. A
conflict with an outside Issue holds the task while that Issue is in flight: the
Issue is open and either an open pull request on the default branch names it as
closing it, or its task branch, derived from the Issue's title and tranche label,
exists on the code host. The batch line names the Issue. An Issue that is merely
open, or closed in any way, holds nothing, and the batch starts another ready task
with a free slot meanwhile. A failed read holds the task.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-eligibility.ts contains:if (publishedRound !== null) return { kind: 'published' } -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-eligibility.ts contains:return disposition === 'awaiting_ruling' ? 'principal' : 'operator' -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/task-status.ts contains:if (newestPush !== null && newestPush > recordedAt) continue -->
Every waiting disposition names its reason: the unmerged dependencies, the
conflicting siblings, or the capacity in use. A paused task names its pause
reason and who must act: the Principal for a ruling still owed, the Operator for
every other pause. A pause resolved as cancel reads cancelled. A published run
wins over a live driver, because the Engine runner stays alive after
publication to watch the pull request. The published round of a live driver
comes from the run's loop state record when it has one; a live Engine run writes
none, so its round is read from its newest driver log stage record, and counts
only when that record is the waiting-for-merge stage with no ending after it and
its round has a code-review and a security verdict verified for one head. A round
whose conflict repair left the patch unchanged carries its earlier approvals
instead; that carried code-review and security pair counts when both are
verified for one judged head and no branch push was verified after the later of
the two. A live Engine run in any other stage keeps its slot. A paused or published task holds no
capacity slot, yet its open branch still blocks its Conflicts-with siblings.

### While this computer is paused

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-eligibility.ts contains:if (snapshot.hostPause !== undefined) { -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-controller.ts contains:if (hostPaused()) return { task: task.id, outcome: 'held_by_pause' } -->
`vinaya pause` pauses this computer (`host-pause.ts`). A batch reads the record
with each snapshot and waits through the pause, also one that was started while
the computer was paused. A task that would start reads held, with who paused,
when and why as its reason. The disposition comes after dependencies and
conflicts and before capacity: a held task takes no slot, and a batch that must
end on a cancelled dependency still ends. A held task counts as still moving, so
the batch does not end. It posts no comment and asks no question, continues no
stopped run and spends no continuation. A start that the pause refuses after the
task read ready is not kept as a refusal. A change of the record counts as a
change of this computer's records, so the batch reads the code host again soon
after the lift and starts the held tasks by itself.

### While the computer is short of disk space or memory

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/free-space.ts contains:export const DISK_NEEDED_BYTES = 5 * GB -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/free-space.ts contains:export const RECENT_START_BYTES = 2 * GB -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-eligibility.ts contains:const short = roomHold(snapshot, ready) -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-controller.ts contains:if (message.includes(START_WAITS_PHRASE)) return { task: task.id, outcome: 'waiting_by_hand' } -->
Before a batch starts a task or continues a stopped run it reads the free disk
space, counting the blocks an ordinary user may use, of the file system that
holds the repository (and so its worktrees) and of the one that holds the runtime
folder, and the memory the computer can still give (`free-space.ts`). It starts
only when the smaller disk space is at least 5 GB and the memory at least a tenth
of the computer's memory plus 2 GiB, or a quarter of it where that is less. Each
start this batch process made in the last ten minutes raises both needs by 2 GB,
so of several ready tasks only those there is room for start. A replaced batch
process does not remember the earlier one's starts. The amounts are fixed, not
settings.

A task without room reads held, with what is short, how much there is (in whole
GB, rounded down), how much it needs and, for the disk, the folder it read. It is
held as a task on a paused computer is: after dependencies and conflicts, before
capacity, taking no slot, and counted as still moving. When the computer is also
paused, the pause is shown. The batch posts no comment, asks no question, keeps
no refusal and uses up no continuation. A stopped run keeps the wait it has
served. Too little room stops no run that is going, no merge, and no fresh
process that replaces a lost one. A change between room and no room counts as a
change of this computer's records, a change of a number alone does not, and the
batch starts the held tasks by itself once there is room. Its log says once that
it holds starts and for lack of what, and once that it starts again. An amount
that cannot be read holds nothing, and the log says once that it could not be
read.

A start a person made by hand that still waits for room holds no driver lock, so
the batch may try to start the same task. That start is refused because it
already waits for room; the batch keeps, posts and asks nothing, and its next
read after the wait ends finds the run live.

### A task whose Issue is marked blocked

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-eligibility.ts contains:if (task.labelHold !== undefined) return { id: task.id, disposition: { kind: 'held', reason: task.labelHold } } -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-controller.ts contains:if (message.includes(TASK_HELD_PHRASE)) return { task: task.id, outcome: 'held_by_label' } -->
A task whose Issue carries the label `vinaya/blocked` is not started and a
stopped run of it is not continued (`task-hold.ts`). It reads held, with the
label as its reason, after dependencies and conflicts and before capacity. It
takes no slot and, with no run of it going and no open pull request, keeps no
conflicting task waiting. The batch posts no comment and asks no question about
it, spends no continuation and does not end because of it. The label comes from
the snapshot's one request, so the batch makes no further request for it and
does not read who set it. A start the label refuses after the task read ready
leaves no dispatch claim and no kept refusal; one refused because the labels
could not be read leaves no claim either. The label stops no run that is going
and no merge: a published task with the label is merged as before. The batch
starts the task by itself at a read after the label is gone; a stopped run of it
is then continued as any stopped run is (below).

### A live run that waits for a person

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-controller.ts contains:const held = state.kind === 'running' ? livePauseForAPerson(root, task.issue) : null -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-controller.ts contains:const disposition = defaultPauseDisposition(issue, root) -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-controller.ts contains:if (held === null || isSelfResumingPauseDetail(held.detail)) return null -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-controller.ts contains:return switched || usageLimitResetFromDetail(held.detail) !== null ? null : held -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-controller.ts contains:if (!isAutomaticRecoveryPause(held.reason) && !isInputChangePause(held.reason)) return held -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-controller.ts contains:return Math.max(held.infrastructureRetries ?? 0, looped, restarts) >= MAX_INFRASTRUCTURE_RETRIES -->
A run that pauses keeps its process, which watches for the answer. The batch
reads such a task as paused, not running, when only a person can end the pause.
The task holds no capacity slot, still blocks its Conflicts-with siblings, and
the table and `batch status` show the pause, its reason and the Principal as the
one who must answer. The batch decides from this host's records alone, with no
code host request, as the run's own watch decides, in this order:

- A recorded resolution of any kind, no pause, or a record that cannot be read
  reads running. The watching run writes the resolution before it goes on, for
  an answer and for its own retry, so the first reading after it reads running.
  The pause record is never cleared, so its presence alone says nothing.
- A rate limit or a code host that did not answer reads running, however often
  it recurs.
- A usage limit reads running when it carries a reset time, or when it names
  another agent than the one the pause records. Otherwise it reads paused.
- An `infrastructure` or `stale_driver` pause, and a changed review input, read
  running inside the retry budget and paused once it is spent. The budget is
  spent when the largest of the pause record's count, the loop state's count and
  the Engine's restarts reaches the bound, or when a count cannot be read.
- Every other pause reads paused.

The batch posts no comment and records no question for such a pause: the run
posted its own when it paused. A task answered after its slot was given away
goes on at once and reads running, so the batch then has one running task more
than its capacity, and starts no other task until the number of running tasks is
below the capacity again.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-eligibility.ts contains:return kind === 'running' || kind === 'stopped' -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-eligibility.ts contains:| { kind: 'stopped'; reason?: string } -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-eligibility.ts contains:if (task.pullRequest === 'open') return { kind: 'running' } -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-eligibility.ts contains:if (task.run.ended && task.pullRequest === 'open') return { kind: 'published' } -->
A task the batch dispatched whose run is unfinished and has no live process
reads stopped. It holds its capacity slot and its conflicts as a running task
does, and it never ends the batch; one whose Issue is marked blocked reads held
instead (below). A pause, a published round, a merge and a
cancel outrank the stopped reading. A stopped run, labelled before or not, is
continued only while no conflicting task is in flight and a slot is free. Until
then it reads waiting on a conflict or on capacity, takes no slot and still
keeps new conflicting tasks waiting; among conflicting stopped runs the lower
task number is continued first.

A task the batch dispatched whose pull request is open, whose Engine run is on
this host and was not cancelled, and whose run has no live process is given to the
merge step as a published task is: it holds no capacity slot, and its open pull
request still blocks its Conflicts-with siblings. It reads stopped only while the
merge step says the run still has work on the pull request (see Merge). A task
with an open pull request and no Engine run on this host reads published, is not
merged and is never started.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-controller.ts contains:const isOpen = (pr: ListedPullRequest): boolean => pr.state === 'OPEN' && pr.isDraft !== true -->
A task whose only open pull request is a draft is still in review, and the batch
reads it as a task with no open pull request: it is not published, it is never
given to the merge step or counted as finished work, and a stopped run of it is
continued as one with no pull request is. It stays in flight through its run
record and its branch on the remote, so no task that conflicts with it starts,
also when its run is on another computer. A pull request the code host does not
call a draft reads open. A conflict with an Issue outside the batch is judged as
above: a draft that closes it keeps it in flight.

Among the tasks that could start, the decision takes ascending task number
until the free capacity is used, and a task that conflicts with one already
taken waits on it. The rest wait for capacity.

## The list across plans

<!-- VINAYA:CLAIM: apps/cli/src/commands/batch.ts contains:if (dryRun && !all) throw new Error('--dry-run works only together with --all.') -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-queue.ts contains:const { snapshot } = await gatherBatchSnapshot(batch, { ...deps.reads, readRun }, true) -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-queue.ts contains:const rows = decideBatch(decided).flatMap((decision): QueueRow[] => { -->
`bun apps/cli/src/index.ts batch run --all --dry-run` lists every open task of
every published plan of the repository: its plan, task number and Issue, whether
it would start now, and when not, why. A plan is published when an open Issue
carries its `vinaya/tranche:<slug>` label. The command starts nothing, merges
nothing, posts nothing and writes no batch record. It takes no plan name;
`--dry-run` works only together with `--all`, and `--capacity` sets the number of
places with the same default and maximum as for one plan.

**Order.** All tasks are decided together by the eligibility decision above,
with each task's Issue number as its id, so the oldest Issue is listed and taken
first. Each task's branch is still named from its own plan and task number.

**Places.** A place is used by every working loop of this repository on this
computer, started by a batch, by hand or for a single Issue: each task folder is
read as a batch reads a run. A loop that waits for a person, and a published one
that waits for its merge, use none. A folder that cannot be read uses a place,
and the list names it.

**Conflicts and dependencies.** A conflict holds a task when either of the two
tasks names it, also across plans. A dependency on a task of another plan holds
until that task is merged. An edge that only a single Issue without a plan
declares is not read.

**Held plans.** A plan whose text does not validate, checked as a batch start
checks it, has none of its tasks start; its findings are listed once under the
table. So is a plan with an edge naming a number that is no Issue: the read is
then made once more without that number. A task of a plan with an unfinished batch on this computer — a batch
record with no completed record, whether its process is alive or not — is held
by that batch. A task marked as blocked and a paused computer read as held, as in
a batch of one plan.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-queue.ts contains:const tasks = await (await source()).listTasks({ state: 'open', omitBody: true }) -->
**Reads.** The state of all listed tasks is one GraphQL request, whatever the
number of plans. The open Issues are listed through the tracker, every page of
them, however many there are; a list or a plan that cannot be read ends the
command with that message and no table. The list does not run the checks a start runs, so a listed
task can still be refused by its own start.

## The batch over every plan

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-record.ts contains:export const EVERY_PLAN_BATCH = 'all-plans' -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-controller.ts contains:if (everyPlan) markStarted(task) -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-controller.ts contains:return everyPlanClaim(deps.runtimeDir, deps.repo, task)?.startedAt !== undefined -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-queue.ts contains:export function createPlanReader( -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/bin/run-lifecycle.ts contains:export function everyPlanBatchHoldsRun( -->
`bun apps/cli/src/index.ts batch run --all --agent <claude|codex>` works through
the open tasks of every published plan. It starts only when a person runs it, and
takes the options of a batch of one plan (`--model`, `--effort`, `--capacity`,
`--background`). It starts the tasks the list across plans names, up to its
number of places, and the next one when a place becomes free. A plan published
while it runs is taken up at its next reading of the code host. It never
completes: with nothing left to start, with a task paused and with a task
cancelled it goes on and waits for more, until a person stops it with
`kill <process id>`.

**Record.** One record per repository on this computer, under the reserved name
`all-plans` in the batches folder, so only one such batch runs. No plan may use
that name: `batch run all-plans` is refused, and a plan published under it starts
nothing and is named. Each task has its Issue number as its id, and carries its
plan's name and task number. The branch, the start, the merge step, the refused
start record and the records on the Log use that pair. The record changes as the
batch reads the plans: a new task is added, and a task whose Issue is closed is
dropped once the batch has no unfinished run of it. A task it started stays until
its pull request is merged. A start with other options than the recorded ones is
refused, as for a batch of one plan.

**Places and waits.** Every working loop of this repository on this computer uses
a place, as in the list across plans. A refused start that waits for a time, a
start a person made that waits for room, a task marked blocked and a plan that
holds its tasks use none, so the next ready task starts. The hold label, a paused
computer, too little room, a refused start, the continuation of a stopped run,
the wait for the code host and the move onto new loop source behave as below; the
replacement process is started with `--all`.

**Merge.** It merges only the tasks it started itself, by the merge step of a
batch of one plan, and only while `factoryMode` is on. One record decides who
merges: its dispatch claim for the task's Issue, marked as started. The claim is
written before the start is asked for, and the mark when the start tool answers
that it started the run. A batch that ended, or whose call failed, before that
answer marks the claim at its next reading only when a start claim of its own
request, not older than the dispatch claim, names a process, and only while the
task has no open pull request. A claim without the mark, as after a refusal or an
answer that the start was already claimed, leaves the merge to the run. The run
asks the same record at each of its merge steps (`loop.md`), so a run started by
hand merges its own pull request whether this batch runs or not, and no pull
request has two owners. Whether a process is alive never decides it.

**Beside a batch of one plan.** A task whose plan has an unfinished batch on this
computer belongs to that batch: this one neither starts nor merges it, and its
claim counts for nothing. While this batch runs, `batch run <tranche>` for a plan
without an unfinished batch of its own starts no second batch: with
`--background` it answers with this batch, and without it the command is refused
and names it. `vinaya build --approve` publishes the plan, does the same and
names this batch, its agent and `vinaya batch status --all`.

**Restart.** A new start of the same command continues it from its record, and
`vinaya task continue` starts it again with `--all`. The command leaves to it
only the runs it claimed with the mark; a cut-off run for which it holds a claim
without the mark is continued as a single run.

**Status.** `bun apps/cli/src/index.ts batch status --all` shows every task it
started that is not merged yet and every open task, with the columns of one plan
and the plan's name before them; `--json` carries the same rows. It needs this
batch's record on the host, and writes and starts nothing.

## Dispatch

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-controller.ts contains:{ decisions } = decideGathered(gathered) -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-controller.ts contains:const forge = await deps.readForge(batch, batch.tasks) -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-controller.ts contains:export const DEFAULT_TICK_INTERVAL_MS = 30_000 -->
The batch process repeats a tick every 30 seconds. A tick that reads the code host
afresh (each task's pull request and whether its developer branch exists on the
remote) and this host's run records asks the eligibility decision which tasks
are ready, and starts each ready task in parallel.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-controller.ts contains:codeHostWait = changed ? interval : Math.min(codeHostWait * 2, ceiling) -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-controller.ts contains:const CODE_HOST_WAIT_CEILING_MS = 300_000 -->
The code host is not read on every tick. This host's run records are local files
and are read every tick interval; the code host is read when its own wait has run
out or when any batch task's run reading changed (a run that started, published
a round, paused or ended). A reading that only aged is no change. The wait starts
at the tick interval and doubles after each code host read whose tick logged the
same summary as the tick before and dispatched nothing, up to five minutes. A
tick whose summary changed, a tick that dispatched a task and a read caused by a
change in a run reading return the wait to the tick interval. The merge step
reads the code host too, so it runs only on ticks that read it.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-controller.ts contains:if (isGitHubRateLimitError(new Error(readFailed))) { -->
A code host read refused for a rate limit makes the run wait until the reset the
refused request's own response reports (its `X-Ratelimit-Reset` header) plus a
few seconds, or five minutes when no reset can be read or the reset has passed,
and then read again. The run writes one line naming the refused read and the
time it reads again. It makes no code host read while it waits, neither exits nor
pauses or cancels a task for the limit, and a refusal after the wait waits again,
with no bound on the number of waits.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-controller.ts contains:states: [OPEN, CLOSED, MERGED], first: 100 -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-controller.ts contains:if (settledOutside.has(issue)) return true -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-controller.ts contains:const CODE_HOST_BUDGET_FLOOR_DIVISOR = 5 -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-controller.ts contains:rateLimit { limit remaining resetAt } -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-controller.ts contains:code host budget low: -->
The snapshot's own request also asks the account's GraphQL budget (`rateLimit`:
the hourly limit, the points left and the reset time), with no request of its
own. When a snapshot reads fewer than one fifth of the limit left, the batch makes
no code host read, start or merge until the reset that snapshot reported plus the
same few seconds of slack the rate-limit wait adds. A change in this host's run
records or an exited run's grace does not bring the next read forward; the stop
signal and the loop source check still run between waits. The batch writes one
line naming the points left, the limit and the time it reads again, and no second
line for the same reset. One fifth (1,000 of 5,000 points) leaves the batch's own
snapshots, which cost a point or a few each, room to run, and leaves the Engine
runs on the same account room to finish their rounds and merges before the hard
limit refuses them, while stopping well before a retry loop spends the rest in
minutes. An answer with no budget, or one whose reset has passed, leaves the
pacing above as it is. The agent a batch or its tasks name changes nothing: the
budget is the code host account's and only the batch reads it.

A snapshot asks the code host once. One GraphQL request carries every task's
pull requests by its branch, in every state, and the state of every task's Issue
and of every Issue outside the batch that a task depends on or conflicts with,
with each outside Issue's closing pull requests, title and labels;
the not-planned, outside-dependency and outside-conflict reads answer from it, and read on their
own only an Issue it does not hold. The branch listing is no GraphQL request.
A pull request read merged and an outside Issue read closed as completed cannot
change back: they are kept for the life of the process and left out of later
requests, so a snapshot with nothing left to ask makes no request. An open
pull request, an open Issue and an Issue closed as not planned are asked about
again on every snapshot.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-controller.ts contains:const task = await (await source()).getTask(String(issue)) -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-controller.ts contains:const taskComments = await fetchTaskComments(task.issue, 'defaultReadRulings', source) -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-controller.ts contains:const comments = await (await source()).listComments(String(issue)) -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-controller.ts contains:const body = (await readTask(issue, source, 1)).body ?? '' -->
What the batch reads beside that request about one task it reads through the
tracker: the single read of an Issue the answer does not hold, the rulings on a
task's Issue, the creation time of one of its comments, and its description. A
read that fails, or that finds no such Issue, is a failed read, never an open
task or an Issue with no ruling. The rulings on a pull request are read from the
code host.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-controller.ts contains:log(`code host read failed: ${readFailed}`) -->
A code host read that fails does not end the batch run. The tick that could not
read decides nothing: it starts no task, merges no pull request and writes no
completion record. The run writes the failed read and its error as one line,
sleeps the tick interval and reads again (a read refused for a rate limit waits
as described above instead). The restart report waits for the
first tick that reads successfully, so it is written once, and a task already
dispatched is not started a second time.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-controller.ts contains:createTaskStartHandler({ -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-controller.ts contains:agent: () => choice.agent, -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-controller.ts contains:const launch = launchFor(choice.launch) -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/start.ts contains:[...lead, ...taskRunArgsFor(target.ref), '--agent', target.agent, ...launchOptionArgs(options)], -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/start.ts contains:return FROM_SOURCE ? { program: 'vinaya', lead: [] } : { program: process.execPath, lead: [cliEntryFor()] } -->
The controller launches nothing itself. It starts a task through the task start
handler, built with the agent and the launch chosen for that task (see Agent and
model per task), so claims, readiness, pause dispositions and liveness checks
stay the one implementation every start shares. The batch never continues a
paused task: the loop resumes a task itself after a ruling. The one exception
is a pause a network outage left behind, which reads as a stopped run (see
Restart).

The task run the start handler launches uses the command line
`VINAYA_TASK_RUN_COMMAND` names. Without it, a batch of an installed package
starts the task with its own installed command line on the runtime it runs on,
whatever `vinaya` the PATH holds, and also when it holds none. A batch run from
Vinaya's own source starts the `vinaya` on the PATH.

### A refused start

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-record.ts contains:return runPath(runtimeDir, scope, { area: 'control', file: `start-refused-${taskId}.json` }) -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-controller.ts contains:if (!mayStart || startIsHeld(task, checkoutDigest)) return null -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-controller.ts contains:defaultBranchRef { name target { ... on Commit { oid } } } -->
A refused start is tried again only after what refused it changes. The batch keeps
one record per task beside its dispatch claim, at `control/start-refused-<task>.json`,
in this host's batch records, so a restarted batch process holds the task the same
way. The record names the class of the refusal, that attempt's own message, when it
was refused, and either the time the task may start again or the inputs read when
it was refused. A tick that reads a task held for a time (a rate limit, an
unreachable code host, a timeout or a thrown start error) ready calls the start
handler zero times for it, makes no code host request beyond the snapshot's own,
and reports no dispatch outcome for it, so a tick whose only start was held counts
as dispatching nothing and the code host wait grows as it does when nothing
changes. A task held for a change reads paused instead and starts nothing; the
batch's summary changes once, when it first reads paused, and the wait grows
from then on as it does for any unchanged read. A start
that succeeds removes the record, and so does a task that is merged, cancelled,
published, paused by a loop or running with a run. A task that reads running
only by a launched process or a start claim keeps it.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-controller.ts contains:async function readEndedLaunch( -->
In short, a start that ends after it was answered as started is a refused start too.
A start still preparing after the confirm wait is answered as started. The batch
keeps, beside its own dispatch claim of the task, the process that start launched
and where its part of the error file begins. Before it starts the task again, and
once that process is gone, the batch reads that part. A text there, with no run of
the task, is a refused start: the same record, sorting, comment, question and wait
as a returned refusal. No text is handled as if nothing was kept, and so is a run
that began and then stopped. Such a start removes no record and answers no
question; both wait until the task has a run. A later end with the same output
keeps the comment and the question already made.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-controller.ts contains:export const MAX_CONTINUATIONS = 3 -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-record.ts contains:return runPath(runtimeDir, scope, { area: 'control', file: `continuations-${taskId}.json` }) -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-controller.ts contains:if (refusal.issueOnly) return issueChanged -->
A task whose run ended with no live process three times after the batch started
it again takes the same held refusal on the next such end, so a person sees it:
the status shows it paused for the Principal with its reason, one comment is on
the task's Issue and one question is recorded. The count of starts is kept in
`control/continuations-<task>.json`, beside the dispatch claim, so a restarted
batch process keeps it. This hold is released only by a change of the task's
Issue, or by a live run of the task that a person started; a new commit on the
default branch or a change of the checkout releases nothing, and the comment says
so. A release sets the count to zero. A start the handler refuses is held as any
refused start and is not counted.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-controller.ts contains:if (!startRefusalInputsChanged(refusal, refusal.inputs, current)) { -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-controller.ts contains:const commentPending = refusal.commentUrl !== undefined && refusal.commentCreatedAt === undefined -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-controller.ts contains:const url = await deps.postIssueComment(task.issue, pauseMarker('escalation'), body) -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-controller.ts contains:postIssueComment: (issue, marker, body) => postTaskComment(String(issue), marker, body, tracker), -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-controller.ts contains:why: 'start_refused', -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-controller.ts contains:return taken.has(id) ? null : startOrReadEnded(task, disposition, checkoutDigest, quiet) -->
A refusal that needs a change is also a pause a person sees, from the tick that
records it. The snapshot reads the record and, while none of its inputs changed,
gives the task a pause with the reason `escalation`, the refusal's message as one
sanitized line, and the Principal as the one who must act, marked as a held start
refusal. `vinaya batch status` shows it in its table and its JSON rows as it shows
a loop's pause. A rate limit, an unreachable code host, a timeout and a thrown
start error show no pause: they wait for a time, not for a person. The batch does
not end on a held start refusal. It goes on starting, merging and completing its
other tasks, and while only such pauses are left it keeps reading, so it starts
the task on the first tick that reads a changed input. A loop's own pause ends
the batch only when no live process holds its run (see the end of the batch
below).

The batch tells a person once per refusal. It uses the tracker to post one comment on the task's
Issue carrying the marker a loop's `escalation` pause posts, naming the refusal
and saying the batch starts the task again by itself once the Issue, the default
branch or the main checkout changes, and it records one question to a person in
the Log, of kind `authority`, why `start_refused`, decision `fix`, keyed by the
batch, the task and the refusal's fingerprint. What was done is kept in the
refusal record, so a later tick or a restarted process repeats nothing: a refusal
read again with the same message keeps its comment and its question. A comment
that fails to post, or whose creation time cannot be read, is one log line and is
tried again on a later tick; the batch keeps running. The comment moves the
Issue's update time, so right after it is posted the batch reads that comment's
creation time once from the tracker and keeps it in the record. The
Issue counts as changed only when its update time is later than both the one read
at the refusal and that creation time; until the creation time is read, the
Issue's update time counts for nothing, while the default branch and the checkout
still do. When a later start of the task leads to a run, the batch records the
question's answer `started` and the task no longer reads paused. The same holds
for a batch on Claude Code and one on Codex.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-controller.ts contains:if (source === 'thrown') return 'backoff' -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-controller.ts contains:if (kind === 'timeout' || isGitHubConnectionFailure(new Error(message))) return 'backoff' -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-controller.ts contains:export const START_BACKOFF_FIRST_MS = 60_000 -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-controller.ts contains:export const START_BACKOFF_CEILING_MS = 900_000 -->
Each refused start is sorted by where it came from and that one attempt's own text
and kind, never by the agent, so a batch on Claude Code and one on Codex hold the
same way. A launch that exited reports only the error output that launch wrote,
not the output of earlier launches of the same request.

- A code host rate limit waits until the reset the code host reports, or five
  minutes when no reset can be read.
- A failure to reach the code host, a refusal of the `timeout` kind and an error
  the start handler call threw wait one minute, doubling with each consecutive
  such refusal, up to fifteen minutes.
- Every other refusal needs a change: an Issue the write gate or its premises
  refuse, a stale review record, uncommitted tracked changes in the main checkout,
  a model the Issue names that the launch chooser refuses, and a launch that
  exited for any other cause. The task starts again, once, on the first tick that
  reads a change in any of three inputs: the task Issue's update time (a change
  only when later), the default branch's commit, or a digest of
  `git status --porcelain --untracked-files=all` in the main checkout, which
  covers untracked files, so a removed untracked file releases the task as an
  undone tracked change does. The first two come from the snapshot's one request,
  which asks each Issue's update time and the default branch's commit.

When a launch that exited wrote a line starting with `run-engine: `, the runner's
own stop line, that line is the refusal the batch keeps, posts in its comment
and compares with the next one; the sorting above still reads the launch's whole
output. A start on an Engine source checkout that is not clean ends on that line
before the run holds the task's driver reservation, so the comment names the file
that is not clean, and a later refusal for the same file adds no second comment
and no second question.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-controller.ts contains:await keepStartRefusal(task, classifyStartRefusal(source, category, message), keptRefusal(message)) -->
With no stop line, a launch's output that names an error is a program that
crashed, and it prints lines of its source before the error. The batch keeps,
posts and compares the text before the output, which names the task and says
when its start ended, and then the error: the last line that begins with
`error:` or with an error class's name and a colon, such as `TypeError:`, and
what the runtime prints below it up to the first stack frame or its version
line, so a message of several lines stays whole. It drops the source lines and
the stack; the sorting and the batch's log still read the whole output. Two
crashes are one refusal when this kept text is the same. A message with no stop
line and no error line is kept whole.

### Agent and model per task

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-controller.ts contains:const choice = await deps.chooseLaunch?.(task) -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-controller.ts contains:const model = header.model ?? (header.agent === batch.agent ? batch.model : classModel(header.agent)) -->
A task Issue may name an agent and a model in its header. The batch reads the
Issue's description once, through the tracker, when it first starts the task, and chooses:

- A task whose Issue names no agent starts exactly as the batch was recorded: the
  batch's agent, model and effort.
- A task whose Issue names an agent starts on that agent, with the model the
  Issue names.
- When the Issue names an agent but no model, the task runs on the batch's model
  if that agent is the batch's agent. On the other agent it runs on the model
  the Issue's suggested agent class maps to for that agent, or, when the class
  maps to none, on that agent's own configured default. The batch's model never
  reaches the other agent.
- Effort is always the batch's.

A restarted batch adopts a task that has already run without reading its Issue
again. The chosen agent and model are written into the task's dispatch claim, and
the driver log's dispatch line names them (`dispatch 3: started on codex (model
default)`). A claim written before this choice existed names neither, and its
task reads as the batch's own.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-controller.ts contains:recordDispatchClaim(deps.runtimeDir, deps.repo, batch, task, undefined, choice) -->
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
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-controller.ts contains:const moves = ['ready', 'held', 'running', 'stopped', 'published'] -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-controller.ts contains:if (decisions.some(({ disposition }) => disposition.kind === 'paused' && disposition.startRefused)) return null -->
The batch ends when no task is ready, held, running, stopped, published, paused on a held start
refusal or paused while a live run holds the pause. It exits 0 when
every task is merged, 3 when any task is paused (a task waiting behind a paused
sibling counts), and 4 when none is paused and any is cancelled. A batch that
cannot move for any other reason exits 1 and names the tasks it is stuck on.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-controller.ts contains:if (decisions.some(({ disposition }) => disposition.kind === 'paused' && disposition.driverLive)) return null -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-controller.ts contains:for (const { id, disposition } of busy ? [] : decisions) { -->
It does not end while a live run holds a pause that only a person can end. A
batch with nothing left to do but wait for such a run waits for the answer: it
writes one line for each pause, naming the task and who must answer, and goes on
by itself after it, merging the answered task and starting what waited on it. A
second pause of the same task is a new line. A process that takes the batch over
on new loop source starts with an empty memory and may write the line once more.
A paused task whose run no live process holds ends the batch with exit code 3
when nothing else can move.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-controller.ts contains:export const EXITED_GRACE_MS = 10 * 60 * 1000 -->
A task whose run reads as exited on this host does not end the batch at once: a
run restarted in place, as when it widens its Surface, shows no live driver for a
while. From the first such reading the batch keeps reading this host's run
records on its tick for a grace of ten minutes and writes one line saying it
waits for a driver and until when. When the record shows a live driver again
within the grace, the batch reads the task as running, writes one line saying the
run is live again and goes on. When the grace runs out and the task still reads as
exited, the batch ends as for any paused task, with exit 3. A task that recovers
and exits again starts a new grace. A pause for any other reason, of a run that
no live process holds, ends the batch at once when nothing else can move. The
batch only reads: it never starts or resumes the exited run.

## Merge

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-controller.ts contains:if (disposition.kind !== 'published' || !task || !pullRequest || !mayMerge(task)) continue -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-controller.ts contains:const pullRequest = publishedPullRequest(gathered, id) -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-merge.ts contains:export function decideMerge(read: MergeInput): MergeDecision { -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-controller.ts contains:if (run?.publishedRound == null && run?.ended !== true) return undefined -->
Each tick, before it dispatches, takes every task that reads published and has an
open pull request, and asks the merge step about it. Such a task has a published
round on this host, or its run ended on this host with no live process while its
pull request is open. A task in a Developer or review round reads running and a
task with a pause reads paused, so neither is merged. A task with an open pull
request and no Engine run on this host is not asked about.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-merge.ts contains:export function runWorkOf( -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-merge.ts contains:const work = runWorkOf(input) -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-merge.ts contains:run.path === BODY_CHECKS_WORKFLOW_PATH -->
When the merge step answers that it waits, it also says what a run still has to
do on the pull request, judged from the same reading as the merge conditions and
never from a second one: work left, naming it; nothing left, because a run would
only wait; or that it cannot tell yet. In this order: a reading that does not
describe the published head says it cannot tell. A review of the head that is not
finished, which is the review gate, the code review or the security review not
settled for the head, is work left, also while checks run. A send-back ruling
with no answer is work left. A pull request conflicting with the default branch
is work left. Red checks are work left: every run on the head has completed and
one failed, as the runner's own watch reads it. A check of the body-checks
workflow never counts, and a check the merge tolerates is not red. Checks still
running, a pending required commit status or workflow run, and a head red only on
its body checks leave nothing. A ruling newer than the approvals, a mergeability
the code host has not settled, and a workflow run list that could not be read say
it cannot tell yet.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-merge.ts contains:if (reading.head !== publishedHead) { -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-merge.ts contains:(reading.mergeState !== 'CLEAN' && reading.mergeState !== 'UNSTABLE') -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-merge.ts contains:blockers.push(...mergeChecksBlockers(reading.checks, reading.workflowRuns, publishedHead, ambiguousChecks)) -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-merge.ts contains:isRequired(pullRequestNumber: $pr) -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-merge.ts contains:blockers.push(...requiredCheckBlockers(input)) -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-merge.ts contains:if (reading.facts.codeReview !== 'APPROVE') { -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-merge.ts contains:if (reading.facts.security !== 'PASS') -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-merge.ts contains:if (reading.unconsumedSendBack) blockers.push( -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-merge.ts contains:if (reading.rulingAfterPublication) blockers.push( -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-merge.ts contains:if (reading.isDraft === true) blockers.push( -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-merge.ts contains:function awaitsNewRun( -->
A draft pull request is never merged, also when the merge step is handed one.
A check skipped while the pull request was a draft has not passed, required or
not: the step waits for its new run and names it, and that wait is not work left
for the task's run. The moment of the change to ready comes from the pull
request's timeline, asked in the same query as the checks; a timeline that
cannot be read waits for the next tick. The comparison is the one the driver
makes, and a skipped check of a workflow that neither starts on the change to
ready, nor reads the draft flag, nor calls a reusable workflow reads as it does
on a pull request that was never a draft (see "The draft beside
the reviewers" in the loop document).

The merge conditions are all required at once. The head the pull request
reports equals the head the run published, which is the tip of the task's
branch read from the remote, because the pull request view can lag a push. The
code host reports the pull request mergeable and either clean or unstable; a
state of unknown is read again on the next tick and never taken as clean, and
any other state waits. The checks are judged by whether the code host requires
each for this pull request, read in one paginated query of the pull request's
checks and commit statuses. Every required check and commit status has
completed passing on the head. Where at least one check or commit status on the
head is required, a check that is not required may be not passing
only while it is queued or in progress, or when it was cancelled before any of
its steps ran; one that failed, timed out, needed an action or was cancelled
after a step ran blocks. There a commit status that is not required never blocks;
one that is failing or in error lets the merge go ahead and is named as a
warning in the line written for that merge step, whether the step merged, was
ready to merge or waited for another reason. A required commit status that is
not success blocks. When the default branch's configuration names a required
check, with `prePush.requiredCi` or `prePush.readyTests`, that check must also
have completed with success on the published head, whether or not the code host
requires it. It is matched by its name and by the check suite of the newest run
of the named workflow on that head, and it does not count while that run has not
completed. A check that is missing, queued, running, skipped, neutral,
cancelled or failed keeps the pull request waiting, and the reason names the
check and its state. A missing check is not by itself work for the task's run.
Factory mode and the named check come from one read of the configuration; when
it cannot be read, is not readable as JSON, does not satisfy the schema, or
names two different checks, nothing merges and nothing reads ready to merge. With no check
named, nothing extra is asked. The batch's status view and a run started alone
apply the same rule, and with factory mode off no pull request reads ready to
merge while the check does not count. The Principal's test plan wait check is judged like any
other, so its open hold blocks. A failed workflow run of the head blocks,
unless it has at least one check on the head and every one of that run's checks
that is not passing is tolerated; the run is matched to its checks by check
suite, never by name. A checks read or a workflow run read that cannot be made
or parsed is read again on the next tick. The review gate is green. The newest code review approves and the newest
security review passes that same head. A verdict counts for the head by the review
gate's own binding: its judged head is the head, or the judged head and the head
carry the same own patch against the pull request's base branch, as when the head
only merges the default branch into the task. A verdict on any other head counts
for nothing, and so does one whose own patch cannot be read for either head. No send-back is waiting to be consumed, and no Principal ruling was posted after the newest approval, except a ruling of kind `rerun`, `continue` or `answer`, which only resumes or answers the run and never holds a merge; every other kind, and an untyped or malformed ruling marker, does.

The merge also waits for every check and commit status the pull request's base
branch requires, reported or not. The step reads their names from the branch's
rulesets and its classic protection, as "What the base branch requires is read
by name" in the loop document says. While a listed name has no check run and no
commit status on the head, and while the list cannot be read, nothing merges and
nothing reads ready to merge, whatever merge state the code host reports, and
the reason names the missing check or why the list could not be read. A missing
check is a wait, never work for the task's run, and counts as unfinished. It
does not stop the rerun of a cancelled workflow below, which is often what
creates it and merges nothing. A base branch that requires nothing, or a plan
that cannot require anything, changes nothing here.
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-merge.ts contains:blockers.push(...branchCheckBlockers(input)) -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-merge.ts contains:branchChecks: { names: [] } -->

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-merge.ts contains:return ![...runs, ...untold, ...statuses].some((item) => item.required) -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-merge.ts contains:const LATE_CHECK_WAIT_MS = 2 * 60_000 -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-merge.ts contains:held.config?.prePush?.advisoryWorkflows -->
In a repository without a branch rule no check is required, and the step judges
everything reported on the head. This holds when the code host marks no check
run and no commit status of the head as required. The step then merges only
once the newest check run of every name, every commit status and the newest run
of every workflow on the head have finished and passed; a skipped or neutral
result counts as passed. The newest workflow runs are judged because a job that
waits for another job has no check run yet. Vinaya's own review and body-check
workflows are judged by their checks. Each one that has not passed holds the
merge and is named, and a failing commit status is then no warning. The step
also waits until two minutes have passed since the newest workflow run on the
head was created, so that a check that reports late is seen; a creation time
that cannot be read is a wait. After that it waits for nothing that was never
reported. What is unfinished in a workflow that the default branch's
configuration lists in `prePush.advisoryWorkflows` is not waited for. None of
these reasons is work left for the task's run. As soon as one check or status
on the head is required, none of this applies. A name on the base branch's list
that has not reported is waited for in either case.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-merge.ts contains:function blockedReasons( -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-merge.ts contains:if (reasons.length === 0 && blockers.length === 1) -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-merge.ts contains:Number(other.id) > Number(run.id) && sameWorkflow(run, other) -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-merge.ts contains:if (mergeConditions(passing).length !== 1) continue -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-merge.ts contains:knownAttempt && attempt < 3 && settled -->
The code host can report an approved pull request as mergeable and blocked
even after an older run of a required check has passed on the published head.
The merge judgement uses the most recent start of each check name. Within one
check suite, a result that another run of the same check provably started after
never counts. To explain
the host's block, the step looks first for non-passing required checks in the
highest-id run of each workflow on that head. It uses the current result for
each check in a suite and can match a run by workflow ID when its path is missing.
When a start time is missing or equal and the results that may be current
differ, the step names none of them as the cause and says that the current result
could not be determined; it also starts no run. That is about the highest-id run
of a workflow. In the suite of a run that a higher-id run replaced, such a result
says nothing about the check: it holds back neither the merge nor the restart,
and it is not named.
When none of those checks explains
the block, it looks for non-passing required checks in other check suites.
The reason names each check, its state and its workflow run when known, even
when other conditions also block the merge. If the host's merge state is the
only blocker and no check explains it, the reason directs a person to the
repository's rules.

With factory mode on and this computer unpaused, the step can start a
cancelled run again. The run must be the highest-id run of its workflow file
on the published head, have a cancelled required check, and have made fewer
than three attempts according to the code host. Every run of that workflow
on the head must have finished, and the step must be able to identify the
workflow of any run that could belong to it. A failed required check in another
workflow's highest-id run also blocks recovery, even if a later-starting older
run passed or the newest workflow failed before creating its required job.
A required job that the cancellation kept the cancelled run itself from
creating does not block recovery.
The step checks whether passing the cancelled
run, its cancelled checks and its review gate if it owns that cancelled check
would leave only the code host's merge state holding the pull request. It
requests one whole workflow rerun per step at most. Before the request it reads
the pull request and its head again, confirms factory mode, and reads the workflow
list after those forge reads to confirm the same eligible run. It checks the host
pause immediately before the request. The step says whether the request was accepted
or refused. The pull request still waits for a new
reading that meets the merge conditions. A failed workflow run is left to a
person. If the cancelled run has used all three attempts and still explains
the block, the usual merge-wait notice names it.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-merge.ts contains:const OPERATIONAL_RULING_KINDS: readonly string[] = ['rerun', 'continue', 'answer'] -->

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-merge.ts contains:'--squash', '--match-head-commit', head], -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-merge.ts contains:deps.recordWrite({ action: 'pr merge', -->
The merge is a squash merge that names the published head, so the code host
refuses a head that moved after the read. Reading a head and then merging is
not one step, since the head can move between the two, so the code host's own
comparison of the head is the last guard. Each merge the batch makes is
recorded as a forge write. After a merge the same tick reads the pull request
again and starts the dependent tasks that became ready (see Continuation).

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/integration/config/vinaya-config-section.ts contains:return config?.factoryMode === true -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-merge.ts contains:const setting = readSetting(held.config, personalFolder) -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-merge.ts contains:return { kind: input.factoryMode ? 'merge' : 'ready_to_merge', head: input.publishedHead, ...carried } -->
Factory mode is the repository configuration key `factoryMode`, off when
absent. It is read from the default branch's configuration only, as the
Principal list is, so a pull request cannot turn it on for itself. With it off,
a task that meets every merge condition is shown as ready to merge and the batch
merges nothing; it continues once a later tick reads the pull request merged by
a person.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/integration/config/compose.ts contains:return withPersonalStop('factoryMode', sectionResolveFactoryMode(config), config, folder) -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-merge.ts contains:return `${hold}, waiting for a person to merge` -->
A developer can stop this on their own computer: `factoryMode: false` in
`vinaya.config.local.json`, at the primary checkout's root, keeps a batch or a
run started there from merging. The pull request reads ready to merge, and the
batch status, the batch's log line and a lone run's driver log say that the
personal file holds it. As with factory mode off, no cancelled workflow is
started again and no comment tells anybody. The file is read again at each
step, so adding the line holds a batch that is already running, and removing it
lets a later step merge. `true` changes nothing, and one line says a personal
file can only add a stop. When the team's `hardSettings` names `factoryMode`,
the team's value counts and one line says so. The list is taken from the same
read of the default branch as factory mode. A file that cannot be read, is no
valid JSON, is a link or is tracked by git counts as the stop, with its reason,
unless the setting is locked. A batch on a server reads the server's own file:
a file on your computer does not reach it. It stops no merge a person makes on
the code host.

With factory mode on, a pull request that touches a part listed in the default
branch's `riskyChanges` reads ready to merge once every other condition holds.
The status and batch log name each touched part, a changed file and the person
asked to merge. A moved file counts at both paths, and a deleted file counts at
its old path. A change to `vinaya.config.json` waits for the people on the list
whenever it has entries. If the changed files of the published head cannot be
read, the merge waits and the next tick tries again. Unrelated tasks continue,
and dependent tasks can start once the batch reads the pull request as merged.
A listed path is a file, a folder or a pattern with `*` and `**`. A path that
names or matches a folder covers everything in it, with or without a slash at
the end.

Right before a merge, with factory mode on, Vinaya reads again what it decided
on. While the list holds an entry, the default branch's `vinaya.config.json`
must be the one the list was read from, and the pull request's base branch and
that branch's newest commit must be the ones the changed files were compared
against. If one of them differs or cannot be read, the merge waits and the next
tick inspects the pull request again. When the list was empty, the merge waits
only if the configuration has changed and now lists a part. The same holds
before a comment says that Vinaya merges by itself. GitHub's merge call still
checks the published head only. A short window remains after the last read in
which someone with permission to edit the repository's pull requests can change
the base before GitHub merges.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-merge.ts contains:if (input.isReleasePr) -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-merge.ts contains:branch === CHANGESET_RELEASE_BRANCH && -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-merge.ts contains:const pause = deps.hostPause?.() ?? null -->
While this computer is paused nothing is merged. The merge step reads the pause
after it has read the pull request, right before the merge call, and answers
that the pull request is not mergeable yet, with the pause as the reason. The
first tick after the lift merges it, unless it touches a listed part: that one
still waits for a person.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-merge.ts contains:notice: createMergeWaitNotice(defaultMergeWaitNoticeDeps(repo)) -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/merge-wait-notice.ts contains:export const MERGE_WAIT_LIMIT_MS = 5 * 60_000 -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/merge-wait-notice.ts contains:export const MERGE_WAIT_UNFINISHED_LIMIT_MS = 60 * 60_000 -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/merge-wait-notice.ts contains:export const MERGE_WAIT_MAX_COUNTED_GAP_MS = 6 * 60_000 -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/merge-wait-notice.ts contains:export const MERGE_WAIT_LONG_GAP_MS = 2 * 60_000 -->
An approved change that does not merge is told to a person. With factory mode
on, when both reviews and the review gate approve the published head, the run has
no work of its own left, and the same reasons have stood at that head for five
minutes, the merge step posts one comment on the pull request. A cancelled
required workflow that explains the block can also qualify through the rerun
judgement above. The comment names the
reasons and says that the loop keeps trying and merges by itself once they are
gone. A listed change gets a request to merge as soon as it reads ready. When
another wait calls for a comment first, the request names that wait too. Each
person is mentioned once per published head, and a restarted process looks for
the existing request. The request names up to ten files and asks no question
in the Log. A merge call the code host refuses is such a reason. The reasons are
posted redacted, each as one line that reads as no control marker, verdict or
mention, and each call to the code host for the comment has a time bound. A
reading that is not settled, such as an unknown mergeability, neither answers the
question nor starts the time again, unless such readings last five minutes. While a check or a
workflow run on the head has not finished (or, where no check is required, a
commit status is pending, with an advisory workflow's unfinished work left
out), or a required check has not reported,
the time is sixty minutes. The time is counted over the readings: a gap of up to
six minutes between two counts in full, since a quiet batch waits up to five
minutes between its readings, and a longer one, as after a computer slept, counts
as two minutes. The comment comes with the first reading past the time, so in a
quiet batch up to one such wait later. Another reason or another head
starts it again. With the comment one question to a person, of kind
`authority`, is recorded in the Log under the task's Issue. When the reasons
change or are gone, or the step merges, the process that asked records the
answer. The same reasons at the same head get no second comment and no second
question: a restarted process finds its own comment and posts nothing, and one
that cannot read the comments posts nothing on that tick. Nothing is posted or
recorded, and the time does not count on, while factory mode is off, this
computer is paused or the pull request cannot be read. The cancelled-workflow
case still requires both reviewers' approvals on the published head. A
comment, a question or an answer that cannot be written never changes what the
step answers. A process that has ended, or a pull request a person merged or
closed by hand, leaves the question unanswered, since the merge step does not run
on it again.

The changesets release pull request is never merged by the batch: it is
recognised by its branch and its author, the author resolved from the default
branch's configuration.

## Continuation

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-controller.ts contains:if (merges.some(({ outcome }) => outcome.kind === 'merged' || outcome.kind === 'refused')) { -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-controller.ts contains:dispatched.push(...(await dispatchReady(decisions, dispatched, gathered))) -->
A merge call can fail after its request was sent, so a tick that attempted a
merge, whether the call reported merged or refused, takes a fresh snapshot
afterwards and starts the tasks that read ready in it, within capacity. Only
that reading releases a dependant: the outcome of the call itself never does,
and a task already started in the tick is not started again. A pull request
merged by a person needs no second step, because the tick's own snapshot reads
it merged.

## Completion

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-controller.ts contains:decisions.every(({ disposition }) => disposition.kind === 'merged' || disposition.kind === 'cancelled') -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-controller.ts contains:return view.state === 'CLOSED' && view.stateReason === 'NOT_PLANNED' -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-record.ts contains:export const CANCEL_CAUSES = ['pause_resolved_as_cancel', 'issue_closed_as_not_planned'] as const -->
The batch is completed only when every task's pull request reads merged on the
code host or the task is cancelled. A task is cancelled when its pause was
resolved as cancel or its Issue was closed as not planned; the completed record
names which. A published task, a task ready to merge, a paused task (a held start
refusal included) and an Issue closed as completed with no merged pull request
never count as done.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-record.ts contains:return runPath(runtimeDir, scope, { area: 'task', file: 'completed.json' }) -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-record.ts contains:wallTimeMs: Math.max(0, completedAt.getTime() - Date.parse(batch.createdAt)), -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-controller.ts contains:return onIssue + newestPrincipalRulingOrdinal(pullComments, principals, pullRequest) -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-controller.ts contains:const done = everyPlan ? null : readBatchCompletion(deps.runtimeDir, scope) -->
The completed record is `completed.json` beside the batch record, written once:
a later write returns the record already there. It holds each task's outcome
(merged with its pull request number, or cancelled with its cause), the number
of Principal rulings each task received, and the batch's wall time from the
creation of the batch record to its completion. The ruling count is the newest
Principal ruling ordinal on the task's Issue plus the newest on its merged pull
request. When the record cannot be written the tick retries on the next one. A
tick that finds the record starts nothing and reads nothing from the code host,
and the process exits 0 when every task merged and 4 when any was cancelled.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-controller.ts contains:const finalTable = -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-controller.ts contains:: completed.tasks.map((task) => `${task.id}: ${describeCompletedOutcome(task)}`) -->
Before the `batch completed in` line the run writes the table of the tick that
completed the batch, one line per task from that tick's own read, then the merge
line of each merge it made on that tick and its dispatch lines, whether or not
the table changed since the last one written. A start that finds the completed
record has no read, so it writes one line per task from the record's outcomes
(`merged`, or `cancelled` with its cause). A tick that does not complete the
batch writes as before.

## Restart

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-start.ts contains:if (existing) return correctedRecord(existing, deps) -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-record.ts contains:`Cannot read the batch record at ${path}: -->
Starting `batch run` for a tranche whose batch record is live continues that
batch. A record that does not parse refuses the start with the record's path,
and nothing is read from the code host and nothing is started.

Stopping the first process with `kill <process id>` ends the batch, also after
it moved onto new loop source, and leaves its task runs running; the next start of
the same batch is accepted and adopts them. Killing the first process with
SIGKILL ends only the first process: the current process goes on, becomes the
first process at its next move, and keeps the source copy it runs from until it
ends. A reboot ends the batch process:
a person runs `vinaya task continue` (`loop.md`), or starts `batch run` again, with `--background` to run it detached once more.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/task-continue.ts contains:const handle = await deps.startBatch(found.scope, foregroundArgv(record)) -->
`vinaya task continue` finds the batch by its process record, left with no live
process, and starts it in the background with every option its record holds:
tranche, agent, model, effort and capacity. The batch then continues its own
tasks as described here, so the command starts none of the runs its dispatch
claims name. A batch a person ended with `kill` can look the same as one a
reboot ended: `vinaya task continue --list` shows what would be started first.

A batch start that is not a move onto new source removes each batch source copy
in the temporary folder that no running process names in its command line and
that is more than one hour old, after it took the process record. The names are
matched against the full command lines of all running processes, because the
temporary folder has two spellings on macOS. A symbolic link, a folder of
another user and any other folder stay, and when the running processes cannot be
read nothing is removed. The age protects a copy another batch is still
installing, which no command line names yet. A copy that cannot be removed is
one log line and never ends the start.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-controller.ts contains:export async function reconcileRun( -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-controller.ts contains:const found = await reconcileRun(own.task, own.batch, deps, dispatchedHere) -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-controller.ts contains:if (launched(task, batch)) return { run: live, found: 'its launched process is alive' } -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-controller.ts contains:if (inFlight(task)) return { run: { ...live, driverLive: false, stopped: true }, found: STOPPED_FOUND } -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-controller.ts contains:export const STOPPED_WAIT_MS = 10 * 60 * 1000 -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-controller.ts contains:const stoppedDue = () => -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-controller.ts contains:return named && claimLaunchIsAlive(record, isDriverPidAlive, getProcessSnapshot) -->
The first tick reads every task from the code host and this host's run records
before it dispatches or merges anything. For a task an earlier dispatch of this
batch claimed, a missing driver lock never reads as a dead run: the task reads
running while a process one of its start claims launched is alive by the
claim's own identity check, whatever the claim's age, while its driver lock or a
recorded background controller names a live process. A start claim within its
confirm window and a live driver already read running. When its Engine run is
unfinished and none of those is alive, the task reads stopped, never running.

A pause is read as a stopped run, and continued by the stopped run rule (ten
minutes of the batch's own waiting, at most three starts, then a hold a person
sees), only when all of these hold: this batch dispatched the task, the pause
reason is `infrastructure`, the pause is resolved as resume or still resumes by
itself, and no driver and no process one of its start claims launched is alive.
This is how a network outage that ended a run reads. A usage-limit pause that is
not resolved is left out, as is every other pause: any other reason, `stale_driver`
included, whatever its disposition; an infrastructure pause that waits for a
ruling, has a ruling, is resolved as cancel or cannot be read; and any pause of
a task this batch did not dispatch. Those read paused, as before. The reading
that replaces the pause keeps its driver start time and pause time, and its
found line says the run has no live process. The same reading holds for Claude
Code and Codex runs.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-controller.ts contains:function resumesWithoutPerson(run: BatchRunReading): boolean { -->

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/process-start.ts contains:export const PROCESS_START_MARGIN_MS = 5 * 60 * 1000 -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/process-start.ts contains:LC_ALL: 'C' -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-controller.ts contains:export function driverLockHoldsLiveDriver( -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-controller.ts contains:if (continuation && (await removeReusedDriverLock(task)) === 'replaced') -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-run.ts contains:.releaseEngineReservation( -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/task-run-background.ts contains:if ((deps.startedAfterRecord ?? processStartedAfterRecord)(controller.run.pid, controller.run.startedAt)) return null -->
A process counts as live for a run only when its process id answers and the
process is the one that wrote the record: after a power loss or a reboot a
process id is given out again, and a process that started more than five
minutes after the driver lock or the recorded controller was written is
another program's. The start time is read from `ps` with a fixed time zone and
locale and compared as an instant, so a change of time zone, a clock
corrected by up to five minutes, or a start time that cannot be read never
reads a live driver as gone. A process id that is dead, or alive and older
than its record, reads as before. The same reading holds for Claude Code and
Codex runs. Before a stopped task is started again, the batch removes a driver
lock whose process id another program holds, under the dispatch lock and
after the second reading, only when the lock still names the same process id
and token; a lock a new driver wrote in between holds the task and nothing
starts. No other process is signalled.

The batch waits for a stopped task: it adds up the waits its own loop makes, never
clock time, so a computer asleep for a night counts for nothing. After ten
minutes of that waiting, with no live process of the run seen, it starts the task
again through its normal start, once, under the dispatch lock, reading the
liveness records again there. A live driver, recorded controller or launched
process found then refuses the start, and a run that shows one earlier reads
running again and starts nothing. The end of the ten minutes brings the next
read of the code host forward. The count of waits starts again when the batch
process is replaced; the count of starts does not (see A refused start).

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-controller.ts contains:const continuesEnded = -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-controller.ts contains:if (stoppedNow.has(id) || holding.has(id) || entry.roomHeld) continue -->
A task whose pull request is open and whose run ended with no live process is
merged or continued through the same path. If the merge step finds every merge
condition holding, the batch merges it and starts no run, or reads it ready to
merge with factory mode off. If it says the run has work left, the task reads
stopped with that work as its reason, and after ten minutes of the batch's own
waiting the batch starts it once through its normal start, which continues the run
on the same pull request, with the same second reading under the dispatch lock and
the same limit of three starts, counted together with the starts of the task
without a pull request. If it says nothing is left, or it cannot tell yet, nothing
is started: nothing is left resets the wait, and an answer that cannot tell yet
neither begins nor resets it. A run that ended while it answered red checks that
have turned green since leaves an approved green head, which the batch merges. A
task with an open pull request is never started directly: only this continuation
passes an open pull request.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-controller.ts contains:if (!forgeJustRead && readDispatchClaim(deps.runtimeDir, scope, task.id) !== null) { -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-controller.ts contains:for (const [id, found] of reconciled) log(`restart: task ${id} was dispatched earlier; ${found}`) -->
A task whose pull request is open reads published and is started only by the
continuation above. A dispatch asked for directly reads the code host again for a
task already claimed and starts nothing when its pull request is open or merged. The first
tick logs what it found for each task already dispatched. A batch that stopped
after a merge and before the next dispatch starts each newly ready task once on
restart, because the tick's own snapshot reads the merge and a repeated start
of a claimed task answers from its claim (see Dispatch).

## Moving onto new loop source

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-controller.ts contains:// The source is checked only here, where the loop waits for its next tick: never inside a tick or a dispatch. -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-controller.ts contains:`loop source changed from ${running} to ${prepared.revision}; handing the batch to a process on the new source` -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-run.ts contains:currentTip: () => currentEngineSource(origin()), -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-run.ts contains:if (root === undefined) return undefined -->
Only a batch run from Vinaya's own source moves. A batch of an installed
package has no loop source: it reads no folder around the package as a source
checkout, hands the batch to no other process and writes no line about its
source. The rest of this section is about a batch run from source.

Between two ticks, never while a tick or a dispatch is in progress, the batch
compares the default branch's tip on the remote, read as the task driver reads
it, with the source revision it runs on. When they differ it writes one line
naming both revisions, prepares a private checkout of the new tip with its
dependencies installed, and starts `batch run` from that checkout with the
same tranche, agent, model, effort and capacity. The new process finds the
existing batch record and adopts the tasks already dispatched, so it starts no
task a second time and merges no pull request a second time. The code host
backoff and the exited-run grace restart from zero in the new process. The new
process is passed the remote's address, so it moves onto newer source the same way. A batch
started in the background keeps writing to its one log file after a move.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-source-copies.ts contains:export const BATCH_HANDOVER_EXIT = 75 -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-source-copies.ts contains:export const BATCH_SUPERVISOR_ENV = 'VINAYA_BATCH_SUPERVISOR' -->
However often the batch moves, only the first process waits, and it holds at
most the current process beside itself, with the current process's source copy
the only one left. The first process announces itself to each process it starts
through one environment variable naming its process id and the path of a
hand-over request; the process reads it once, removes it from its environment,
and hands over only while its parent is still that process. A process that finds
newer source prepares the next copy as above, writes the request beside its own
copy, naming its own process id and the next copy's folder, checkout and
revision, and ends with the reserved code 75, leaving the process record and the
copy it passed on in place. The first process accepts the request only when its
process id is the one that ended and its folder is a batch source copy of the
temporary folder; it then removes the ended process's copy, looks at a pending
signal, and starts the next process. A process that ends with code 75 without a
valid request ends the batch as failed, and code 75 never reaches the caller: the
first process ends with the exit code of the last process. A process that is not
a child of the process that announced itself, as after a SIGKILL of the first
process, starts and waits for the next process itself, and never removes the
copy it runs from. SIGINT or SIGTERM sent to the first process, at any time and
also between two processes, is passed to the current process, ends the batch,
and starts no process afterwards.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-controller.ts contains:`loop source not moved: ${error instanceof Error ? error.message : String(error)}; the batch stays on revision ${running} and tries again after the next tick` -->
When the new tip cannot be prepared (the read of the tip fails, the private
checkout or its install fails, or the source checkout is not clean), the batch
keeps running on its current source, writes one line naming the reason, and
tries again after the next tick.

## Status

<!-- VINAYA:CLAIM: apps/cli/src/commands/batch.ts contains:Usage: vinaya batch status <tranche> [--json] -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-status.ts contains:return { gathered: await gatherBatchSnapshot({ ...batch, tasks }, deps, true), wrong } -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-status.ts contains:claim = readDispatchClaim(deps.runtimeDir, { batch: batch.tranche, repo: deps.repo }, id, true) -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-status.ts contains:const done = readBatchCompletion(deps.runtimeDir, { batch: batch.tranche, repo: deps.repo }, true) -->
Run `vinaya batch status <tranche>` from the checkout on the host that holds
the batch record (`--all` for the batch over every plan, above). The table shows each task and Issue, the agent and model it
runs on (the batch's own until the task starts, so a task whose Issue names
another agent shows the batch's until it starts; `default` when the agent's own
configured default applies), its disposition, its reason when known, and the
Principal or Operator when a pause needs someone to act; a start the batch holds
for a change shows as paused for the Principal with the refusal as its reason, and a
task whose run ended with no live process shows as stopped with that reason. While this computer is
paused, a task that would start shows as held with the pause as its reason; while there is too
little room, it shows as held with what is short. Status reads the room at that moment and does
not know the batch process's recent starts. Use `--json` to read
the same rows as an array. A live batch uses the
controller's snapshot of local runs and the code host. A completed batch
uses the saved outcomes.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-status.ts contains:return inspectMerge(deps, plan, task, pr, deps.readFactoryMode) -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-controller.ts contains:outcome.checksGreen ? 'waiting_to_merge' : 'waiting_on_ci' -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-status.ts contains:const pr = publishedPullRequest(gathered, id) -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-merge.ts contains:reading.facts.head === publishedHead -->
For a task whose run ended with no live process and whose pull request is open,
status reads the same merge answer and changes nothing: work left reads stopped
with that work as its reason, and a pull request that meets every merge condition
reads ready to merge.

For a task with a local published round and an open pull request, status reads
the checks and merge conditions. The checks must refer to the current published
head. Where a check or status is required, a task whose only non-passing checks
are tolerated ones counts as having
green checks, so it can still be waiting to merge if another merge condition
holds it back. Status never starts or merges a task.

## Batch events

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-run.ts contains:log?.batch.started({ tranche: input.tranche, batchId: id }) -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-record.ts contains:} else if (!deliver(current, event)) { -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-controller.ts contains:event = { kind: 'taskWaiting', task: named, reason: 'running' } -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-controller.ts contains:terminal: kind === 'merged' -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-controller.ts contains:recordDispatch(task, start.startedAt, start.requestId) -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-record.ts contains:if (!exclusiveCreateFile(queued, JSON.stringify(enqueue), runtimeDir).created) return false -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-controller.ts contains:const pausedAfterStart = -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-controller.ts contains:const outcomes = tasks.map(({ taskNumber, issue, outcome }) => [taskNumber, issue, outcome]) -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-controller.ts contains:outcome: outcome.kind, -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-controller.ts contains:const driverAfterStart = -->
The batch writes start and refusal events, dispatches, changes in observed task
disposition, and merges on its own Log trace. A transition back to running
without a new launch uses the task waiting event with reason `running`.
The controller queues events before taking the delivery lock. On restart it
checks pending writes against the writer's local Log and replays missing
events. An observation equal to the newest queued or delivered one is not
queued again, and a reading taken before the delivered one never replaces it.
A recorded merge survives stale observations. Restart also checks the batch's
start claims for launches whose event was never saved, including a worker that
paused, or whose driver started, after its start claim was accepted.
The batch's own log names, for each stopped task, what was found, when the batch
continues it, and each continuation with its number out of three. The stopped
reading is no event on the Log and asks nobody anything until the bound is
reached.
The completion event carries each task's outcome, its ruling count, and batch
wall time. It is written once, when every task is merged or cancelled; a
cancelled exit with a dependant still waiting writes no completion.

<!-- VINAYA:CLAIM: packages/log-sdk/src/writer/connect.ts contains:taskWaiting: g((d: batch.BatchTaskWaiting) => batch.taskWaiting(core, d)), -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-run.ts contains:log?.enabled ? deliveryFor(record.id) : undefined -->
The controller makes the same dispatch and merge decisions when recording is
off or the Log cannot write. The batch record and the code host remain the
sources for decisions and status.

## Proven scenarios

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-scenarios.test.ts contains:export const SCENARIOS = [ -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-scenarios.test.ts contains:'independent tasks run in parallel within capacity', -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-scenarios.test.ts contains:'a dependency releases only after its pull request is merged', -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-scenarios.test.ts contains:'a conflicting sibling waits', -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-scenarios.test.ts contains:'two starts race on one task and one worker starts', -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-scenarios.test.ts contains:'the controller dies after a merge and before the next dispatch and the restart dispatches once', -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-scenarios.test.ts contains:'a paused task does not block an unrelated ready task', -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-scenarios.test.ts contains:'factory mode off stops at ready to merge', -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-scenarios.test.ts contains:'a send-back after approval blocks the merge' -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-scenarios.test.ts contains:expect(SCENARIOS.filter((name) => !covered.has(name))).toEqual([]) -->
One scenario suite drives a whole batch against a fake code host, fake task
runs and a fixed clock; it reaches no forge and launches no agent. It proves
eight scenarios: independent tasks run in parallel within capacity; a
dependency releases only after its pull request is merged; a conflicting
sibling waits; two starts race on one task and one worker starts; the
controller dies after a merge and before the next dispatch and the restart
dispatches once; a paused task does not block an unrelated ready task; factory
mode off stops at ready to merge; a send-back after approval blocks the merge.
The scenarios are an explicit list the suite iterates, and the suite fails when
a scenario in the list has no test case.
