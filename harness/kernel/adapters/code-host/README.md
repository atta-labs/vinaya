# harness/kernel/adapters/code-host

Adapters for code hosts. Belongs to the "Any Process, One Harness" project. GitHub is the one code host here, in `github/`. This page is the spec of the folder.

## Files

All are in `github/`. [Its own note](github/README.md) says more about the combined requests and the single-task read.

| File | What it does |
| --- | --- |
| `gh.ts` | Runs `gh`: REST `GET`, `POST` and `DELETE`, a paged list reader, and the Issue list of one label or any of several. |
| `gh-path.ts` | When `gh` is not on `PATH`, appends `/opt/homebrew/bin` or `/usr/local/bin`, whichever holds it. `VINAYA_GH_STANDARD_DIRS` replaces those folders in a test. |
| `resolve-repo.ts` | Finds the repository (`owner/name`). |
| `github-token.ts` | Finds a token. |
| `github-rate-limit.ts` | Recognizes a rate-limit refusal and says when it lifts. |
| `forge-read.ts` | Reads Issue and pull request bodies, comments, fields and titles under a size ceiling; runs `gh` under a deadline; asks whether a login has write access. |
| `forge-snapshot.ts` | Writes and reads the copy of a pull request and its task Issue that a CI run takes once. |
| `forge-facts-queries.ts` | Two GraphQL requests: the tasks under one label, and each task's Issue, branch and pull requests. |
| `task-pull-request-queries.ts` | GraphQL requests for the pull requests that closed or mention several Issues, and for their titles and labels. |
| `task-state-queries.ts` | Issue states, comments and closing or branch pull requests, through `gh`. |
| `branch-task-queries.ts` | The tasks under a label, or one task's number, for a checked-out branch. |
| `task-read.ts` | What the read of one task needs beside the tracker: whether the repository is readable, and a pull request found at the task's number. |
| `task-address.ts` | Keeps the body of a pull request that the tracker's own request returned. |
| `open-pull-requests.ts` | The open pull requests with their files, and one pull request by number. |
| `pull-request-comments.ts` | Posts, reads, updates and reconciles pull request comments. |
| `pull-request-rest.ts` | REST comments and label history of a pull request. |
| `milestone-pull-requests.ts` | The Issues and pull requests attached to a Milestone, and their count. |
| `extract-issue.ts` | Reads the Issue a pull request body closes. No request. |
| `strip-code.ts` | Removes or masks code and `<details>` blocks in a body. No request. |

## Which repository

<!-- VINAYA:CLAIM: harness/kernel/adapters/code-host/github/resolve-repo.ts contains:const fromEnv = process.env.VINAYA_REPO -->
<!-- VINAYA:CLAIM: harness/kernel/adapters/code-host/github/resolve-repo.ts contains:execFileAsync('git', ['remote', 'get-url', 'origin'], { env: systemEnv, timeout: 5000 }) -->
`resolveRepo` takes `VINAYA_REPO` (`owner/name`) first. When it is unset or not of that shape, it parses `git remote get-url origin`, killed after 5 seconds. Only `github.com` addresses, SSH (`git@`) or HTTP(S), are recognized.

<!-- VINAYA:CLAIM: harness/kernel/adapters/code-host/github/resolve-repo.ts contains:if (cached !== undefined) return cached -->
<!-- VINAYA:CLAIM: harness/kernel/adapters/code-host/github/resolve-repo.ts contains:// Transient failure (timeout, spawn error). Do NOT cache — retry next call. -->
The answer is kept for the life of the process, whatever directory or environment a later call has. That includes the `null` of a remote that does not parse. A lookup that fails is not kept: it returns `null`, warns unless the caller passed `quiet`, and the next call asks again. Calls made while a lookup runs share it.

<!-- VINAYA:CLAIM: harness/kernel/adapters/code-host/github/resolve-repo.ts contains:export async function resolveOriginRepo -->
<!-- VINAYA:CLAIM: harness/kernel/adapters/code-host/github/resolve-repo.ts contains:export function parseRepositoryTarget -->
`resolveOriginRepo` reads the remote only, ignores `VINAYA_REPO` and keeps nothing. `parseRepositoryTarget` reads the repository and host from `gh repo view` output.

