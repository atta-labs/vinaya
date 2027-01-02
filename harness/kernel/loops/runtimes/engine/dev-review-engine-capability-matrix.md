# Engine runtime and provider capability fit — the capability matrix and its decision record

Status: draft

Scope: whether every capability the engine-backed developer-review workflow
needs fits the decided consumption boundary, who owns it, and what each
provider adapter must supply. It judges fit and names gaps. It does not
choose another packaging, runtime, orchestration framework or
provider-specific core, changes no production behavior, and designs no fix
for a gap it names. The governing contract is
`harness/processes/vinaya-strict/loops/dev-review/dev-review-engine-state-machine.md`, the
authority for the Engine design; it carries forward revision 17 of the earlier
"Tech spec — Developer-review on Vinaya Engine", named here as history. The
workflow it judges is the review-loop specification; the behaviors it traces to are
`harness/processes/vinaya-strict/loops/dev-review/dev-review-invariants.md`'s register; the
confinement facts come from `harness/kernel/isolation/isolation.md`.

The data lives in
`harness/kernel/loops/runtimes/engine/dev-review-engine-capability-matrix.json`. Its
conformance test,
`harness/kernel/loops/runtimes/engine/dev-review-engine-capability-matrix.test.ts`,
keeps the data mechanically complete. The structured matrix and that test
are the acceptance surface; this file explains them and claims nothing they
do not hold.

## The decision

<!-- VINAYA:CLAIM: harness/kernel/loops/runtimes/engine/dev-review-engine-capability-matrix.json contains:"id": "workspace-engine+injected-executor", -->
Vinaya runs its own engine package, `@attalabs/vinaya-engine` in
`packages/vinaya-engine`, through its injected-executor seam. The package
holds the flow compiler and the executor. That boundary is fixed. Every
runtime row records it, cites the engine source in this repository with a
line anchor, and concludes `fit` or a named gap.

Public start and resume accept a caller-supplied executor:
`public-run-control.test.ts` starts a steps-shaped Flow through the public
start with a caller-supplied executor, halts it through public run control,
reads its checkpoint, resumes it through the public resume without re-running
a finished step, cancels a second run, and finds the same lifecycle events
and checkpoint transitions as under the built-in executor, importing only
the package's public exports. That test is the delivered evidence for
cutover gate 16, and the Engine run-control boundary registry row names it. The
matrix lists it as a consumer proof, never as engine source: it sits outside
the package and reaches it only through the public exports, so a runtime row
also cites the package file that does the work.

The capabilities already established by the matrix remain fit: Flow and
Plan compilation, the injected graph executor, fan-out and join,
checkpoint-backed continuation, halt and resume without replay, a typed
paused outcome for human input, the live event stream, cancellation of a
live child, typed run outcomes, refusal of an undeclared role or action, the
subscription-login invocation seam, and redaction of observed and persisted
output. Their limitations remain caller obligations:

- **Legs of one run are serialised by the caller.** The runtime cannot stop
  two concurrent resumes of one run; Vinaya's one-driver-per-task lock is
  what does.
- **Resume carries no input value.** A human decision reaches the resumed
  node through Vinaya's prepared inputs, read by the injected executor.
- **A node in flight at a halt runs again on resume,** and the runtime keeps
  no effect ledger, so every effect inside a node is keyed and reconciled by
  Vinaya's effect executor.
- **The package is private and unpublished.** It is versioned with this
  repository, and a checkpoint records the package version that wrote it.
- **Runtime outcome reasons are coarser than Vinaya's terminal outcomes**
  and there is no cancelled reason; the mapping is Vinaya's.

## Ownership

Four owners, one per row:

