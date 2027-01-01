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
