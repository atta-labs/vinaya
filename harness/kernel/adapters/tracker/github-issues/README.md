# harness/kernel/adapters/tracker/github-issues

Tasks and status on GitHub Issues. Belongs to the "Any Process, One Harness" project.

<!-- VINAYA:CLAIM: harness/kernel/adapters/tracker/github-issues/github-tracker.ts contains:export function createGitHubTracker(options: GitHubTrackerOptions): Tracker -->
<!-- VINAYA:CLAIM: harness/kernel/adapters/tracker/resolve-tracker.ts contains:return createGitHubTracker({ ...options, repository }) -->
`github-tracker.ts` implements the [tracker contract](../tracker.md) for one repository. Callers use `resolveTracker('owner/name')` in `../resolve-tracker.ts`.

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

<!-- VINAYA:CLAIM: harness/kernel/adapters/tracker/github-issues/github-tracker.ts contains:() => readRow(number, includeBody, true), -->
- `getTask` uses one bounded REST request for the Issue, including its body. With a captured body, it requests only the live Issue metadata.
<!-- VINAYA:CLAIM: harness/kernel/adapters/tracker/github-issues/github-tracker.ts contains:wanted.every((name) => task.labels.includes(name)) -->
- `listTasks` pages the Issue list with the state and labels in the request and checks the labels again on the returned tasks.
<!-- VINAYA:CLAIM: harness/kernel/adapters/tracker/github-issues/github-tracker.ts contains:String(await milestoneNumber('createTask', task.group)) -->
<!-- VINAYA:CLAIM: harness/kernel/adapters/tracker/github-issues/github-tracker.ts contains:return toTask(await write<RestIssue>('POST', -->
- `createTask` sends one Issue `POST`. When the task has a group, it pages milestones first to resolve the group's number.
<!-- VINAYA:CLAIM: harness/kernel/adapters/tracker/github-issues/github-tracker.ts contains:const current = number === null ? null : await readRow(number, false) -->
<!-- VINAYA:CLAIM: harness/kernel/adapters/tracker/github-issues/github-tracker.ts contains:if (latest === null || changedLists) latest = await readFullRow(number) -->
- `updateTask` reads the current Issue, pages milestones if it needs to resolve a group, patches the requested scalar fields, and sends the label and assignee additions and removals. It reads back the full Issue if there was no scalar patch or the lists changed.
<!-- VINAYA:CLAIM: harness/kernel/adapters/tracker/github-issues/github-tracker.ts contains:readThroughEitherBudget(rest, () => readGraphqlComments(number)) -->
- `listComments` checks the snapshot first and otherwise reads bounded pages of Issue comments.
<!-- VINAYA:CLAIM: harness/kernel/adapters/tracker/github-issues/github-tracker.ts contains:if (!found.issue_url?.endsWith -->
<!-- VINAYA:CLAIM: harness/kernel/adapters/tracker/github-issues/github-tracker.ts contains:return commentOf(row) -->
- `postComment` sends one comment `POST`. `editComment` reads the comment to check that it belongs to the task before sending one `PATCH`. Both return the body and URL GitHub supplied.
<!-- VINAYA:CLAIM: harness/kernel/adapters/tracker/github-issues/github-tracker.ts contains:toLabel(await getJson<RestLabel> -->
<!-- VINAYA:CLAIM: harness/kernel/adapters/tracker/github-issues/github-tracker.ts contains:if (!isNotFound(err)) throw err -->
<!-- VINAYA:CLAIM: harness/kernel/adapters/tracker/github-issues/github-tracker.ts contains:readPages<RestMilestone> -->
<!-- VINAYA:CLAIM: harness/kernel/adapters/tracker/github-issues/github-tracker.ts contains:getJson<{ login?: string }>('user' -->
- `listLabels` and `listGroups` page labels and milestones. `ensureLabel` reads a label and sends a `POST` only after a `404`. `authenticatedUser` reads `user` once.

## Deadlines, budgets and the CI snapshot

<!-- VINAYA:CLAIM: harness/kernel/adapters/tracker/github-issues/github-tracker.ts contains:const DEFAULT_TIMEOUT_MS = 30_000 -->
<!-- VINAYA:CLAIM: harness/kernel/adapters/code-host/github/forge-read.ts contains:abort.abort() -->
Each request runs asynchronously. The default deadline is thirty seconds per request, and `timeoutMs` on `createGitHubTracker` or `resolveTracker` overrides it. At the deadline the adapter stops the `gh` child, or aborts the signal it hands an injected runner, and reports a timeout.

<!-- VINAYA:CLAIM: harness/kernel/adapters/tracker/github-issues/github-tracker.ts contains:if (!isSpentBudgetRefusal(restError)) throw restError -->
<!-- VINAYA:CLAIM: harness/kernel/adapters/tracker/github-issues/github-tracker.ts contains:both GitHub budgets refused the read -->
<!-- VINAYA:CLAIM: harness/kernel/adapters/tracker/github-issues/github-tracker.ts contains:x-ratelimit-reset -->
A spent-budget refusal on a task or comment read switches the read from REST to GraphQL; a secondary rate limit is throttling, so it fails the read without a second request. A comment read starts its GraphQL pages at the beginning. When both budgets refuse the read, the error includes both refusals and each reset GitHub supplied. A write is sent once, including when its outcome is unknown after a timeout.

<!-- VINAYA:CLAIM: harness/kernel/adapters/tracker/github-issues/github-tracker.ts contains:author.__typename === 'Bot' -->
A GitHub App's comment author is `<name>[bot]` through either budget.

<!-- VINAYA:CLAIM: harness/kernel/adapters/code-host/github/forge-read.ts contains:checkReadSize(headers ? forgeResponseBody(out) : out, subject, usedBytes) -->
<!-- VINAYA:CLAIM: harness/kernel/adapters/code-host/github/forge-read.ts contains:FORGE_READ_CEILING_BYTES - usedBytes -->
<!-- VINAYA:CLAIM: harness/kernel/adapters/code-host/github/forge-read.ts contains:own.toLowerCase() === context.repository.toLowerCase() -->
<!-- VINAYA:CLAIM: harness/kernel/adapters/code-host/github/forge-snapshot.ts contains:if (env.GITHUB_ACTIONS !== 'true') return null -->
The bounded readers in `../../code-host/github/forge-read.ts` keep live reads under `FORGE_READ_CEILING_BYTES`; the response headers of a request do not count toward it. A configured snapshot serves captured bodies and comments in GitHub Actions when `GITHUB_REPOSITORY` matches the tracker's repository, ignoring case. A different repository or uncaptured Issue reads live. A snapshot whose repository is unknown or whose files are incomplete causes an error.

## Errors

<!-- VINAYA:CLAIM: harness/kernel/adapters/tracker/github-issues/github-tracker.ts contains:new TrackerError(operation, describe(err), { cause: err }) -->
<!-- VINAYA:CLAIM: harness/kernel/adapters/tracker/github-issues/github-tracker.ts contains:error.type === 'NOT_FOUND' -->
Every failure is a `TrackerError` naming the operation, with the underlying error as its cause and the available `gh` stderr in its message. A confirmed missing Issue returns `null` from `getTask` and fails writes and comment calls. A token without access to a private repository can receive a missing response for that repository. Authentication, transport, parse, oversize and incomplete-snapshot failures reject the operation.

## Resolver

<!-- VINAYA:CLAIM: harness/kernel/adapters/tracker/resolve-tracker.ts contains:return createGitHubTracker({ ...options, repository }) -->
`resolveTracker(repository, { runner?, env?, timeoutMs? })` returns a new tracker for the named repository. A scripted runner may return stdout as text or a promise of text.

## Run the conformance cases

```
bun test harness/kernel/adapters/tracker/github-issues/github-tracker.test.ts
bun test harness/kernel/adapters/tracker/resolve-tracker.test.ts
```

<!-- VINAYA:CLAIM: harness/kernel/adapters/tracker/github-issues/github-tracker.test.ts contains:runTrackerConformance( -->
`github-tracker.test.ts` runs `runTrackerConformance` against a scripted GitHub stand-in. It also checks the requests, deadlines, budget fallback, absence, comment bytes and URLs, paging, the read ceiling and snapshot routing.