<!-- VINAYA:CLAIM: harness/kernel/adapters/code-host/github/forge-read.ts contains:arg.replaceAll('{owner}/{repo}', repository) -->
<!-- VINAYA:CLAIM: harness/kernel/adapters/code-host/github/pull-request-rest.ts contains:const REPO_API = 'repos/{owner}/{repo}' -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/checks/bin/check-closes-n.ts contains:const fromEnv = process.env.VINAYA_REPO -->
Inside this folder only `resolveRepo` reads `VINAYA_REPO`. Code outside may read it itself, as several checks do, and pass the repository it names into a request here. A request here takes the repository from its caller, or leaves it to `gh`: a `{owner}/{repo}` path or a command without `--repo` goes wherever `gh` decides.

## Which token

<!-- VINAYA:CLAIM: harness/kernel/adapters/code-host/github/github-token.ts contains:if (process.env.GITHUB_TOKEN) return process.env.GITHUB_TOKEN -->
<!-- VINAYA:CLAIM: harness/kernel/adapters/code-host/github/github-token.ts contains:execFileAsync('gh', ['auth', 'token'], { env: systemEnv, timeout: 5000 }) -->
`resolveGithubToken` takes, in order: a token the caller passed, `GITHUB_TOKEN`, `GH_TOKEN`, then `gh auth token`, killed after 5 seconds. It returns `null` when none gives one, never throws, and keeps nothing.

The GraphQL requests of `forge-facts-queries.ts` and `task-pull-request-queries.ts` are handed a token by their caller. Every other request runs `gh`, which picks its own credential; this folder's order does not apply to it.

## Limits

A **silent** limit returns a short list with no error.

| Read | Limit | Past it |
| --- | --- | --- |
| Issues of one label (`ghIssueListByLabel`) | 200, open and closed (`LABELED_ISSUE_LIMIT`) | **silent** |
| The same read, and `ghApiGet`, `ghApiPost` | Node's default output buffer, 1 MiB | throws |
| `ghApiGetAsync`, `ghApiGetAllPagesAsync` | 16 MiB for each response | throws |
| `ghApiGetAllPagesAsync` | 100 pages of 100 | throws |
| Body and comment reads (`forge-read.ts`) | 64 MiB for one read, all pages together (`FORGE_READ_CEILING_BYTES`); 64 KiB more for response headers | `ForgeReadOversizeError` |
| Comment pages (`forge-read.ts`) | 100 rows a page, no page limit | reads on |
| `hasRepositoryWriteAccess` | 20 seconds, 1 MiB | throws |
| `readIssueTitles` | numbers from 1 to 2147483647 | others are answered `missing` |
| Tasks under a label (`queryIssuesByLabel`) | first 50 | **silent** |
| Labels of each Issue (`queryForgeFacts`, `queryIssueTitles`) | first 50 | **silent** |
| `queryForgeFacts` | the last close event and the newest pull request on the branch; assignees are counted, one is fetched | only that one |
| `queryClosingPullRequests` | the last close event; 50 comments of its pull request | **silent** |
| `queryCrossReferencingPullRequests` | first 50 mentions; 50 comments each | **silent** |
| `queryBacklogPullRequests` | 5 pull requests on the branch and 10 closing ones for each Issue; 16 MiB | **silent** for the counts |
| `queryClosingPullRequestStates` | 20 closing pull requests | **silent** |
| `queryBranchTasksByLabel` | the caller's count (the branch lookup passes 200) and deadline; 8 MiB | **silent** for the count |
| `listOpenPullRequests` | the caller's count | **silent**; the collision check, which passes 50, reports that it reached it |
| Files of each pull request (`listOpenPullRequests`) | first 100, set by `gh`'s own query, not by this code | **silent** |
| `assertTaskRepositoryReadable` | the caller's deadline, 10 MiB | throws |
| `pullRequestCapture` | the caller's deadline and buffer; labels of a pull request read over GraphQL, first 100 | throws; **silent** for labels |
| `milestone-pull-requests.ts` | 30 seconds for a whole paged read, 16 MiB | throws |
| Rate-limit reset question | 4 questions of 10 seconds each | no reset reported |
| `queryIssueStates`, `queryClosingPullRequestStates`, `viewIssueWithClosingPullRequests`, both `viewTaskComments…` reads, `queryBranchTaskNumber`, `listOpenPullRequests`, `readPullRequest`, `viewPullRequestWithComments`, `readPullRequestTimeline` | the runtime's default output buffer (1 MiB in Node) | throws; `queryIssueStates` returns `''` |
| `readPullRequestComments` | the caller's `maxBuffer` (the merge-wait notice passes 64 MiB); with none, as in `upsertPullRequestComment` and `reconcilePullRequestComment`, the default buffer | throws; for what those two then do, see the failure table below |

