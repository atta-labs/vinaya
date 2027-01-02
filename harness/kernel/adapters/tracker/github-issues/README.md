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
| `Task.group`, `Task.groupRef` | the title and the number of the Issue's milestone |
| `Task.author` | the login that opened the Issue; a GitHub App reads as `<name>[bot]` through either budget |
| `Task.otherCloseReason` | a `state_reason` that is neither of the two while closed, such as `duplicate` |
| `GroupRef` and `Group` | the milestone number in decimal, its title, description, state and `html_url` |
| `Task.body` | the Issue body; an empty body is `null` |
| `Task.url`, `Task.createdAt`, `Task.updatedAt` | `html_url`, `created_at` and `updated_at` from REST, or `url`, `createdAt` and `updatedAt` from GraphQL |
| `TaskComment.createdAt` | `created_at` from REST or `createdAt` from GraphQL or a captured comment |
| `Label` | a repository label (`name`, `color` without `#`, `description`) |

<!-- VINAYA:CLAIM: harness/kernel/adapters/tracker/github-issues/github-tracker.ts contains:return row.pull_request ? null : row -->
<!-- VINAYA:CLAIM: harness/kernel/adapters/tracker/github-issues/github-tracker.ts contains:.filter((row) => !row.pull_request) -->
Pull requests share Issue numbers. `getTask` answers `null` for one and `listTasks` skips them.

## Operations

