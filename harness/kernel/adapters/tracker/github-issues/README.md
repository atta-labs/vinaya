# harness/kernel/adapters/tracker/github-issues

Tasks and status on GitHub Issues. Belongs to the "Any Process, One Harness" project.

`github-tracker.ts` implements the tracker contract ([`../tracker.md`](../tracker.md)) for one repository: `createGitHubTracker({ repository, runner?, env? })`. `../resolve-tracker.ts` is how a caller gets it: `resolveTracker('owner/name')`. `issue-assignment.ts` is older, separate code and is not part of the adapter.

## Mappings

| Contract | GitHub |
| --- | --- |
| `TaskRef` | the Issue number in decimal (`"42"`). Anything else is a task that does not exist. |
| `CommentRef` | the comment's numeric id, read from the `#issuecomment-<id>` end of the comment's own URL |
| `TaskState`, `TaskCloseReason` | `open` or `closed`; the vendor's `completed` or `not_planned` reason while closed, else `null`. A reopened task has no reason. |
| `Task.group` | the title of the Issue's milestone. Groups are listed (`listGroups`, every milestone, open and closed) and never written. |
| `Task.body` | the Issue body; an empty body is `null` |
| `Label` | a repository label (`name`, `color` without `#`, `description`) |

Pull requests share Issue numbers and are not tasks: `getTask` answers `null` for one and `listTasks` skips them.

## Operations

Every operation of the contract is implemented, each as `gh api` requests naming `repos/owner/name`:

- `getTask` reads the Issue without its body, then the body through the shared bounded body reader.
- `listTasks` pages the Issue list with the state and labels in the request, and filters the labels again on this side.
- `createTask` is one `POST`; a group is resolved to a milestone number first.
- `updateTask` reads the Issue, then sends one `PATCH` for title, body, state, close reason and group, and only the label and assignee additions and removals that differ from what the Issue has. A group the tracker does not list is refused before anything is written.
- `listComments` reads through the shared bounded comment reader; `postComment` and `editComment` return the body and URL the vendor answered with. `editComment` refuses a comment that belongs to another task.
- `listLabels`, `ensureLabel` (reads the label, creates it only when the vendor says 404), `listGroups`, `authenticatedUser`.

## Reads, the ceiling and the CI snapshot

Bodies and comments go through `readIssueBody` and `readIssueComments` in `../../code-host/github/forge-read.ts`, passed this tracker's repository. Those readers keep their read ceiling (`FORGE_READ_CEILING_BYTES`), their comment paging and their CI snapshot rule, and now name the repository in every request. The snapshot serves a read only when `GITHUB_ACTIONS` is `true`, the snapshot directory is set, and `GITHUB_REPOSITORY` (read as `owner/name`, any letter case) is the tracker's repository. A different repository reads live. A snapshot whose repository is unknown, or that is incomplete, is an error. Calls to the readers without a repository behave as they always did.

## Errors

Every failure is a `TrackerError` naming the operation, with the underlying message (the read-ceiling explanation, `gh`'s stderr) kept. Only a confirmed HTTP 404 means absence, and only where the contract allows it: `getTask` answers `null`; a write or comment call on a missing task throws. Authentication, rate-limit, transport, parse, oversize and incomplete-snapshot failures are never absence and never an empty list. A 404 also comes back for a repository the token cannot see, so an unreachable private repository reads as absent tasks.

## Resolver

`resolveTracker(repository, { runner?, env? })` returns a new GitHub tracker for that repository and reads no setting. Two trackers for two repositories share nothing, and a request never falls back to the checkout's own repository.

## Run the conformance cases

```
bun test harness/kernel/adapters/tracker/github-issues/github-tracker.test.ts
bun test harness/kernel/adapters/tracker/resolve-tracker.test.ts
```

`github-tracker.test.ts` runs `runTrackerConformance` unchanged against a scripted stand-in for GitHub (`scriptedGitHub`), a stateful `ForgeRunner` that needs no network and no credential. It then checks the exact requests, absence versus failure, comment bytes and URLs, paging, the read ceiling and the snapshot rule.