<!-- VINAYA:CLAIM: harness/kernel/adapters/code-host/github/gh.ts contains:export const LABELED_ISSUE_LIMIT = 200 -->
<!-- VINAYA:CLAIM: harness/kernel/adapters/code-host/github/gh.ts contains:const LARGE_READ_MAX_BYTES = 16 * 1024 * 1024 -->
<!-- VINAYA:CLAIM: harness/kernel/adapters/code-host/github/gh.ts contains:const MAX_PAGES = 100 -->
<!-- VINAYA:CLAIM: harness/kernel/adapters/code-host/github/forge-read.ts contains:export const FORGE_READ_CEILING_BYTES = 64 * 1024 * 1024 -->
<!-- VINAYA:CLAIM: harness/kernel/adapters/code-host/github/forge-facts-queries.ts contains:issues(first: 50, labels: [$label], states: [OPEN, CLOSED]) -->
<!-- VINAYA:CLAIM: harness/kernel/adapters/code-host/github/task-pull-request-queries.ts contains:timelineItems(first: 50, itemTypes: [CROSS_REFERENCED_EVENT]) -->
<!-- VINAYA:CLAIM: harness/kernel/adapters/code-host/github/task-state-queries.ts contains:closedByPullRequestsReferences(first: 10, includeClosedPrs: true) -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/tools/task-contract/forge/forge-write.ts contains:export const MAX_COLLISION_PULL_REQUESTS = 50 -->
Apart from the deadlines named above, `forge-read.ts`'s `timedGhRunner` and the timeouts a caller passes, a request here has no deadline.

<!-- VINAYA:CLAIM: harness/kernel/adapters/code-host/github/forge-snapshot.ts contains:if (env.GITHUB_ACTIONS !== 'true') return null -->
<!-- VINAYA:CLAIM: harness/kernel/adapters/code-host/github/forge-read.ts contains:if (fromSnapshot?.every((comment) => comment.createdAt && Number.isFinite(Date.parse(comment.createdAt)))) -->
In GitHub Actions, a step may set `VINAYA_FORGE_SNAPSHOT_DIR`. Only `readIssueBody`, `readIssueComments`, `readIssueCommentsAsync` (and so `readPullRequestConversation`), `readIssueBodyFromSnapshot` and the `snapshot…` functions of `forge-snapshot.ts` use the snapshot, for the numbers it was written for. Every other read, such as `readPullRequest` or `readPullRequestComments`, stays live. `readIssueCommentsAsync` also reads live when a captured comment has no posting time. When a read names a repository that is not `GITHUB_REPOSITORY`, it is live. A missing snapshot file is an error.

## What goes through the tracker

<!-- VINAYA:CLAIM: harness/kernel/adapters/tracker/tracker.ts contains:listTasks(query?: TaskQuery): Promise<Task[]> -->
Tasks, their comments, labels, groups (Milestones), label history and mentions have operations in the [tracker contract](../tracker/tracker.md), implemented in [`tracker/github-issues`](../tracker/github-issues/README.md). Pull requests, branches, checks and the combined requests have none.

Some task and Milestone work still calls GitHub without the contract. From this folder:

