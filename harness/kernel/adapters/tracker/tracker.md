# The tracker contract

`tracker.ts` declares what the kernel asks of any place that keeps tasks; an adapter implements it. `memory-tracker.ts` is the in-memory adapter, and `tracker-conformance.ts` is the suite that defines what "implements the contract" means.

## Rules

- **Asynchronous.** Every operation returns a promise. No operation has a synchronous twin, so an adapter may reach a tracker over the network.
<!-- VINAYA:CLAIM: harness/kernel/adapters/tracker/tracker.ts contains:export type GroupRef = string -->
- **Opaque references.** A task is named by a `TaskRef`, a comment by a `CommentRef` and a group by a `GroupRef`. The adapter supplies these strings. Where a tool already has a numeric interface, the milestone tools convert the group reference and the Planner converts the task reference at its boundary.
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/tools/milestone/milestone-operations.ts contains:return { number: Number(group.ref), url: group.url } -->
<!-- VINAYA:CLAIM: harness/kernel/adapters/tracker/tracker.ts contains:export class TrackerError extends Error -->
- **Absent is not failed.** `getTask(ref)` answers `null` for a task that does not exist. A call the tracker could not complete throws `TrackerError`, which carries the `operation` it names and its message. A call that hangs is a failed call. A failed read is never returned as an empty list, an empty string or `null`.
- **Missing task on a write or a comment call.** `updateTask`, `listComments`, `postComment` and `editComment` throw `TrackerError` for a task that does not exist; `editComment` also throws it for a comment that does not exist.
- **State.** A task is `open` or `closed`. A closed task may carry a close reason, `completed` or `not_planned`, else `null`. Reopening clears the reason.
<!-- VINAYA:CLAIM: harness/kernel/adapters/tracker/memory-tracker.ts contains:touchGroupTasks(group.ref, true) -->
- **Group.** A task belongs to at most one group, named by the group's title. Several groups may share a title, so `updateTask` also takes `groupRef`, which moves a task into exactly that group; naming both `group` and `groupRef` rejects. A group the tracker does not list is a `TrackerError` on `createTask` and `updateTask`. Renaming a group changes the title on its tasks. Deleting a group leaves its tasks in place and clears their group.
<!-- VINAYA:CLAIM: harness/kernel/adapters/tracker/tracker.ts contains:A phrase in the title, body or comments. Callers verify search hits. -->
- **Phrase search.** Search is a hint. The tracker may miss recent comments or return candidates that need checking. Check a result against the task text and comments before acting on it.
- **Copies.** What an operation returns is the caller's; changing it changes nothing in the tracker.
- **No process logic.** Markers, label conventions and brief handling stay with the callers.

## Operations

- `getTask(ref)` — the task, or `null` when absent.
<!-- VINAYA:CLAIM: harness/kernel/adapters/tracker/tracker.ts contains:listTasks(query?: TaskQuery): Promise<Task[]> -->
- `listTasks(query?)` — tasks that carry every label of `query.labels`, in the `query.state` given (`open` by default, `closed`, or `all`), with the group title `query.group` if supplied. `query.groupRef` names one group by its reference, which tells apart groups that share a title; an unknown reference rejects. `query.omitBody` leaves every `body` `null`. A nonempty `query.text` searches the title, body and comments for the phrase. The order is the adapter's own. Whether a label name matches regardless of case follows the adapter's own label names; on GitHub it does. `query.limit` returns at most that many matching tasks, the first in that order, and no page past the one that fills it is read, so a failure further on does not fail the call.
<!-- VINAYA:CLAIM: harness/kernel/adapters/tracker/tracker.ts contains:limit?: number -->
- `createTask(task)` — a new open task from a title and optional body, labels, group and assignees; returns it.
- `updateTask(ref, update)` — changes the title, body, labels, state (with a close reason), group or assignees named in `update`; a field left out stays. `labels` and `assignees` replace the whole list. Returns the task.
<!-- VINAYA:CLAIM: harness/kernel/adapters/tracker/tracker.ts contains:Named label changes apply after any replacement, removing before adding. -->
<!-- VINAYA:CLAIM: harness/kernel/adapters/tracker/tracker.ts contains:addLabels?: string[] -->
<!-- VINAYA:CLAIM: harness/kernel/adapters/tracker/tracker.ts contains:removeLabels?: string[] -->
Use `addLabels` and `removeLabels` to change labels by name while keeping the others. Named removals apply before named additions, after any replacement.
- `listComments(ref)` — the task's comments, oldest first.
- `postComment(ref, body)` — appends a comment and returns it.
- `editComment(ref, comment, body)` — replaces a comment's body and returns it.
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/tools/task-contract/forge/task-tracker.ts contains:await tracker.postComment(ref, markedCommentBody(marker, body)) -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/tools/task-contract/forge/task-tracker.ts contains:await tracker.listComments(ref) -->
Vinaya posts its marked comments on a task with `postComment`, and looks with `listComments` for one whose post got no answer.
<!-- VINAYA:CLAIM: harness/kernel/adapters/tracker/github-issues/github-tracker.ts contains:throw withoutBody(err, fields) -->
The GitHub adapter leaves the body it was sending out of a failed write's error.
- `listLabels()` — every label the tracker has.
- `ensureLabel(label)` — returns the label of that name, creating it when absent; an existing label is left as it is.
<!-- VINAYA:CLAIM: harness/kernel/adapters/tracker/tracker.ts contains:countTasksByLabel(prefix: string): Promise<LabelTaskCount[]> -->
- `countTasksByLabel(prefix)` — the open and total task counts for each label whose name starts with the exact prefix, including unused labels. An empty prefix matches every label.
<!-- VINAYA:CLAIM: harness/kernel/adapters/tracker/tracker.ts contains:listLabelEvents(ref: TaskRef): Promise<LabelEvent[]> -->
- `listLabelEvents(ref)` — the task's label additions, oldest first. Adding a label again after removal records another event. A missing task or unreadable history throws `TrackerError`.
<!-- VINAYA:CLAIM: harness/kernel/adapters/tracker/tracker.ts contains:listMentions(ref: TaskRef): Promise<Task[]> -->
- `listMentions(ref)` — the other tasks, open and closed, whose text or comments mention this one, each once and whole, in the adapter's own order. A missing task or unreadable mentions throw `TrackerError`.
<!-- VINAYA:CLAIM: harness/kernel/adapters/tracker/tracker.ts contains:listGroups(): Promise<Group[]> -->
- `listGroups()` — every group, open and closed.
<!-- VINAYA:CLAIM: harness/kernel/adapters/tracker/tracker.ts contains:getGroup(ref: GroupRef): Promise<Group | null> -->
- `getGroup(ref)` — the group or `null` for an absent group.
<!-- VINAYA:CLAIM: harness/kernel/adapters/tracker/tracker.ts contains:createGroup(group: NewGroup): Promise<Group> -->
- `createGroup(group)` — creates a group from a title and optional description and returns it open.
<!-- VINAYA:CLAIM: harness/kernel/adapters/tracker/tracker.ts contains:updateGroup(ref: GroupRef, update: GroupUpdate): Promise<Group> -->
- `updateGroup(ref, update)` — changes the title, description or state named in the update and returns the group. Omitted fields stay as they are. A null description clears it. An absent group throws `TrackerError`.
<!-- VINAYA:CLAIM: harness/kernel/adapters/tracker/tracker.ts contains:deleteGroup(ref: GroupRef): Promise<void> -->
- `deleteGroup(ref)` — deletes the group. An absent group throws `TrackerError`.
- `authenticatedUser()` — the login the tracker knows the caller by.

