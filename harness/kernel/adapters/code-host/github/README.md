# harness/kernel/adapters/code-host/github

Branches, pull requests and checks on GitHub. Belongs to the "Any Process, One Harness" project.

<!-- VINAYA:CLAIM: harness/kernel/adapters/code-host/github/milestone-pull-requests.ts contains:export async function listMilestoneItems -->
<!-- VINAYA:CLAIM: harness/kernel/adapters/code-host/github/milestone-pull-requests.ts contains:export async function readMilestoneItemCount -->
The Milestone deletion check reads GitHub's full attachment list and its combined Issue and pull request counts here.

<!-- VINAYA:CLAIM: harness/kernel/adapters/code-host/github/pull-request-comments.ts contains:export function postPullRequestComment( -->
Marked comments on a pull request use `postPullRequestComment`, which accepts the pull request reference and returns the posted comment's URL.

<!-- VINAYA:CLAIM: harness/kernel/adapters/code-host/github/pull-request-comments.ts contains:export function reconcilePullRequestComment( -->
<!-- VINAYA:CLAIM: harness/kernel/adapters/code-host/github/pull-request-comments.ts contains:sha256Hex(comment.body) === identity.payloadDigest -->
`reconcilePullRequestComment` looks for the same body from a trusted author when the result of a post is uncertain.

## Combined requests

A request that asks for several tasks at once, or for tasks with their pull requests, has no operation in the tracker contract, and splitting it would send more requests. Each is built and sent here, as one request; the process that asks reads the answer.

<!-- VINAYA:CLAIM: harness/kernel/adapters/code-host/github/forge-facts-queries.ts contains:export function queryForgeFacts( -->
<!-- VINAYA:CLAIM: harness/kernel/adapters/code-host/github/forge-facts-queries.ts contains:export function queryIssuesByLabel( -->
`queryForgeFacts` asks for each task's Issue, branch and pull requests, and `queryIssuesByLabel` for the tasks under one label.

<!-- VINAYA:CLAIM: harness/kernel/adapters/code-host/github/task-pull-request-queries.ts contains:export function queryClosingPullRequests<T>( -->
<!-- VINAYA:CLAIM: harness/kernel/adapters/code-host/github/task-pull-request-queries.ts contains:export function queryCrossReferencingPullRequests<T>( -->
<!-- VINAYA:CLAIM: harness/kernel/adapters/code-host/github/task-pull-request-queries.ts contains:export function queryIssueTitles<T>( -->
`queryClosingPullRequests` and `queryCrossReferencingPullRequests` ask, for several Issues, for the pull request that closed each or those that mention it. `queryIssueTitles` asks for their titles and labels.

<!-- VINAYA:CLAIM: harness/kernel/adapters/code-host/github/task-state-queries.ts contains:export function queryIssueStates( -->
<!-- VINAYA:CLAIM: harness/kernel/adapters/code-host/github/task-state-queries.ts contains:export async function queryBacklogPullRequests<T>( -->
<!-- VINAYA:CLAIM: harness/kernel/adapters/code-host/github/task-state-queries.ts contains:export async function viewIssueWithClosingPullRequests( -->
<!-- VINAYA:CLAIM: harness/kernel/adapters/code-host/github/task-state-queries.ts contains:export async function queryClosingPullRequestStates( -->
`queryIssueStates` asks for the state of several Issues, and `queryBacklogPullRequests` for the pull requests of several. For one dependency edge, `viewIssueWithClosingPullRequests` gets the state, close reason and closing pull requests together, and `queryClosingPullRequestStates` whether one of them is open on the default branch.

<!-- VINAYA:CLAIM: harness/kernel/adapters/code-host/github/task-state-queries.ts contains:export function viewTaskCommentsWithClosingPullRequests( -->
`viewTaskCommentsWithClosingPullRequests` asks for one Issue's comments and its closing pull requests together, for a ruling on the task.

<!-- VINAYA:CLAIM: harness/kernel/adapters/code-host/github/pull-request-comments.ts contains:export function readPullRequestConversation( -->
`readPullRequestConversation` reads every comment of one pull request, page by page.

<!-- VINAYA:CLAIM: harness/kernel/adapters/code-host/github/branch-task-queries.ts contains:export function queryBranchTaskNumber( -->
`branch-task-queries.ts` holds the two requests that name the task of a checked-out branch, each run in the branch's directory and killed at its deadline.

## Reading one task

The read of one task goes through the tracker; `task-read.ts` holds what it needs from GitHub beside that. The single-task read answers "Not Found" both for a task that does not exist and for a repository the token cannot see, so after such an answer one request lists one task of the repository: a list means the task is missing, anything else is a failed read carrying `gh`'s own error. A task that is found, and a read from the run's saved copy, send nothing more.

<!-- VINAYA:CLAIM: harness/kernel/adapters/code-host/github/task-read.ts contains:['api', `repos/${repository}/issues?per_page=1`] -->

A pull request number is answered from the response the tracker's own request got, through either budget.

<!-- VINAYA:CLAIM: harness/kernel/adapters/code-host/github/task-read.ts contains:export function pullRequestCapture( -->