- `ghIssueListByLabel`, `queryIssuesByLabel`, `queryForgeFacts`, `queryIssueTitles` and `queryBranchTasksByLabel` read several tasks.
- `queryIssueStates`, `viewIssueWithClosingPullRequests`, `viewTaskCommentsWithClosingPullRequests`, `viewTaskCommentsWithAddress` and `queryBranchTaskNumber` read one or more tasks' state, comments or number.
- `readIssueBody`, `readIssueComments` and `readIssueTitles` in `forge-read.ts` serve checks, the review loop and plan checks.
- `milestone-pull-requests.ts` reads a Milestone's attachments.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/checks/frozen-brief.ts contains:readIssueComments(issue, `Issue #${issue}`) -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/tools/edge-resolve.ts contains:await viewIssueWithClosingPullRequests(num, repo) -->
<!-- VINAYA:CLAIM: harness/kernel/adapters/tracker/github-issues/task-commands.ts contains:export function writeTaskByCommand( -->
Outside this folder, `tracker/github-issues/task-commands.ts` runs `gh issue` commands, and much other code runs `gh` itself, mostly for pull requests, runs and repository files: CLI commands, checks, the review loop, the pull request tools, gates, retrospecting, evals, parts of the kernel, `packages/log-sdk` and scripts. Search for `'gh'` to list them.

## When a request fails or the budget is spent

Nothing in this folder retries a failed request or waits for a budget to reset. What a caller sees depends on the function:

| Function | On failure |
| --- | --- |
| `resolveRepo`, `resolveOriginRepo`, `resolveGithubToken` | `null` |
| `queryIssueStates` | `''`; the error text is lost |
| `queryBacklogPullRequests` | `null`; the error text is lost |
| `readPullRequest` | `null` only when GitHub says there is no such pull request; otherwise throws |
| `readIssueTitles` | the numbers it could not answer are reported in `failure` |
| `assertTaskRepositoryReadable` | `TaskRepositoryUnreadableError`, carrying `gh`'s own error |
| `listMilestoneItems` | throws; `unreadable` or `unnumbered` for an answer it cannot use |
| `reconcilePullRequestComment` | `ambiguous` |
| `upsertPullRequestComment` | reports the failed read, then posts a new comment anyway |
| `readRateLimitReset` | `null` |
| `rateLimitMessage` | `resets in a few minutes` |
| `describeTokenBudgets` | returns text saying the token budget could not be read |
| `writeForgeSnapshot` | a 404 on the task Issue is recorded as not found; any other failed read throws |
| `forgeSnapshotCommand` | prints the error and exits with code 1 |
| the others that send a request | throws or rejects |

Some callers turn a rejection into an empty answer: `fetchForgeTasksByLabel` returns `[]`, and the provenance and task-reference reads return an empty map, also when there is no token.

<!-- VINAYA:CLAIM: harness/kernel/adapters/code-host/github/task-state-queries.ts contains:} catch { -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/tools/task-contract/forge/fetch-forge-facts.ts contains:response = null -->
<!-- VINAYA:CLAIM: harness/kernel/adapters/code-host/github/pull-request-comments.ts contains:onReadFailure(error) -->
A spent budget is an ordinary failure to these functions. `github-rate-limit.ts` lets a caller tell it apart:

<!-- VINAYA:CLAIM: harness/kernel/adapters/code-host/github/github-rate-limit.ts contains:export function isGithubRateLimitError -->
<!-- VINAYA:CLAIM: harness/kernel/adapters/code-host/github/github-rate-limit.ts contains:const when = reset === null ? 'resets in a few minutes' : `resets at ${formatResetUtc(reset)}` -->
- `isGithubRateLimitError` matches GitHub's primary and secondary wording in `gh`'s error text.
- `rateLimitMessage` says `GitHub rate limit (GraphQL)` or `(REST)`, then `resets at HH:MM UTC`, or `resets in a few minutes` for a secondary limit or an unknown reset.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/driver/developer-dispatch.ts contains:export class CodeHostBudgetsSpentError extends Error -->
<!-- VINAYA:CLAIM: harness/kernel/adapters/tracker/github-issues/github-tracker.ts contains:both GitHub budgets refused the read -->
Callers decide what follows. Some of the review loop's reads, those in `developer-dispatch.ts` that use its `readThroughEitherBudget`, try the other budget and throw `CodeHostBudgetsSpentError` when both refuse; others, such as the `readIssueComments` call in `review-gate-input.ts`, have no second route. Through the tracker, a task or comment read moves from REST to GraphQL on a spent budget, both refusing is `GitHubTrackerBudgetsSpentError`, and a write is sent once; [the GitHub tracker's note](../tracker/github-issues/README.md#deadlines-budgets-and-the-ci-snapshot) has the whole rule.
