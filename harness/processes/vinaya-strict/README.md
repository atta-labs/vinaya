# harness/processes/vinaya-strict

The Vinaya process: its roles, Flows, gates and evaluations. Belongs to the "Any Process, One Harness" project.

The Engine runner stamps its Log events with the loaded process identity
(id, version and loader digest) and runner `vinaya-engine`. The runner version
comes from the `@attalabs/vinaya-engine` package's own `package.json`.
It sets the producer identity environment before creating its Log sink;
the header's runtime retains its existing meaning. It also stamps which flow
ran: `flow.id` is the chosen Flow file's own `id` and `flow.version` the flow
key the run chose (`v1`, `v2`), so the two flows are compared from the Log.

The process declares its flows under `flows` in `process.yaml`, by key, with
`default_flow: v2`. A run chooses one with `vinaya task run --flow <key>`
(the Engine runs a task) and records it in
`<runtimeDir>/engine-runs/<task>/flow.json`, so a resume continues the same
flow and refuses a different one.

The v2 flow reads an open pull request's mergeability in its reconcile step: a
conflicting one is recorded and sent to the Developer as its first turn, and
its `prove-conflict-repair` step proves the Developer's merge (a published
head containing the fetched default-branch tip, no unresolved index
entry, a clean merge with the default branch fetched again, a `MERGEABLE`
pull request) before any local check or reviewer judges it
(`harness/processes/vinaya-strict/loops/dev-review/loop.md`, "Version 2: a conflict re-entry starts with the
Developer"). The proof then decides what the approvals the conflict was
recorded with cover: when the pull request's own patch (zero-context, from
each head's own merge base with the fetched tip) is unchanged and no other
review input moved, `classify-approval-carry` routes to the live check and then
the ready push on the repaired head, with no review, scan or local check and the
review round unchanged; when only the own patch changed, both reviewers judge the interdiff
against the approvals (`harness/processes/vinaya-strict/loops/dev-review/loop.md`, "Version 2: approvals across a
proven repair").

The v2 flow runs the round's selected tests as the `run-round-tests` step, in
parallel with both reviewers and on the head they were dispatched against;
`validate-reviewer-outputs` joins all three.
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/v2/dev-review-v2.flow.yaml contains:action: vinaya.v2-run-round-tests -->
When the default branch asks for small test rounds, a task that does not touch
`.github` runs them before the reviewers instead: a blocking failure is a red
local gate, so no reviewer starts and there is no `T1` finding, and the step
beside the reviewers records that result.
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/v2/review-order.ts contains:export async function reviewOrderOf( -->
The step records one of five outcomes (`passed`, `failed`, `none`, `timed_out`,
`unavailable`) and exits zero for each. Only `failed` reaches the Developer: it
turns the code reviewer's approval into a request for changes with one blocking
finding, `T1`, naming the first failing test at its `file:line`, and the
Developer's prompt carries the failure excerpt.
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/executing/actions.ts contains:function foldRoundTestFailure( -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/executing/developer-prompt.ts contains:export function roundTestFailureOf( -->
The other four outcomes are logged with their reason and the round is assessed
as before; required CI stays the backstop. See
`harness/processes/vinaya-strict/loops/dev-review/loop.md`, "Version 2 runs the
round's selected tests beside both reviewers".

A pull request that changes how the process works must raise `version` in
`process.yaml` to a higher semantic version. The files that count are
`process.yaml` itself (any change other than its `version` line), the flow
file it names under `flow` (or every flow file it names under `flows`), the `doctrine.md`, `grants.yaml` and
`output.schema.json` of every role folder it names under `roles`, and
`executing/actions.ts`, the action and decision bindings. The registered
check `atta-labs/process-version-bump` enforces this on pull requests that
change files in this folder: it passes and says it skipped when no governed
file changed, and it treats any state it cannot decide, such as a missing or
non-semantic version, as an error rather than a pass.
