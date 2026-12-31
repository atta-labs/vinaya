# The tracker contract

`tracker.ts` declares what the kernel asks of any place that keeps tasks; an adapter implements it. `memory-tracker.ts` is the in-memory adapter, and `tracker-conformance.ts` is the suite that defines what "implements the contract" means.

## Rules

- **Asynchronous.** Every operation returns a promise. No operation has a synchronous twin, so an adapter may reach a tracker over the network.
- **Opaque references.** A task is named by a `TaskRef`, a string the adapter renders. A comment is named by a `CommentRef`. A caller keeps and passes them back and never parses them. The contract has no number type for a task.
<!-- VINAYA:CLAIM: harness/kernel/adapters/tracker/tracker.ts contains:export class TrackerError extends Error -->
- **Absent is not failed.** `getTask(ref)` answers `null` for a task that does not exist. A call the tracker could not complete throws `TrackerError`, which carries the `operation` it names and its message. A call that hangs is a failed call. A failed read is never returned as an empty list, an empty string or `null`.
- **Missing task on a write or a comment call.** `updateTask`, `listComments`, `postComment` and `editComment` throw `TrackerError` for a task that does not exist; `editComment` also throws it for a comment that does not exist.
- **State.** A task is `open` or `closed`. A closed task may carry a close reason, `completed` or `not_planned`, else `null`. Reopening clears the reason.
- **Group.** A task belongs to at most one group, named by the group's title. A group the tracker does not list is a `TrackerError` on `createTask` and `updateTask`. The contract has no group writes: groups are listed only.
- **Copies.** What an operation returns is the caller's; changing it changes nothing in the tracker.
- **No process logic.** Markers, label conventions and brief handling stay with the callers.

## Operations

- `getTask(ref)` — the task, or `null` when absent.
- `listTasks(query?)` — tasks that carry every label of `query.labels`, in the `query.state` given (`open` by default, `closed`, or `all`). The order is the adapter's own; callers do not depend on it.
- `createTask(task)` — a new open task from a title and optional body, labels, group and assignees; returns it.
- `updateTask(ref, update)` — changes the title, body, labels, state (with a close reason), group or assignees named in `update`; a field left out stays. `labels` and `assignees` replace the whole list. Returns the task.
- `listComments(ref)` — the task's comments, oldest first.
- `postComment(ref, body)` — appends a comment and returns it.
- `editComment(ref, comment, body)` — replaces a comment's body and returns it.
- `listLabels()` — every label the tracker has.
- `ensureLabel(label)` — returns the label of that name, creating it when absent; an existing label is left as it is.
- `listGroups()` — every group, with its title and state.
- `authenticatedUser()` — the login the tracker knows the caller by.

## Types a task carries

A `Task` has `ref`, `title`, `body` (or `null`), `state`, `closeReason`, `labels` (names), `group` (title or `null`) and `assignees` (logins). A `TaskComment` has `ref`, `body`, `url` and `author` (login or `null`). A `Label` has `name`, `color` and `description`; a `Group` has `title` and `state`.

## What an adapter provides

1. A `Tracker` that follows every rule above.
2. A function that makes one, passed to `runTrackerConformance(name, makeTracker, options?)` in the adapter's own test. `options.absentRef` is a reference the tracker holds no task for. The cases use only the contract, so every adapter runs the same ones; the group join case runs when the tracker lists an open group.
3. No import of a process or a role into the kernel.

The in-memory tracker also takes a test-only `faults` option, keyed by operation, to make one operation reject with a `TrackerError`. It is no part of the contract and the conformance cases never use it.