The milestone tools use `listGroups`, `getGroup`, `createGroup`, `updateGroup` and `deleteGroup`, with `listTasks` by label or group and `updateTask` to move a task into a group. A rejected call is reported as a failure and nothing further is written; a rejected list is never read as an empty group. When the GitHub adapter's `getGroup` rejects because the check after a `404` failed, the error carries that `404` as its cause, and the tools still answer that the milestone is missing.
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/tools/milestone/milestone-operations.ts contains:error = e.cause -->
<!-- VINAYA:CLAIM: harness/kernel/adapters/tracker/github-issues/github-tracker.ts contains:throw new Error(describe(accessError), { cause: err }) -->

## Types a task carries

<!-- VINAYA:CLAIM: harness/kernel/adapters/tracker/tracker.ts contains:export type Task = { -->
A `Task` has `ref`, `title`, `body` (or `null`), `state`, `closeReason`, `otherCloseReason` (the tracker's own word for a close reason that is neither of the two, left out otherwise), `author` (the login of who wrote it, left out when the tracker no longer knows it), `labels` (names), `group` (title or `null`), `groupRef` (that group's reference, left out when there is none), `assignees` (logins), `url` (where a person opens it), and `createdAt` and `updatedAt` timestamps.

<!-- VINAYA:CLAIM: harness/kernel/adapters/tracker/tracker.ts contains:export type TaskComment = { -->
A `TaskComment` has `ref`, `body`, `url`, `author` (login or `null`) and `createdAt` (when it was posted).

<!-- VINAYA:CLAIM: harness/kernel/adapters/tracker/tracker.ts contains:export type Label = { -->
<!-- VINAYA:CLAIM: harness/kernel/adapters/tracker/tracker.ts contains:export type Group = { -->
A `Label` has `name`, `color` and `description`. A `Group` has `ref`, `title`, `description` (or `null`), `state` and `url` (where a person opens it).

<!-- VINAYA:CLAIM: harness/kernel/adapters/tracker/tracker.ts contains:export type LabelTaskCount = { name: string; open: number; total: number } -->
<!-- VINAYA:CLAIM: harness/kernel/adapters/tracker/tracker.ts contains:export type LabelEvent = { label: string; actor: string | null; at: string | null } -->
A `LabelTaskCount` has the label `name` and counts `open` and `total`. A `LabelEvent` has the `label` name, the `actor` login and the time `at`. Missing actor and time are represented by `null`.

## What an adapter provides

1. A `Tracker` that follows every rule above.
<!-- VINAYA:CLAIM: harness/kernel/adapters/tracker/tracker-conformance.ts contains:The factory uses the supplied clock for timestamps. -->
2. A function that makes one, passed to `runTrackerConformance(name, makeWithClock, options?)` in the adapter's own test. The factory uses the supplied clock for task, comment and label event timestamps. `options.absentRef` is a reference the tracker holds no task for. The cases use only the contract, so every adapter runs the same ones.
3. No import of a process or a role into the kernel.

The in-memory tracker also takes a test-only `faults` option, keyed by operation, to make one operation reject with a `TrackerError`. It is no part of the contract and the conformance cases never use it.
