# harness/kernel/adapters/tracker

Adapters for task trackers. Belongs to the "Any Process, One Harness" project.

- `tracker.ts` — the asynchronous tracker contract, stated in [`tracker.md`](tracker.md).
- `memory-tracker.ts` — an in-memory tracker that implements the whole contract.
<!-- VINAYA:CLAIM: harness/kernel/adapters/tracker/tracker-conformance.ts contains:export function runTrackerConformance( -->
- `tracker-conformance.ts` — the shared adapter suite, including group lifecycle, task queries, label counts and exact timestamps for task edits, comment posts and label additions.
<!-- VINAYA:CLAIM: harness/kernel/adapters/tracker/resolve-tracker.ts contains:return createGitHubTracker({ ...options, repository }) -->
- `resolve-tracker.ts` — constructs the tracker for a named repository and forwards its request options.
<!-- VINAYA:CLAIM: harness/kernel/adapters/tracker/resolve-tracker.test.ts contains:keeps two repositories apart -->
- `resolve-tracker.test.ts` — checks repository isolation and resolver options.
<!-- VINAYA:CLAIM: harness/kernel/adapters/tracker/memory-tracker.test.ts contains:runTrackerConformance( -->
- `memory-tracker.test.ts` — runs the tracker conformance suite against the in-memory adapter.
- `github-issues/` — the GitHub Issues adapter's folder.