<!-- VINAYA:CLAIM: harness/kernel/adapters/tracker/github-issues/github-tracker.ts contains:() => readRow(number, includeBody, true), -->
- `getTask` uses one bounded REST request for the Issue, including its body. With a captured body, it requests only the live Issue metadata.
<!-- VINAYA:CLAIM: harness/kernel/adapters/tracker/github-issues/github-tracker.ts contains:return wanted.every((name) => carried.has(name.toLowerCase())) -->
<!-- VINAYA:CLAIM: harness/kernel/adapters/tracker/github-issues/github-tracker.ts contains:if (query.text) return searchIssues(query, query.text, enough) -->
<!-- VINAYA:CLAIM: harness/kernel/adapters/tracker/github-issues/github-tracker.ts contains:result.total_count > 1000 -->
- `listTasks` pages the Issue list using state, labels and milestone number. With a phrase, it pages the repository's Issue search over titles, bodies and comments. It checks state, labels and milestone titles on the returned rows, matching label names without regard to case, as GitHub does. An incomplete search or a match count beyond the search endpoint's limit fails the read. With `query.limit`, paging stops once that many tasks match. It also stops at a page whose `Link` header names no next page. With `query.groupRef` it sends that milestone number and looks up no title. With `query.omitBody` `gh` drops each body before the response is held.
<!-- VINAYA:CLAIM: harness/kernel/adapters/tracker/github-issues/github-tracker.ts contains:String(await milestoneNumber('createTask', task.group)) -->
<!-- VINAYA:CLAIM: harness/kernel/adapters/tracker/github-issues/github-tracker.ts contains:return toTask(await write<RestIssue>('POST', -->
- `createTask` sends one Issue `POST`. When the task has a group, it pages milestones first to resolve the group's number.
<!-- VINAYA:CLAIM: harness/kernel/adapters/tracker/github-issues/github-tracker.ts contains:const current = number === null ? null : await readRow(number, false) -->
<!-- VINAYA:CLAIM: harness/kernel/adapters/tracker/github-issues/github-tracker.ts contains:if (latest === null || changedLists) latest = await readFullRow(number) -->
- `updateTask` reads the current Issue, pages milestones if it needs to resolve a group, patches the requested scalar fields, and sends the label and assignee additions and removals. It reads back the full Issue if there was no scalar patch or the lists changed.
<!-- VINAYA:CLAIM: harness/kernel/adapters/tracker/github-issues/github-tracker.ts contains:replacement !== null || removedLabels.has(key) -->
<!-- VINAYA:CLAIM: harness/kernel/adapters/tracker/github-issues/github-tracker.ts contains:await write('POST', `${base}/issues/${number}/labels` -->
- Named label additions and removals use the Issue's label endpoints. When the update omits `labels`, other labels stay on the Issue.
<!-- VINAYA:CLAIM: harness/kernel/adapters/tracker/github-issues/github-tracker.ts contains:() => readGraphqlComments(number, options?.author === 'provider'), -->
<!-- VINAYA:CLAIM: harness/kernel/adapters/code-host/github/forge-read.ts contains:if (fromSnapshot?.every((comment) => comment.createdAt && Number.isFinite(Date.parse(comment.createdAt)))) -->
- `listComments` uses captured comments when they have posting times. Otherwise it reads bounded pages of live Issue comments.
<!-- VINAYA:CLAIM: harness/kernel/adapters/tracker/github-issues/github-tracker.ts contains:if (!found.issue_url?.endsWith -->
<!-- VINAYA:CLAIM: harness/kernel/adapters/tracker/github-issues/github-tracker.ts contains:return commentOf(row) -->
- `postComment` sends one comment `POST`. `editComment` reads the comment to check that it belongs to the task before sending one `PATCH`. Both return the body and URL GitHub supplied.
<!-- VINAYA:CLAIM: harness/kernel/adapters/tracker/github-issues/github-tracker.ts contains:patch.push({ name: 'milestone', value: update.groupRef, raw: true }) -->
- `updateTask` with `groupRef` sends that milestone number and looks up no title. GitHub refuses a number it holds no milestone for.
<!-- VINAYA:CLAIM: harness/kernel/adapters/tracker/github-issues/github-tracker.ts contains:'--include', '--jq', MENTION_ROWS -->
<!-- VINAYA:CLAIM: harness/kernel/adapters/tracker/github-issues/github-tracker.ts contains:event === 'cross-referenced' -->
- `listMentions` verifies that the reference names an Issue, then pages its timeline, never the search, which lags behind a write. A `cross-referenced` event carries the mentioning Issue whole; pull requests and other repositories are left out. `gh` drops every field no task carries before the response is held, and each page is held under the read ceiling by itself. A history that does not end within a hundred pages fails the read.
<!-- VINAYA:CLAIM: harness/kernel/adapters/tracker/github-issues/github-tracker.ts contains:toLabel(await getJson<RestLabel> -->
<!-- VINAYA:CLAIM: harness/kernel/adapters/tracker/github-issues/github-tracker.ts contains:if (!isNotFound(err)) throw err -->
<!-- VINAYA:CLAIM: harness/kernel/adapters/tracker/github-issues/github-tracker.ts contains:readPages<RestMilestone> -->
<!-- VINAYA:CLAIM: harness/kernel/adapters/tracker/github-issues/github-tracker.ts contains:getJson<{ login?: string }>('user' -->
- `listLabels` and `listGroups` page labels and milestones. `ensureLabel` reads a label and sends a `POST` only after a `404`. `authenticatedUser` reads `user` once.
<!-- VINAYA:CLAIM: harness/kernel/adapters/tracker/github-issues/github-tracker.ts contains:getJson<RestMilestone> -->
<!-- VINAYA:CLAIM: harness/kernel/adapters/tracker/github-issues/github-tracker.ts contains:write<RestMilestone>('PATCH', -->
<!-- VINAYA:CLAIM: harness/kernel/adapters/tracker/github-issues/github-tracker.ts contains:write('DELETE', `${base}/milestones/ -->
<!-- VINAYA:CLAIM: harness/kernel/adapters/tracker/github-issues/github-tracker.ts contains:milestones?state=all&per_page=1 -->
<!-- VINAYA:CLAIM: harness/kernel/adapters/tracker/github-issues/github-tracker.ts contains:groupFields({ title, description }) -->
<!-- VINAYA:CLAIM: harness/kernel/adapters/tracker/github-issues/github-tracker.ts contains:throw new Error(describe(accessError), { cause: err }) -->
- `getGroup` reads a milestone by number. After a `404` it checks that the milestone collection is readable before reporting absence; what that list holds does not change the answer. `getGroup`, `updateGroup` and `deleteGroup` send any digit string as written, `0` included, so GitHub answers for it. If the collection read fails, the error retains the original `404` as a cause. `createGroup` sends a milestone `POST` with the title and optional description and uses the open default. `updateGroup` and `deleteGroup` send milestone `PATCH` and `DELETE` requests. An empty update reads the milestone. GitHub clears the milestone from the associated Issues when it is deleted.
<!-- VINAYA:CLAIM: harness/kernel/adapters/tracker/github-issues/github-tracker.ts contains:open: issues(states: OPEN) { totalCount } all: issues { totalCount } -->
<!-- VINAYA:CLAIM: harness/kernel/adapters/tracker/github-issues/github-tracker.ts contains:label.name.startsWith(prefix) -->
- `countTasksByLabel` pages a GraphQL label query and reads each label's open and total Issue counts. The API's label search also matches descriptions, so the adapter checks the actual name prefix. The Issue counts exclude pull requests.
<!-- VINAYA:CLAIM: harness/kernel/adapters/tracker/github-issues/github-tracker.ts contains:readPages<TimelineEvent> -->
<!-- VINAYA:CLAIM: harness/kernel/adapters/tracker/github-issues/github-tracker.ts contains:event.event !== 'labeled' -->
- `listLabelEvents` verifies that the reference names an Issue, then pages its timeline and keeps the labeling events in timeline order.

## What the contract does not hold

<!-- VINAYA:CLAIM: harness/kernel/adapters/tracker/github-issues/task-commands.ts contains:export function writeTaskByCommand( -->
<!-- VINAYA:CLAIM: harness/kernel/adapters/tracker/github-issues/task-commands.ts contains:export function removeTask<T>( -->
`task-commands.ts` keeps two things as `gh` commands. `writeTaskByCommand` creates or edits a task with the options a person typed, passed on as they are, because a contract field would drop an option it does not know. `removeTask` and `removeLabel` delete a trial task and its label.

## Deadlines, budgets and the CI snapshot

<!-- VINAYA:CLAIM: harness/kernel/adapters/tracker/github-issues/github-tracker.ts contains:const DEFAULT_TIMEOUT_MS = 30_000 -->
<!-- VINAYA:CLAIM: harness/kernel/adapters/code-host/github/forge-read.ts contains:abort.abort() -->
Each request runs asynchronously. The default deadline is thirty seconds per request, and `timeoutMs` on `createGitHubTracker` or `resolveTracker` overrides it. At the deadline the adapter stops the `gh` child, or aborts the signal it hands an injected runner, and reports a timeout.

<!-- VINAYA:CLAIM: harness/kernel/adapters/tracker/github-issues/github-tracker.ts contains:if (!allowsFallback(restError)) throw restError -->
<!-- VINAYA:CLAIM: harness/kernel/adapters/tracker/github-issues/github-tracker.ts contains:options?.fallbackOnThrottle -->
<!-- VINAYA:CLAIM: harness/kernel/adapters/tracker/github-issues/github-tracker.ts contains:both GitHub budgets refused the read -->
<!-- VINAYA:CLAIM: harness/kernel/adapters/tracker/github-issues/github-tracker.ts contains:x-ratelimit-reset -->
A spent-budget refusal on a task or comment read switches the read from REST to GraphQL. A secondary rate limit fails the read unless a comment reader requests `fallbackOnThrottle`. A comment read starts its GraphQL pages at the beginning. When both budgets refuse the read, the error includes both refusals and each reset GitHub supplied. A write is sent once, including when its outcome is unknown after a timeout.

<!-- VINAYA:CLAIM: harness/kernel/adapters/tracker/github-issues/github-tracker.ts contains:author.__typename === 'Bot' -->
A GitHub App's comment author defaults to `<name>[bot]` through either budget. With `author: 'provider'`, GraphQL comments carry the login GitHub returned to the reader.

<!-- VINAYA:CLAIM: harness/kernel/adapters/code-host/github/forge-read.ts contains:checkReadSize(headers ? forgeResponseBody(out) : out, subject, usedBytes) -->
<!-- VINAYA:CLAIM: harness/kernel/adapters/code-host/github/forge-read.ts contains:FORGE_READ_CEILING_BYTES - usedBytes -->
<!-- VINAYA:CLAIM: harness/kernel/adapters/code-host/github/forge-read.ts contains:own.toLowerCase() === context.repository.toLowerCase() -->
<!-- VINAYA:CLAIM: harness/kernel/adapters/code-host/github/forge-snapshot.ts contains:if (env.GITHUB_ACTIONS !== 'true') return null -->
The bounded readers in `../../code-host/github/forge-read.ts` keep live reads under `FORGE_READ_CEILING_BYTES`; the response headers of a request do not count toward it. A configured snapshot serves captured bodies and comments in GitHub Actions when `GITHUB_REPOSITORY` matches the tracker's repository, ignoring case. A different repository or uncaptured Issue reads live. A snapshot whose repository is unknown or whose files are incomplete causes an error.

## Errors

<!-- VINAYA:CLAIM: harness/kernel/adapters/tracker/github-issues/github-tracker.ts contains:new TrackerError(operation, describe(err), { cause: err }) -->
<!-- VINAYA:CLAIM: harness/kernel/adapters/tracker/github-issues/github-tracker.ts contains:error.type === 'NOT_FOUND' -->
Every failure is a `TrackerError` naming the operation, with the underlying error as its cause and the available `gh` stderr in its message. A confirmed missing Issue, a deleted one included, returns `null` from `getTask` and fails writes and comment calls. A token without access to a private repository can receive a missing response for that repository. Authentication, transport, parse, oversize and incomplete-snapshot failures reject the operation.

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