| Owner | Owns |
| --- | --- |
| `engine` | Flow and Plan representation and validation; the engine package. |
| `engine-runtime` | The LangGraph-backed runtime: scheduling, checkpoint-backed continuation, halts, joins, streaming and cancellation. |
| `vinaya` | Prepared inputs, legal transitions, review validity, convergence, budgets, terminal meaning, governed effects, Operator controls, Log production, and the five core ports. |
| `provider-adapter` | Invocation, session translation, sandbox, tool registration, structured output parsing, streaming, cancellation, usage and normalized errors, per adapter. |

The framework executes the graph; Vinaya owns policy, effects, review
semantics and the Log. A row never lets one stand in for the other.

## One core contract for every adapter

The core is the five ports — `AgentRuntime`, `ToolCatalog`,
`SourceProvider`, `EffectExecutor`, `RunControl` — plus one node contract,
role grants and subscription-only login. No core row names a vendor. Every
adapter, today `claude-code` and `codex` and any future one, fills the same
eleven required adapter capabilities exactly once: invocation, structured
output, event stream, session continuation, tool registration, tool grants,
unattended permissions, cancellation, usage, normalized errors and role
context. A capability only one provider has is recorded as a
provider-specific cell owned by that adapter (Claude Code's lifecycle hooks,
Codex's protected paths), never as a core field.

Every adapter cell cites that adapter's own CLI or sandbox documentation.
The OpenAI Agents SDK guides and the Claude API platform pages describe
other products; they ground pattern rows only (code-orchestrated control,
the trace hierarchy) and never an adapter cell.

One adapter cell is a named gap. **GAP-ADP-01, Codex cancellation
semantics undocumented** (owning layer: the Codex provider adapter): the
runtime's process termination stops a `codex exec` child, but the cited
Codex sections say nothing about interrupting a run or what a resumed
session holds afterwards. It stays unaccepted until a primary Codex source
covers it.

## Confinement

One confinement row per adapter and platform names the vendor sandbox, the
refusal when confinement is missing or fails on first use, and publication
through the tools the driver runs:

| Adapter | Platform | Vendor sandbox | Refusal |
| --- | --- | --- | --- |
| Claude Code | macOS | Built-in sandbox, Seatbelt | `failIfUnavailable` ends a run whose sandbox cannot start; an unwritable settings file refuses before spawn. |
| Claude Code | Linux | Built-in sandbox, bubblewrap and socat | Refuses before spawn when `bwrap` or `socat` is missing; `failIfUnavailable` as on macOS. |
| Codex | macOS | `workspace-write`, Seatbelt, network proxy | Refuses before spawn when the sandbox, proxy or staged `CODEX_HOME` is unavailable, or staging fails. |
| Codex | Linux | `workspace-write`, bwrap and seccomp, network proxy | Refuses before spawn when `bwrap` is missing. |

On every row the worker holds no forge credential and publishes, opens and
reads its pull request and runs checks only through `publish_changes`,
`open_pull_request`, `update_pull_request_body`, `refresh_evidence`,
`read_pull_request` and `run_checks`, run by the driver outside the sandbox.

Three confinement gaps are named, each with its owning layer, and none is
designed away here:

- **GAP-CONF-01, driver-run code executes outside the sandbox** — owning
  layer: the Vinaya driver's governed effects and driver-run tools.
  Publication and checks run with the driver's authority, including
  repository hooks and checks the worker's own commits can change.
- **GAP-CONF-02, tool-socket reach between processes of the same user** —
  owning layer: the Vinaya tool catalog's driver-run tools server.
  Confinement hides the socket root from sandboxed tool calls only; an
  unconfined process of the same user can still reach another task's
  socket.
- **GAP-CONF-03, the copied Codex login** — owning layer: the Codex provider
  adapter's session and credential staging. The copied `auth.json` is a
  durable bearer token any repository command the confined Codex runs can
  read.

## Sources

Every citation carries a pinned source and a section anchor. Engine sources
are paths in this repository with a line anchor; other in-repo sources are
GitHub blob URLs at a full commit with a line anchor; in-repo
spec anchors are real headings of that spec. Documentation pages are cited
by the section headings read from the live pages on 2026-10-06, never by a
summary of them. Each row also traces to the invariant register's product
guarantees and named defects it bears on, or says why it has none.

## Declared differences in the adapter conformance suite

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/integration/conformance/unit/adapter-contract.ts contains:export const ADAPTER_CONTRACT_CASES: readonly AdapterContractCase[] = [ -->
The shared adapter-conformance suite,
`harness/processes/vinaya-strict/integration/conformance/unit/adapter-contract.ts`, runs one case list on
Claude Code and on Codex. Where the two adapters meet a case differently,
the difference is declared here, one row per case and adapter, citing the
matrix row that records it. **Supported** reads `no` for a difference the
adapter does not cover: the case still runs against it, and the row's named
gap stays open. `harness/processes/vinaya-strict/integration/conformance/unit/adapter-contract.test.ts` keeps
this table equal to the suite's own declarations, and the live run's report
lists the rows for the adapter it ran.

| Case | Adapter | Matrix row | Supported | Difference |
| --- | --- | --- | --- | --- |
| `catalog-listing` | Claude Code | `AD-CC-05` | yes | Registered by a strict, controller-written MCP configuration file; the session fails at start when its init event reports the server skipped or failed. |
| `catalog-listing` | Codex | `AD-CX-05` | yes | Registered as a required MCP server table in the task-scoped configuration home, so a server that cannot start fails the session. |
| `result-delivery` | Claude Code | `AD-CC-02` | yes | The schema is passed inline with `--json-schema`; the result is read only from the terminal `result` event's `structured_output`. |
| `result-delivery` | Codex | `AD-CX-02` | yes | The schema is a file passed with `--output-schema`; the result is the final agent message, read only when the turn completes. |
| `cancellation` | Claude Code | `AD-CC-08` | yes | The interrupted turn records no result; a resume continues from the next prompt. |
| `cancellation` | Codex | `AD-CX-08` | no | Codex documents no interrupt semantics for `codex exec`, nor what a resumed session holds for an interrupted turn; the runtime's process termination is the only cancellation. |
| `reviewer-resume-refused` | Claude Code | `AD-CC-04` | yes | A Claude session resumes with `-p -r <session>`; the reviewer refusal stops that argv being built. |
| `reviewer-resume-refused` | Codex | `AD-CX-04` | yes | A Codex session resumes with `exec resume <session>`; the reviewer refusal stops that argv being built. |
| `role-context-developer` | Claude Code | `AD-CC-11` | yes | Claude Code loads `CLAUDE.md`, which imports `AGENTS.md`; the prompt is read from standard input in print mode. |
| `role-context-developer` | Codex | `AD-CX-11` | yes | Codex loads `AGENTS.md` itself; role context is the prompt, read from standard input after the trailing `-`, plus the task-scoped configuration home. |
| `host-readiness` | Claude Code | `CF-CC-LINUX` | yes | The readiness probe is one short print-mode turn asked to run the probe command in the dispatch's own sandbox, retried once when no command ran. |
| `host-readiness` | Codex | `CF-CX-LINUX` | yes | The readiness probe runs the probe command through `codex sandbox` and starts no model. |

## Running the test

```
bun test harness/kernel/loops/runtimes/engine/dev-review-engine-capability-matrix.test.ts
```

It prints the matrix-row, owner, fit, gap, provider, confinement-row,
confinement-gap and citation counts. Empty owner cells, citations lacking a
pinned source plus section anchor, and adapter cells citing the OpenAI Agents
SDK or the Claude API platform pages must all read zero.

## Changing this matrix

A change to the engine package moves its line anchors: re-read each cited
engine source, update every engine line anchor together, and re-judge each
runtime row. A new adapter is a new entry in `adapters` and one cell per required
capability; parity fails until every cell exists. A gap closes only when a
cited primary source shows the capability, and the row then reads `fit`
with that citation.
