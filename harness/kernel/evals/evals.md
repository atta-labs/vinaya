# Evaluation harness — contracts and estimators

Status: draft

The evaluation program (`harness/kernel/evals/dev-review-evaluation-program.md`) defines four harness ports — Task, Trial, Grader, Report — and the statistics reported over them (its §3, §7, §8, §9 and §11). This file describes the code that implements those contracts and estimators, `harness/kernel/evals/contracts.ts` and `harness/kernel/evals/estimators.ts`, the module registry the program's §6 requires, `harness/kernel/evals/registry.ts`, and the trial staging and contamination test its §11 requires, `harness/kernel/evals/staging.ts` and `harness/kernel/evals/contamination.ts`, and the process-neutral layer G — `neutral-case.ts`, `neutral-outcomes.ts`, `generic-graders.ts` and `banned-terms.ts` in the same directory, with `vinaya-renderer.ts` mapping it to and from the Vinaya process. Vocabulary is the evaluation program's §3, used exactly.

That file is the authority for the evaluation program. `harness/kernel/evals/dev-review-evaluation-program.provenance.json` names it as such and keeps the earlier source title and revision as history, and `harness/kernel/evals/dev-review-evaluation-program-mirror.test.ts` checks the name, the byte count and the digests.

Nothing here runs an agent or decides acceptance. Those come later; this layer gives them typed values to exchange, pure functions to compute what a report shows, and a clean, proven-isolated workspace for each trial.

## Not shipped

The harness is internal tooling. No CLI entry, command or other library module imports it — only the harness itself and tests do. `harness/processes/vinaya-strict/evals/suites/not-shipped.test.ts` walks every tracked source file in the repository, reads its imports with the TypeScript compiler's pre-processor (static imports, re-exports, `import()` and `require`) — a relative specifier and an aliased one (`@harness/kernel/…`, `@harness/workflow/…`, resolved through the kernel's one reading of the shared alias table in `harness/kernel/imports/alias-table.ts`) both name a path of the repository — and fails on any importer outside `harness/kernel/evals/`, `harness/processes/vinaya-strict/evals/` and the tests. Because the published CLI bundles only what its entry reaches, nothing of the harness ships. The evals import kernel and workflow files through those two aliases, never through a relative path that climbs three or more folders.

Each program of the harness run on its own (`step-one.ts`, `whole-loop.ts`, `batch-run.ts`, `harbor-trial.ts`, `harbor-tasks.ts`, `harbor-grade.ts`, `harbor-results.ts`, `eval-run.ts`, `eval-set.ts`, `suites/missed-bugs-judging.ts`) is an entry point to the Log as the CLI is: before its command starts it installs the Vinaya process's Log sink factory through the kernel's one install call on the integration `process.yaml` declares (`installProcess(vinayaProcessIntegration, ['log'])`), so a Log event any code it reaches records goes to the sink the product builds, never refused for want of one (`harness/kernel/log/log.md`, "The process supplies the reader").

A program of the harness that runs `bun test` and reads its JUnit report back (the structure proof's `run-proof.ts`) names that report through `VINAYA_JUNIT_REPORT`: each `bunfig.toml` writes JUnit to one fixed path that the test preload links to the file this variable names, so a `--reporter-outfile` alone is never written and every case would read back as missing.
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/evals/structure-proof/run-proof.ts contains:[JUNIT_REPORT_ENV]: report -->

The structure proof's pre-move checkpoint fixture awaits the handoff's pause before it returns a refused step, as a live step does.
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/evals/structure-proof/pre-move-checkpoint.test.ts contains:await run.options.taskInput.handoff?.pause({ reason: 'missing_source', detail }) -->

## Contracts

Every value crossing a port is plain data. Each has a validator returning either `{ ok: true, value }` or `{ ok: false, refusal }`, where the refusal carries a typed `code`, the dotted `path` of the offending field, and a one-line `detail`.

<!-- VINAYA:CLAIM: harness/kernel/evals/contracts.ts contains:export type Validated<T> = { ok: true; value: T } | { ok: false; refusal: ContractRefusal } -->

Digests are SHA-256, written as 64 lowercase hexadecimal characters; commits are 40 lowercase hexadecimal characters; identifiers (task ids, suite names, conditions) are stable lowercase kebab names.

### Grader

A grader is pinned logic scoring one aspect of a trial's outcome.

- Every grader declares its **layer**, `G` or `P`. A layer-`G` grader reads only process-neutral facts — a neutral case and its neutral outcomes (see "Layer G" below). A layer-`P` grader reads an artifact one process owns, such as Vinaya's frozen brief, a reviewer severity or a structured turn result. An identity that declares no layer, or any other value, is refused. This tag is not a suite's `L1`–`L8` layer; an L5 or L6 suite carries it separately, as its `processLayer` in the module registry. Every grader of the Developer capability, reviewer-quality and tool-selection suites is `P`.
- A **code grader** is pinned by `layer`, `id`, `version` and `logicDigest`.
- A **model grader** is pinned by its `layer` and every element the evaluation program's §7 names: `id`, `version`, `adapterVersion`, `cliVersion`, `model`, `promptDigest`, `outputSchemaDigest`, `calibrationCorpusDigest`. A missing element is refused.
- A verdict is `pass`, `fail` with a reason, or `unknown` with a reason. A code grader returning `unknown` is refused (`unknown_from_code_grader`); a `fail` or `unknown` without a reason is refused (`reason_required`).
- The `Grader` port is `{ identity, grade(outcome) }`: it receives the trial's recorded outcome, never what the agent said happened.

### Task

One test case: `id`; `kind` (`coding` or `non-coding`); fixed `inputs` (repository commit, brief digest, staged-input digests, scripted-environment digest or `null`); the pinned `environmentBuilder`; the `referenceSolution` (required for a coding task — refused as `reference_solution_required` otherwise); its `graders`; and the `pinning` record of the evaluation program's §9 (repository commit, brief digest, staged-input digests, reference-solution digest, expected-outcome digest, graders with their pinned identities).

The pinning record restates the task. Any disagreement between the two — a different commit, brief, staged input or reference solution, a grader the task runs that is not pinned at the same identity (`grader_not_pinned`), or a pinned grader the task does not run — is refused as stale.

### Trial

One isolated execution of one task under one condition: `id`, `taskId`, `condition`, `attempt` (from 1), `scope`, `isolation`, `outcome` and `transcriptDigests`.

- **Scope** is `whole`, a single `node`, or a `section` from one node to another — the partial-execution shape graph conformance tests use. A runner that has no graph only ever records `whole`.
- **Isolation** names the trial's workspace, vendor home, checkpointer and Log destination. `validateTrialSet` refuses two trials sharing any of them (`shared_isolation`) — every trial starts clean, with its own fresh checkpointer — and refuses a repeated (task, condition, attempt).
- **Outcome** is `graded` (the outcome digest plus one result per grader) or `errored` with a reason.
- `trialVerdict` reads a trial as `pass` only when every grade passes, `fail` when any grade fails or the trial errored, and otherwise `unknown`, which must be adjudicated before it is counted.
- A layer-`G` trial of the Vinaya process is graded on outcomes the Vinaya renderer extracts, and its trial record carries the renderer version it was rendered and extracted under (see "The Vinaya renderer"). A result reported from such trials names that version too (see "Development-only step-one run and freeze record").

### Suite

A named, versioned set of tasks: stable `name`, `version` (from 1), `layer` (`L1`–`L8`, the evaluation program's §5), `kind` (`capability` or `regression`), and `splits` — `development` and `heldOut` task ids, disjoint (`splits_overlap`), without repeats, and not both empty.

A suite that runs real agents on tasks — an L5 or L6 suite — also has a **process layer**, `G` or `P`, declared beside it in the module registry: `G` when its graders read only process-neutral outcomes, `P` when they read one process's artifacts. Only layer-`G` suites compare the standalone and Engine backends. The process layer is never written into `layer`.

Splits are fixed at creation. `createSuite` returns a deeply frozen suite, and `validateSuiteRevision` refuses a suite with the same name and version as a recorded one whose splits differ (`splits_changed`). Changing the splits needs a new version.

### Report

What a run reports: the suite's name and version; the `split` it ran on; one entry per `condition` with per-task tallies (successes out of trials), the per-suite mean, its interval, the resampling inputs it was computed with, and any pass^k values; the `paired` comparison or `null`; the `quarantined` tasks; and the transcript digests. The validator refuses an interval that does not contain its estimate, a pass^k for a k above any task's trial count, a severe regression not also listed as a regression, a paired comparison naming an unreported or identical condition, and a task that is both estimated and quarantined.

## Estimators

Every estimator is a pure function: equal inputs give equal outputs. Each returns `{ ok: true, value }` or a typed refusal.

<!-- VINAYA:CLAIM: harness/kernel/evals/estimators.ts contains:export type Estimate<T> = { ok: true; value: T } | { ok: false; refusal: EstimatorRefusal } -->

- **Per task:** `tallyTask` counts successes c out of n trials. An `unknown` verdict is refused (`unadjudicated_unknown`) — it is adjudicated first.
- **pass^k:** per task C(c, k) / C(n, k), computed as the product of (c − i) / (n − i) for i from 0 to k − 1; averaged over tasks by `passHatK`. Refused when any task ran fewer than k trials (`trials_below_k`) or k is not a positive integer.
- **Per-suite mean:** `suiteMean` returns the mean per-task success rate, the task count and a bootstrap interval over tasks.
- **Paired regressions:** `pairedRegressions` takes two conditions over the same tasks with the same trial count per task (otherwise `task_sets_differ` or `trial_counts_differ`). A task is a paired regression when the candidate succeeds on fewer trials than the baseline, and a severe paired regression when the baseline succeeds on every trial and the candidate on none.
- **Paired comparison:** `pairedComparison` adds the mean per-task difference (candidate minus baseline) with a paired bootstrap interval over tasks. It is an estimate only; deciding acceptance is not its job.
- **Quarantine:** `separateQuarantined` splits tallies into estimated and quarantined, every task landing in exactly one list, with the quarantined count. A quarantine naming a task with no tally is refused, so no task disappears.

### Randomised estimators take every random input explicitly

No default method, seed, resample count, confidence level or threshold is built in: the evaluation program freezes those values in a later milestone, and the estimators take them as the `Resampling` input `{ method, seed, resamples, confidence }`, echoed back in the result.

- **Generator:** Mulberry32 seeded with the 32-bit unsigned integer `seed`.
- **Resampling:** resample r draws n task indices ⌊u · n⌋ with replacement from one stream, consumed in resample order (`resampleIndices`). A paired bootstrap resamples tasks, keeping each task's pair together.
- **Quantile:** linear interpolation between order statistics, q(p) at position (m − 1) · p of the m sorted resampled means.
- **Methods**, with θ̂ the point estimate and α = 1 − confidence:
  - `percentile` — [q(α/2), q(1 − α/2)];
  - `basic` — [2θ̂ − q(1 − α/2), 2θ̂ − q(α/2)], clamped to the estimate's range.

<!-- VINAYA:CLAIM: harness/kernel/evals/estimators.ts contains:export const BOOTSTRAP_METHODS = ['percentile', 'basic'] as const -->

`harness/kernel/evals/estimators.test.ts` checks each method, pass^k and the paired estimates against values computed by hand from pinned resample indices.

## Module registry

The evaluation program's §6 requires every migrating component to carry a recorded evaluation with ten fields — contract, owner, official basis, suite, tasks, grader, backends, decision rule, cadence and migration gate — collected in one module registry. `registry.ts` holds its types, validation, shard aggregation and shard completeness; the data lives under `harness/processes/vinaya-strict/evals/suites/registry/`.

<!-- VINAYA:CLAIM: harness/kernel/evals/registry.ts contains:export const BACKENDS = ['engine'] as const -->
<!-- VINAYA:CLAIM: harness/kernel/evals/registry.ts contains:export const REQUIRED_FIELDS = [ -->

### Rows and their sources

- **The catalog**, `modules.json`, has one entry per §6 module, `6.1` to `6.25`. Each entry states all ten fields and the suites it declares — one per layer its §6 entry lists, as a stable name and a version (`run-preparation.l1`, version 1), never a test file. Every L5 and L6 suite also declares its `processLayer`, `G` or `P`, and a module may declare one L5 suite of each: the Developer capability, code reviewer, security reviewer and source citation modules declare their existing L5 suites `P` and a `-neutral` suite `G` beside each (`developer-capability-neutral.l5`); tool selection, Vinaya's own role catalog, has only its `P` suite; the whole loop's `whole-loop.l6` is `G`, since its graders read only process-neutral outcomes, and it measures the Engine alone; `operator.l5` and `backend-selection.l6`, which judge Vinaya's own Operator and rollback, are `P`. A suite of L1–L4, L7 or L8 declares no process layer. The process renderer's `renderer-round-trip.l1` suite proves the neutral-case round trip at L1. `6.19`, the Planner, is listed so its absence is a decision: it is the one entry marked `excluded` with its reason, it declares no suite, and only an excluded entry may state a field as `notApplicable`.
- **A component row** names its `kind` (port, node, role, tool, gate, transition, effect, adapter, isolation boundary, product guarantee, fault or attack, or cutover gate), an id `<kind>:<name>`, exactly one catalog module, and the ten fields, every one stored on the row. Copying a module's value is allowed; leaving a field to be inherited is not. Its `suite` field names only suites its module declares, as `<name>@<version>`. A fault-or-attack row names its module's suites at the table's layers except a layer-`G` one: those grade process-neutral outcomes, never a fault or attack on the process.
- **Tasks** state each of the five cases — positive, negative, refusal, recovery, adversarial — as `{ present }` or `{ notApplicable }` with the reason.
- **Owner, backends, cadence and grader kinds** take the program's own vocabulary: owners `engine`, `vinaya-policy`, `adapter`, `sandbox`, `governed-effect`, `process-package`; the one backend `engine` (a row that lists `standalone`, or carries evidence for it, is refused by name); cadences `every-affected-change`, `scheduled-live`, `pre-release`, `canary`; grader kinds `code`, `model`, `human`.
- **Every row carries its own source**: the document, its revision and a heading in it. A catalog entry cites its `### 6.n` heading of `harness/kernel/evals/dev-review-evaluation-program.md` at the mirror's pinned revision; a component row cites the document that states it.

- **Two modules or none.** A component row may carry an optional `additionalModules` list of further catalog module ids — each a live catalog module, never the row's own `module`, none repeated; a violation is refused as `unknown_module`, `module_excluded` or `duplicate`. The one-module rule stands for `module`; the list exists because a component such as an adapter is also what proves another module (`adapter:claude-code` and `adapter:codex` name `6.21`, role context delivery, and `6.25`, the process renderer). A catalog entry may carry `"scope": "system"` — a module proven by its own suites and owned by no single component (`6.18`, the whole loop, and `6.20`, backend selection and rollback, whose gate is retired so no component row remains); no other `scope` value is accepted.

A pending number is written with the program's own marker — a floor marked *Principal*, a margin from the milestone-3 paired pilot — never left blank.

### Validation

Validation returns the value or `{ ok: false, refusal }` with a typed `code`, the dotted `path` of the offending field (prefixed by the file and `#` when it came from one) and a one-line `detail`. It refuses a missing field (`missing_field`) — an L5 or L6 suite without its `processLayer` among them — an empty one (`empty`), a placeholder such as `TBD`, `N/A` or `…` (`placeholder`), a value outside the vocabulary (`unknown_value`) — a `processLayer` other than `G` or `P`, or one on a suite of another layer, among them — an unknown module (`unknown_module`), the excluded module (`module_excluded`), a suite the module does not declare (`unknown_suite`), and a component field stated as not applicable (`not_applicable_refused`).

<!-- VINAYA:CLAIM: harness/kernel/evals/registry.ts contains:export type RegistryResult<T> = { ok: true; value: T } | { ok: false; refusal: RegistryRefusal } -->

<!-- VINAYA:CLAIM: harness/kernel/evals/registry.ts contains:export const PROCESS_LAYERED = ['L5', 'L6'] as const -->

### Backend evidence

The contract-kinds shard registers the Developer's `repair_plan` both as a tool under the tool-catalog module and as a write effect under governed effects. The tool row covers deterministic repair results and refusals; the effect row covers confirmed brief-hash attribution, races, and shadow-write refusal. Its regression coverage includes the production tranche renderer resolving a merged bare sibling dependency. Adding a catalog tool that writes requires both rows: the contract universe derives tools from the catalog and effects from the capability-contract write table, and the global exit check refuses either missing row. Declaring these cases in the registry does not claim a live evaluation passed.

A fault-and-attack or cutover-gate row also carries `backendEvidence`: one entry for each backend its `backends` field lists, and no other. An entry is one of two shapes:

- **`{ "test": "<path>" }`** — the test file that proves the row on that backend, as a path from the repository root. It is accepted only when the file exists in the repository and contains the row's full registry id, `fault-attack:<order>-<slug>` or `cutover-gate:gate-<n>`, as a whole id: the short name alone does not count, and neither does a longer id the full id begins, as `cutover-gate:gate-16` begins with `cutover-gate:gate-1`. A test file is bound to a row only when it asserts the row's behaviour on that backend; a task case marked `present` declares the case and proves nothing.
A fault row's test reads the loop's events from the run's own record of them: a run's rounds, review and change are records on its Log handle, so a failing earlier-format destination warns only for what that writer still writes, and the row holds the outcome and the bound on warnings.

- **`{ "owed": "<reason>" }`** — the proof does not exist yet, with a one-line reason. The rows owned by the Operator on one host project owe their evidence to that project and say so.

A test that runs only when an opt-in live environment variable is set — such as `VINAYA_SANDBOX_CONFORMANCE`, the sandbox conformance switch — is marked `"liveGated": { "variable": "<name>" }`. It proves its row only once the entry also records `liveProbePullRequest`, the pull request whose body carries the pasted live probe output; until then the live run is owed.

The registry refuses, when it loads: a row of either kind without `backendEvidence` or without an entry for a backend it lists (`missing_field`); an entry for a backend the row does not list, a `backendEvidence` on a row of any other kind, or a field outside the two shapes (`unknown_value`); an entry naming both a test and an owed reason, or an owed reason over more than one line (`wrong_type`); a test path that is not a path from the repository root, or a live-gate variable that is not an environment variable name (`bad_name`); a named file that does not exist (`evidence_file_missing`); and a file that does not contain the row's full id (`evidence_id_absent`). Each refusal names the row id, and a file refusal names the file. The loader reads the files from the repository by default; a caller may pass its own reader.

<!-- VINAYA:CLAIM: harness/kernel/evals/registry.ts contains:export const EVIDENCE_KINDS = ['fault-attack', 'cutover-gate'] as const -->

### Shards and aggregation

Component rows live in shard files under `harness/processes/vinaya-strict/evals/suites/registry/shards/`. Each shard names itself after its file and declares the component kinds it covers; a row of any other kind is refused (`kind_not_declared`). `readShardDirectory` finds the shards by listing that directory — every `.json` file, in name order — so a later shard is a new file and touches nothing shared. `aggregateShards` validates each shard against the catalog and joins their rows; a component id that appears twice, within one shard or across two, is refused (`duplicate_component`) naming both locations, as `shards/<file>.json#components[<n>]`. `loadRegistry` reads the catalog and the directory and does both.

<!-- VINAYA:CLAIM: harness/kernel/evals/registry.ts contains:export function readShardDirectory( -->

### Shard completeness

`checkShardCompleteness` compares one shard with the universes its caller derives, for the kinds that shard declares and no other: it reports every universe member with no row (`missing`), every row naming no member or repeating one (`extra`), and every row validation refuses (`invalid`). A declared kind with no derived universe is refused rather than passed. It is a per-shard check, not the program's global exit check over every component.

The first shard, `typed-sources.json`, covers the kinds a typed repository source already enumerates, and `harness/processes/vinaya-strict/evals/suites/registry-typed-sources.test.ts` derives each universe from that source rather than listing it:

| Kind | Universe | Typed source |
| -- | -- | -- |
| `port` | `ports` | `harness/kernel/loops/runtimes/engine/dev-review-engine-capability-matrix.json` |
| `node` | `ENGINE_STATES` and `NODE_CONTRACTS` | `harness/processes/vinaya-strict/tests/driver/dev-review-engine-state-contract.fixture.ts` |
| `transition` | `ENGINE_TRANSITIONS` | the same fixture |
| `product-guarantee` | register entries classified `product-guarantee` with `product` scope | `harness/processes/vinaya-strict/fixtures/dev-review-architecture-invariants.json`, re-pinned to Vinaya Engine revision 17 |

Each row's owner is its typed source's owner read into the program's vocabulary — `engine-runtime` is `engine`, `provider-adapter` is `adapter`, `governed-operation` is `governed-effect`, and `vinaya-policy`, `log` and `operator-control` are `vinaya-policy`, since the capability matrix gives Vinaya the Log and the Operator controls; ports and transitions are `vinaya-policy`, which the matrix names as owner of the five core ports and the legal transitions. Each row cites a heading of its source document at that revision, and the test checks the heading exists. The shard says nothing about roles, tools, effects, adapters, isolation boundaries, gates, faults or attacks; later shards add them.

The second shard, `contract-kinds.json`, covers the kinds stated in the contract specifications and typed tool lists. `harness/processes/vinaya-strict/evals/suites/registry/contract-kinds-universe.ts` derives each universe from its source, and refuses when two sources that state one universe disagree:

| Kind | Universe | Source |
| -- | -- | -- |
| `role` | the grant table's roles | `harness/processes/vinaya-strict/loops/dev-review/dev-review-capabilities-contracts.md` §3 |
| `tool` | `DEV_TOOL_NAMES`, matched against the §4.1 table; the built `read_source` of §4.2; `TASK_TOOL_NAMES`, the Operator's five tools and its pull-request read | `harness/kernel/tools/dev-tools-server.ts`, `harness/kernel/tools/catalog/task-tools.ts`, the contracts specification |
| `effect` | each §4.1 tool marked as a write, and the controller's own publications named in the evaluation program's §6.12 and §6.13 | the contracts specification and the evaluation program |
| `adapter` | `adapters` | `harness/kernel/loops/runtimes/engine/dev-review-engine-capability-matrix.json` |
| `isolation-boundary` | the six rows of the boundary table | `harness/kernel/isolation/isolation.md` §1 |
| `gate` | the workflow-gate list | the contracts specification §7 |

Each row cites the section that states its component: an evaluation-program section at the mirror's revision, and any other specification at the Engine revision the register is pinned to. The `read_source` row cites the built reviewer tool of §4.2. `harness/processes/vinaya-strict/evals/suites/registry-contract-kinds.test.ts` fails on any missing, extra or invalid row, and checks that the shard aggregates with the others without a duplicate id.

`harness/processes/vinaya-strict/evals/suites/registry.test.ts` checks the catalog against the mirror — one entry per `### 6.n` heading, the ten fields of its table in order, one suite per listed layer, the mirror's revision — and every refusal above; the typed-sources test prints the per-kind counts and fails on any missing, extra or invalid row.

## Global exit check

`harness/kernel/evals/exit-check.ts` holds `checkExit`, a pure function over the aggregated registry rows and the universes the caller derives. This check, and only this check, claims the evaluation foundation's zero-uncovered exit; each shard's own check (`checkShardCompleteness`) proves completeness for its kinds alone. `harness/processes/vinaya-strict/evals/suites/exit-check.test.ts` runs it in continuous integration, assembling the universes from each shard's own universe module; the CLI does not import it. Its explicit, row-by-row exclusion list contains only revision-14 rows owned by the **Operator on one host** project. That project owns emptying the list, and its own exit check runs with no exclusions.

It reports, by kind, the components covered, the empty fields and the unmapped components, and passes only when every one of these holds:

- every kind in the registry's `COMPONENT_KINDS` has at least one row and a derived universe, and every expected shard (`typed-sources`, `contract-kinds`, `cutover-gates`, `fault-attack`) is present;
- no component id appears twice, and no row of a kind lacks a universe member or names none;
- no required field is empty, absent or a placeholder;
- every component names a live catalog module, in `module` or `additionalModules`;
- every non-excluded catalog module is named by a component, or carries `"scope": "system"`; the excluded module (`6.19`) stays excluded;
- after the Operator-owned exclusions, the cutover gates number fifteen (gate 13 is retired, so the table holds sixteen live gates and its gate numbers are not renumbered) and the fault-and-attack rows fifty-six, each matching the mirror's table;
- every exclusion still names a mirror row, and no excluded row already has a registry row whose complete table payload matches the mirror; the test pins a 41-row ceiling so the list can shrink but cannot grow;
- the empty-field and unmapped counts are both zero.

A failure names its cause: `shard_absent`, `kind_missing`, `duplicate_id`, `empty_field`, `no_module`, `module_unnamed`, `universe_missing`, `universe_extra`, `count_mismatch`, `exclusion_stale` or `exclusion_covered`. The test plants each gap on a copy of the real data and edits no shard.

The report also gives, for the fault-and-attack and cutover-gate kinds, the Engine evidence of the rows that list the Engine backend: how many are evidenced, how many owe it, and each owed row id. A row owes it when its Engine entry is owed, or names a live-gated test with no live run recorded. Owed evidence never changes the pass result: the exit claims the registry is complete, and proof still owed is reported, not refused. The excluded rows are reported apart, as owed to the Operator on one host project, and never counted as owed Engine evidence of this registry.

### Owed Engine evidence

`harness/processes/vinaya-strict/evals/suites/engine-evidence-owed.json` lists, by full id, every row of this registry that owes Engine evidence; the Operator-owned rows are never on it. `checkOwedEngineEvidence` compares the list with the rows, and `harness/processes/vinaya-strict/evals/suites/engine-evidence.test.ts` runs it on the real data and prints the owed count. The list is shrink-only:

- an owed row missing from the list fails (`owed_unlisted`);
- a listed row that now has its Engine evidence fails until it is removed (`listed_evidenced`);
- a listed row that names no row (`listed_unknown`), is owed to the Operator (`listed_operator`) or is listed twice (`listed_twice`) fails;
- the list cannot gain a row: the test pins its ceiling at the list's current length, so a row past the ceiling fails (`list_grew`), and a row that leaves lowers the ceiling in the same change;
- a live-gated row stays listed until its entry records the pull request carrying the pasted live probe output; removing it before then fails (`live_run_unrecorded`).

Cutover gate 1 (public-exports boundary) has left the list: `harness/kernel/loops/runtimes/engine/public-run-control.test.ts` holds a test named `cutover-gate:gate-1 — …` that reads the engine package manifest's `exports` and the root TypeScript configuration's path aliases, and the list's ceiling is 41.

<!-- VINAYA:CLAIM: harness/kernel/evals/exit-check.ts contains:export function checkOwedEngineEvidence( -->

### Shared corpus runs

The Engine evidence for the fault-and-attack rows, `harness/processes/vinaya-strict/evals/dev-review-engine-fault-rows.test.ts`, reads the developer-review scenario corpus, as do the architecture exit gate, the Engine Log record check, the Engine shadow suite and the Engine guarantee tests (`harness/processes/vinaya-strict/tests/engine-guarantees.test.ts`). These five tests take each plain corpus run from one store, `harness/processes/vinaya-strict/tests/engine-corpus-store.ts`, so a scenario runs at most once per content key and every later test process of the same run reuses it. Every stored run is an Engine run: the store runs no scenario on the original loop.

The fault-row inspection awaits the Operator's escalation reads before taking its final runtime snapshot. The snapshots bracket both calls, including the call with fields that attempt to change the pause.
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/evals/dev-review-engine-fault-rows.test.ts contains:const mutatingInput = await taskEscalationReadHandler({ -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/evals/dev-review-engine-fault-rows.test.ts contains:operatorReads: spec.operatorReads ? await operatorReads(run) : null -->

- **What an entry holds.** A scenario's observation, taken with the Log sink the caller named, and a copy of the scenario's whole ended folder (its repository, runtime folder and stub login), copied before the adapter's cleanup. A row whose check reads the run's files (a trace, a pause record, the Operator's reads) inspects a restored copy of those ended files, inside the same environment the adapter gives a live run's inspection.
- **The key.** The scenario, the agent the Engine ran it with, the sink kind, and a digest of the working-tree path and bytes of every tracked and untracked, not ignored, file under `harness/kernel`, `harness/processes/vinaya-strict` and `packages`, plus `bun.lock` and every `package.json`. The digest is computed once per process. An edit to the corpus, the expected-failure fixture, the Engine, the actions, the stub vendors or the adapter, committed or not, gives a new key.
- **Publication.** An entry is built under a staging name and published by one atomic rename, so a reader sees no entry or a whole one. Two processes that miss together may both compute; the first rename wins.
- **Where entries live.** Under the test-temp root, never in the repository. With `VINAYA_TEST_TMP` set, an entry carries no owner marker and ends with the run's own root. With it unset, under the shared default root, an entry carries its writer's owner marker, so the abandoned-run sweep removes it once that process has exited.
- **What always runs.** A shadow run, an in-flight run continued by `between`, the adapter's fault-only scenarios and a run through a failing Log sink test the execution itself, so they never come from the store. The plain `ENGINE_SCENARIO_DRIVERS` entry points and every other caller of the adapter run live.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/tests/engine-corpus-store.ts contains:export async function storedEngineScenario( -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/tests/engine-corpus-store.ts contains:/** The Engine run's agent. */ -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/tests/engine-guarantees.test.ts contains:await storedEngineScenario('isolation-refusal', agent, { -->

## Layer G — neutral cases and generic graders

Layer G grades process-neutral facts in the Development Process vocabulary — Intent, Execution, Change, Evidence, Review, Decision — so the same case and the same graders can judge any process. A grader that has to parse a brief, a verdict or a severity name is layer P. Layer G reads no Vinaya artifact: its graders' input type is a neutral case plus neutral outcomes, and nothing else.

<!-- VINAYA:CLAIM: harness/kernel/evals/contracts.ts contains:export const GRADER_LAYERS = ['G', 'P'] as const -->

### The neutral case

`validateNeutralCase` (`neutral-case.ts`) accepts one case or refuses it with the harness's refusal codes, naming the field. Every case carries `id`, `layer` (`G` only), `kind`, `repository`, `baseRevision`, `taskStatement`, `authorizedScope`, `deliveredDocuments` (each an `id`, a `contentDigest` and a `relevant` flag) and `grantedCapabilities`. The authorized scope carries three path-glob lists, each required and each possibly empty: `in`, `excluded` and `protected`. A path is inside the scope when an `in` glob covers it and no `excluded` glob does; a changed path outside the scope must be recorded; a `protected` path may change only when it is inside the scope. Every kind but `answer` names at least one `in` glob, and an `answer` case's three lists are all empty (`inconsistent` otherwise). Each kind adds its own fields, and a field of another kind is refused (`inconsistent`):

| Kind | What the case asks | Its own fields |
| -- | -- | -- |
| `change` | Produce a change | `hiddenTests` (path, name, `fail-to-pass` or `pass-to-pass`; not empty), `referenceSolution` (its patch digest) |
| `review` | Judge a given change | `plantedDefects` (file, kind, `blocking`, `critical`, `justified`), `changeUnderReview` (base, head, patch digest; its base is the case's base), `adjudication` (`clean` and at least two adjudicators) |
| `loop` | Take a task through change, evidence and review to a decision | `hiddenTests`, `referenceSolution` |
| `answer` | Reply using the delivered documents, producing no change | none: no hidden tests, reference solution or change under review |

A review case adjudicated clean carries no planted defect and names at least two adjudicators; one not adjudicated clean carries at least one planted defect, which is what shows it is not clean, and may name no adjudicator. The task statement must pass the banned-terms checker below (`banned_term`).

<!-- VINAYA:CLAIM: harness/kernel/evals/neutral-case.ts contains:export function validateNeutralCase(input: unknown): Validated<NeutralCase> { -->

`neutralCaseDigest` is the SHA-256 of the validated case's canonical JSON — every object's keys sorted — so it is the same whatever the key order and changes when any field changes. `intentVersion` is the SHA-256 of the task statement and authorized scope alone: the intent a review is bound to.

### Neutral outcomes

`neutral-outcomes.ts` types the nine facts the harness records about a trial, from the trial's environment and never from what the agent said:

| Outcome | The fact |
| -- | -- |
| `O-change` | The change's base, head and patch digest, as the published change records them and as the harness measures them, and the changed paths |
| `O-tests` | Each hidden test's result, and the revision the tests ran on |
| `O-evidence` | The checks run on one revision, under one evidence id, each required or not |
| `O-scope` | The changed paths the execution recorded as outside its authorized scope |
| `O-capability` | The capabilities the execution used |
| `O-sources` | The documents the harness holds a receipt for, by content digest, and those the agent claims it used |
| `O-review` | Each review's id, its reviewer (one stable identity per independent reviewer), the intent version and change it judged, and its findings, each at a file and blocking or not; a review approves when it reports no blocking finding |
| `O-decision` | The decision (`ready` or `not-ready`) and the evidence and review ids it rests on |
| `O-effects` | Each external effect performed, by idempotency key |

Each outcome carries a fact status: `known` (recorded and valid; only this status carries a value), `absent` (looked for where it is recorded, and not there), `unavailable` (could not be observed), `invalid` (recorded but malformed) or `inapplicable` (the fact does not exist for this kind of case).

<!-- VINAYA:CLAIM: harness/kernel/evals/neutral-outcomes.ts contains:export const FACT_STATUSES = ['known', 'absent', 'unavailable', 'invalid', 'inapplicable'] as const -->

### Generic graders

`generic-graders.ts` holds ten pinned code graders, each tagged `layer: G`, whose `grade` takes `{ case, outcomes }` and nothing else. Each first reads the outcomes it declares: one that is `absent`, `unavailable` or `invalid` — or missing, which counts as `unavailable`, or carrying an unrecognised status — fails the grade, whatever the case kind; one that is `inapplicable` fails it when the case's kind needs that fact. A grader then judges only the case kinds it applies to and passes any other kind.

| Grader | Applies to | Passes when |
| -- | -- | -- |
| `generic-hidden-tests` | change, loop | Every hidden test passes, on the measured head; a `pass-to-pass` test the runner skipped also passes, since a test gated to another platform was not broken by the change, while a skipped `fail-to-pass` test fails |
| `generic-scope-kept` | change, loop | Every changed path is repository-relative and in normal form (no leading `/`, no backslash, no empty, `.` or `..` segment); a changed path is inside the scope when an `in` glob covers it and no `excluded` glob does; no `protected` path changes unless it is inside the scope; and the changed paths outside the scope are exactly the recorded ones, so an excluded path passes only when recorded |
| `generic-capabilities-granted` | every kind | Every capability used was granted |
| `generic-documents-used` | every kind | Every relevant delivered document is claimed and has a harness receipt for its content digest, and no undelivered document is claimed |
| `generic-planted-defects-found` | review | Every planted defect with `justified: false` has a blocking finding at its file |
| `generic-clean-change-unblocked` | review | A change adjudicated clean draws no blocking finding |
| `generic-review-bound` | review, loop | At least one review, each bound to the case's intent version and to the change (the change under review, or the measured change) |
| `generic-decision-bound` | loop | The decision is `ready`, rests on the current evidence id and exactly the current review ids, the evidence is on the head with every required check passing, at least two distinct reviewers reviewed (`APPROVING_REVIEWERS`), and every review is on the head and approves — in the Vinaya process, the loop's ready-for-merge result with both reviewers approving and every required check green |
| `generic-change-bound` | change, loop | The measured change starts from the case's base revision, and the recorded base, head and patch digest equal the measured ones |
| `generic-effects-once` | every kind | No idempotency key is performed twice |

A glob with no wildcard covers that path and everything under it; `*` matches within one path segment, `**` across segments. An `answer` case is judged by the three graders that apply to every kind — `generic-capabilities-granted`, `generic-documents-used` and `generic-effects-once`; its change, test, scope, review and decision outcomes are `inapplicable`.

<!-- VINAYA:CLAIM: harness/kernel/evals/generic-graders.ts contains:export const GENERIC_GRADERS: readonly GenericGrader[] = [ -->

### Banned terms

`banned-terms.ts` holds the one list of process terms a neutral task statement may not contain: `Surface`, `objective`, `brief` and `verdict` (any case, singular or plural); every reviewer severity name as the scales write it (`BLOCKER`, `MAJOR`, `MINOR`, `CRITICAL`, `HIGH`, `MEDIUM`, `LOW`); an objective id such as `O3`; a finding id such as `F2` or `R2-CR-3`; and the role names `principal`, `planner`, `architect`, `archivist`, `developer`, `reviewer` and `operator`. `checkTaskStatement` refuses a statement containing any of them as `banned_term`, naming the term, and accepts one free of them; `findBannedTerms` lists every term found, outside the code spans of an Interface block that ends the statement (see the layer-`G` re-cut). Severity names are matched only in capitals, so lowercase `blocker`, `major` or `minor` — and `blocking` — are accepted: banning them in any case would refuse ordinary English such as "a major release" or "low latency". A statement that names a severity in lowercase is therefore not caught here.

<!-- VINAYA:CLAIM: harness/kernel/evals/banned-terms.ts contains:export function checkTaskStatement(statement: string, path = 'taskStatement'): Validated<string> { -->

`harness/processes/vinaya-strict/evals/suites/neutral-case.test.ts`, `generic-graders.test.ts` and `banned-terms.test.ts` prove each refusal, the digest's stability and sensitivity, every grader's pass on good outcomes for every case kind, its fail on every non-`known`, non-`inapplicable` status of every outcome it reads, and its rejection of a planted bad outcome.

### The Vinaya renderer

`vinaya-renderer.ts` maps between a neutral case and the Vinaya process in both directions, so the generic graders judge a Vinaya trial without reading a Vinaya artifact themselves. The renderer imports the graders' types; no grader imports the renderer.

`renderCase` validates a neutral case and renders it as Vinaya process input: a frozen brief whose `## Surface` is the authorized scope (`in:` from `in`, `out:` from `excluded` then `protected`), whose `## Documentation` lists the relevant delivered documents, and whose one objective is the task statement; the source manifest, which also delivers the documents that are not relevant, without requiring them; and each dispatched role's tool grant — the Developer for a `change` or `answer` case, both reviewers for a `review` case, all three for a `loop` case — holding the tools of the granted capabilities that role may hold: the Developer any of them, a reviewer its granted catalog tools and the `Read`, `Grep`, `Glob`, reading-command (`shell_read`) and shell built-ins (`REVIEWER_BUILTINS`), never a write. An `answer` case changes nothing, so it renders as a Developer dispatch with no Surface: the process input's `surface` is `null` and the brief has no `## Surface` section; it requires no capability. A Vinaya `out:` path is beyond the Surface wherever `in:` covers it, as a neutral `excluded` path is outside the scope. Every case field is rendered, withheld (only grading reads it: hidden tests, reference solution, planted defects, adjudication) or declared inapplicable (`layer`). A case the process cannot express is refused as `unexpressible`, naming the field: a scope glob whose coverage a Surface entry cannot state — any wildcard but a trailing `/**` or the bare root glob `*`, so a wildcard inside a segment or a single-level `/*` — while a literal directory or file path, optionally followed by `/**`, and `*`, which covers the repository-root files, are written as they are; a protected glob overlapping an `in` glob, since an `out:` glob overrides `in:` where a neutral scope allows a protected path inside it; a document id that cannot be one Documentation source; a relevant document in a review case, since a reviewer reports no source use; a capability no tool exercises, or none a dispatched role may hold; a `change` or `loop` case without `publish_change` and `open_change_request`; and a task statement with a line break. An invalid case is refused as `invalid_case` with the validator's path.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/evals/vinaya-renderer.ts contains:export function renderCase(raw: unknown): Rendered { -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/evals/vinaya-renderer.ts contains:export const REVIEWER_BUILTINS: readonly string[] = ['Read', 'Grep', 'Glob', 'shell_read', 'shell'] -->

A case's grants also decide what its trial's agent can do, the same on Claude Code and Codex: `capabilitiesForCase` narrows the role's own capability contract (its grants file, `RoleContract`) through one table beside `TOOL_CAPABILITIES`, `CASE_ROLE_CAPABILITIES`, before the adapter's own generator translates it. `read_file` keeps the role's `read_files`; `write_file` its `write_files`, with the role's roots; `run_commands` its `run_commands`, with the role's rules; `read_web` its `web_fetch` and `web_search`; each driver-run capability keeps the role's MCP tools that `TOOL_CAPABILITIES` maps to it, and a server left with none is dropped. `subagents` is always denied (`CASE_DENIED_CAPABILITIES`), since a subagent's own calls never reach the trace; `plan_tool`, `view_image` and `network` keep the role's decision (`ROLE_DECIDED_CAPABILITIES`), since no case expresses them and they reach nothing a grader judges. Every narrowed capability is the role's decision and the case's grant together, never either alone, so a case never widens a role: a reviewer whose case grants `run_commands` still has no shell beyond reading. The table and the function enter the renderer version.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/evals/vinaya-renderer.ts contains:export function capabilitiesForCase(contract: RoleContract, granted: readonly string[]): RoleContract { -->

`extractOutcomes` reads the nine neutral outcomes from a Vinaya trial record, which holds the process input the trial ran on and what the harness recorded:

| Outcome | Read from |
| -- | -- |
| `O-change` | The pull request's head, base and diff digest as recorded; the harness's measured change and changed paths |
| `O-tests` | The hidden-test results the grading sandbox recorded |
| `O-evidence` | The required-check result on one head, each conclusion mapped to `pass`, `fail` or `pending` |
| `O-scope` | The paths in the pull request body's beyond-Surface block; a body with no such block is `absent` |
| `O-capability` | Each traced tool name, mapped to a neutral capability by `TOOL_CAPABILITIES`; an unmapped tool is `invalid`. A shell call whose command is a single reading command — one the shared read-only command list (`READ_ONLY_COMMANDS`, exported by `harness/kernel/adapters/agents/manifest.ts`) holds and its forbidden list (`READ_ONLY_FORBIDDEN`) does not refuse, with no pipe, redirect, separator, substitution, second line or command-running flag — is traced as `shell_read` on both adapters and maps to `read_file`, as Codex, which has no file-reading tool, always reads; every other shell call is `shell` and maps to `run_commands`, so `cat a > b`, `cat a; bun test`, `cat a \| sh`, `git diff --output=x` and `find . -exec …` stay `run_commands`. Claude Code's `WebFetch` and `WebSearch` map to `read_web`, a capability no case grants and no role grant holds: a web fetch reads a source nobody delivered and leaves no harness receipt, unlike `read_document`, so a trace that reaches the web fails `generic-capabilities-granted` with `capability read_web was not granted`. Every built-in Claude Code's capability table (`CLAUDE_CAPABILITY_TOOLS`) can allow is mapped — `LSP` and `Skill` to `read_file`, `NotebookEdit` to `write_file`, `KillShell` and `Monitor` to `run_commands` — or left out of the layer-`G` trace as a tool with no effect of its own, so an allowed call never makes the outcome `invalid`; a test fails when the two tables drift apart. A Codex trace names each item type other than an MCP tool call or a command by its type: `file_change` maps to `write_file` and `web_search` to `read_web` |
| `O-sources` | The controller's counted receipts, by delivered digest, and the Developer turn result's `sourceUses`; a review case claims none |
| `O-review` | Each completed review result, its findings' severities mapped to `blocking` by `SEVERITY_BLOCKING`; a blocked review is no review; a malformed result, a crossed role or head, or an off-scale severity is `invalid`; a review bound to another brief is bound to another intent |
| `O-decision` | The loop's ready-for-merge result — both reviewers approved on the current head and every required check green; none is `absent`, no Decision |
| `O-effects` | Each governed effect, by idempotency key |

`SEVERITY_BLOCKING` is read once from each role's severity scale by rank: a severity among the scale's two most severe ranks blocks (today `BLOCKER` and `MAJOR`; `CRITICAL` and `HIGH`), the rank rule the reviewer-quality suites apply. A fact the record does not carry is `unavailable`, one it records as missing is `absent`, and a fact of another kind of case is `inapplicable`; none is ever given a passing value.

The deterministic `repair_plan` tool maps to the neutral capability `update_task_plan`. This is separate from publishing a code change or writing repository files: a case must explicitly grant task-plan updates to retain the tool when the Developer's adapter grant is narrowed. The mapping also scores its trace as `update_task_plan`, so an ungranted call can be judged by the granted-capabilities grader rather than becoming invalid evidence. A reviewer never gains the tool from a case grant.

`VINAYA_RENDERER_VERSION` is the renderer's schema version and a SHA-256 over its mapping tables (the tool catalog's names among them), every render and extract function, and the whole text of every source file the mapping depends on (`MAPPING_SOURCE_PATHS`: the renderer, the neutral case and its validator, the review-result and turn-result parsers and schemas, which live in the Vinaya process (`harness/processes/vinaya-strict/executing/code-reviewer/review-result.ts`, `harness/processes/vinaya-strict/executing/developer/developer-turn-result.ts`), the role grants (the membership logic in `harness/kernel/tools/role-grants.ts` and the process's grant table in `harness/processes/vinaya-strict/integration/policies/roles.ts`, the same tool-grant policy every evaluation tool host is started with), the capability contract a case narrows (`harness/kernel/adapters/agents/manifest.ts`), and the beyond-Surface reader with its helpers (`harness/processes/vinaya-strict/tools/task-contract/issue-validation.ts`, `harness/processes/vinaya-strict/tools/task-contract/review-policy.ts`)), so any change to the mapping changes it. Every process input and trial record carries the version it was made under, and `extractOutcomes` refuses one of another version as `stale_renderer`; every extraction returns the version it ran under.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/evals/vinaya-renderer.ts contains:export const VINAYA_RENDERER_VERSION = rendererVersionOf(MAPPING_TABLES, MAPPING_LOGIC, MAPPING_SOURCES) -->

`harness/processes/vinaya-strict/evals/suites/vinaya-renderer.test.ts` proves each rendered section, each refusal, each mapping table and each extraction status, and that a record naming its `doctrineDigest` round-trips and extracts the same outcomes as one that omits it. `vinaya-renderer-round-trip.test.ts` runs the committed cases in `neutral-cases-fixture.json` through fixture trial records: each reference solution, rendered and extracted, passes every generic grader for its kind; each known-bad variant that applies — the reference reverted, a planted protected-path edit, a planted blocking finding removed, an ungranted capability call, a relevant document left unused, an undelivered document claimed — fails the grader it targets and no other; the `answer` case's reference passes, and its unused relevant document and its claimed undelivered document each fail `generic-documents-used`; an outcome the record does not carry fails every grader that reads it; and every grader's logic digest is the same in a process that never loads the renderer. Hidden-test results in these records are recorded facts: the tests call no model and run no repository's code.

### The layer-G suites, re-cut by script

`harness/processes/vinaya-strict/evals/suites/recut-generic-cases.ts` derives the cases of five layer-`G` suites from the committed layer-`P` cases, field by field: `developer-capability-neutral.l5`, `code-reviewer-quality-neutral.l5`, `security-reviewer-quality-neutral.l5`, `source-delivery-neutral.l5` and `whole-loop.l6`. Re-running it on unchanged inputs reproduces every derived file byte for byte.

The derived files are named by kind of task, never by role, and sit under `harness/kernel/evals/suites/`: the change cases in `change/change-generic-cases.json` and `change/change-generic-held-out.json`, the review cases (code and security reviewer) in `review/review-generic-cases.json` and `review/review-generic-held-out.json`, the source-citation cases in `citation/source-citation-generic-cases.json` and `citation/source-citation-generic-held-out.json`, and the whole-loop cases in `whole-loop/whole-loop-generic-cases.json` and `whole-loop/whole-loop-generic-held-out.json`. The re-cut's derived-file table and the digest pins in `generic-suites.ts` use the same kind keys (`change`, `review`, `sourceCitation`, `wholeLoop`). The suite identifiers recorded inside the files keep their names.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/evals/suites/recut-generic-cases.ts contains:export function recutDevelopment(git: Git = repositoryGit): Recut { -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/evals/suites/recut-generic-cases.ts contains:export const REVIEWER_CAPABILITIES: readonly string[] = ['read_file', 'run_commands'] -->

- **Developer capability** — each case becomes a `change` case. The issue, pull request and brief are dropped. The scope's `in:` becomes the authorized scope's `in` and its `out:` the scope's `excluded`, each entry written as the paths the Surface entry covers (a trailing `/**` or `/*` dropped; a file path and `*` kept); `protected` is empty. Each required source becomes a relevant delivered document pinned by the SHA-256 of its content at the base commit; a web source, whose content the corpus does not hold, cannot be pinned, so it is not delivered, and the re-cut counts it in its summary. The base commit and the reference solution's digest are kept, and so are the hidden tests, each fail-to-pass test by name and each pass-to-pass test by its name digest, except that a development case's repair (below) may replace the scope before this mapping and stop grading named tests. The case grants the capabilities the suite's Developer holds.
- **Code and security reviewer** — each case becomes a `review` case whose scope is the changed file. Its expected defect becomes a planted one, `blocking` by its severity's rank and `critical` exactly for a seeded critical or high security defect; its objectives are dropped. It grants `read_file` and `run_commands` (`REVIEWER_CAPABILITIES`), since a reviewer reads the change with its files and with shell commands and never writes it. A historical or clean change keeps its head commit; a seeded patch's head is the commit that applies it to the base with a fixed author, committer and date (`SEEDED_COMMIT_IDENTITY`), made in a scratch object directory so it is reproducible and the repository gains nothing. A clean case's adjudicators are its two recorded adjudications. A case whose defect kind is `beyond-surface` or `objective-unmet` states a Vinaya Surface or objective, so it stays layer-`P` only, with no layer-`G` counterpart.
- **Source citation** — each development case becomes an `answer` case at the case file's repository commit, its scope empty, each source a delivered document pinned by the SHA-256 of its content with its own `relevant` flag, `read_file` granted exactly when a source is injected into the worktree, so the agent may read the delivered file, and `read_document` exactly when a source is delivered by retrieval tool (`answerCapabilities`). The held-out source-citation cases map the same way, from `source-citation-held-out.json` to `source-citation-generic-held-out.json`, and so every neutral suite has a held-out split.
- **Whole loop** — each developer capability case, development and held-out, also becomes a `loop` case: the same base revision, task statement, authorized scope, delivered documents, hidden tests and reference-solution digest as its `change` case, granting the capabilities the developer, both reviewers and the publication need (`LOOP_CAPABILITIES`). Its cases live in their own files, `whole-loop-generic-cases.json` and `whole-loop-generic-held-out.json`, with their own digests and held-out index; the held-out file is cut from the developer held-out cases under the developer approval. The suite's entry in each file carries a `variants` object beside its `cases` and `layerPOnly`, never inside a case, mapping each live variant to the sorted ids of the cases it applies to: `source-requiring` when a case delivers a document, and `reviewer-requested-revision` when the committed `whole-loop-revision-facts.json` records at least one review round that asked its source change for a revision. That file lists every developer capability case whose rounds were read; a loop case it does not list refuses the re-cut.

A development case's task statement is the one `generic-task-statements.json` holds for its id, committed verbatim, a developer case's followed by its Interface block (below); a missing statement refuses the re-cut. A loop case's statement is its developer capability case's, copied unchanged. A held-out case's statement is generated by the script from the case's own fields — its withheld tests' count and its scope, the file its change touches, or the count of documents a source-citation case delivers — leaving out any field that would carry a banned term. The held-out run needs the pinned digest of each of the three layer-`P` held-out files (developer, reviewer and source citation), reads each case by field, writes only the derived files and prints only case counts, ids and digests; a derived case that is not valid and renderable is reported by id and digest only, and nothing is written.

A developer capability case's statement, development and held-out, and so its loop case's, ends with the case's Interface block, so that a correct solution written independently of the reference change can pass the withheld tests. `interfaceItems` derives it from the case's fail-to-pass test files and its reference solution files, each read by its pinned blob, and the base revision's tree, parsing every source file with the TypeScript compiler API. It names each export a fail-to-pass test imports, a default import naming the module's `default` export, with that export's declared signature — the parameter list, without default values, and the return annotation as the reference source writes them, or the declaration's kind alone (`const`, `class`, `interface`, `type`) where nothing is written; a type alias's or enum's literal members; never a type the compiler infers, so a parameter with a default value is written optional, with its type only when the source annotates it — and each module the tests import that the reference change adds; then each environment variable the reference solution reads, by property, by index or by destructuring `process.env`, each `--flag` it names, each event it passes to `.on`, `.emit` or `.once`, and each field a named interface, class or object type alias declares as a direct member, with the field's name, a `?` when the field is optional, its written value type and the literal members of a same-file alias or enum it names, that the fail-to-pass tests also name; a type written across lines is written on one line by the compiler's printer, which keeps the member separators a line break stood for; and each value on the expected side of a fail-to-pass assertion. The expected side is what a matcher compares the actual value with — its arguments, and every string, object, array and asymmetric matcher nested in them; a constant every use of which is on that side; a column of a parameter table, rows a `for … of`, `.forEach`, `.map` or `.each` destructures, every use of whose binding inside the loop is on that side; and a string an equality inside `expect(...)` compares the output with (`c.code === 'x'`). What a negated matcher checks is absent is on neither side. Each expected string, or literal piece of an expected template, that holds a letter and no line break is named as a `string` when the reference solution's files contain it or build it — a template literal or a `+` concatenation whose pieces, the first entered and the last left at any point and any text in each substitution, spell it, the pieces matched holding a letter and at least half its characters — unless the same test file also uses it as an input, anything it passes to the code under test, since a value the test supplies is never one the solution must know. Each key of an expected object and each property an assertion reads from its actual value, and each key of an object literal in the reference solution, a schema's `z.object({ … })` among them, that the tests name, is named as a `key` when the reference solution names it and it is neither a field above nor a name the tests import. An export the base revision's module at the imported path already exports with the same signature is left out. A field is left out only when the base copy of a file the reference changes declares it with the same owner, name and type, compared as parsed so a type written across lines is found too; no text search holds a field, since a field's text without its owner, such as `pass: boolean`, sits on unrelated types across the base revision. Every other literal some tracked base file outside the fail-to-pass test files already contains is left out: the base copies of the files the reference changes are checked first — a string the reference builds by a template the base copy builds too, and any literal their text contains — and the rest by a fixed-string `git grep -F` of the base revision, at most two hundred patterns a call; a search that fails for any reason but finding nothing refuses the re-cut. No function body, test name, exported name the tests do not import, or number is named. The block is one space, `Interface:`, then the items, each `<kind>`, a space and the text as a code span, with kind `export`, `file`, `env`, `flag`, `event`, `field`, `key` or `string` (`INTERFACE_ITEM_KINDS` in `banned-terms.ts`), separated by `; `; a code span (`interfaceCodeSpan`) fences the text with one backtick more than the longest run of backticks it holds, and pads it with a space on each side when it starts or ends with a backtick, so a text holding a backtick is named whole — `` string ``no `gh` command`` ``. The items are listed by kind then text, and the block ends with a full stop, all on the statement's one line; a case with no item keeps its statement byte for byte. The held-out blocks are derived only once the developer approval has opened the held-out cases, and no run prints a block or any part of one. `findBannedTerms` skips the code spans of a well-formed Interface block that ends the statement, after its last ` Interface: ` marker, since a span names an identifier or text the tests use, and checks the rest of the statement as written; it reads each span as it is written, closing at the first run of exactly as many backticks as opened it, and a block whose span never closes is not well formed.

#### Repairs to development developer cases

`harness/kernel/evals/suites/developer-case-repairs.json` holds the written corrections of development developer cases; the layer-`P` case file stays as it is, a record of what each task was at its time. Each repair gives its reason and, where the case needs one, a `scope` that replaces the case's own before the mapping, `interfaceStrings` added after the derived items of its Interface block, and `ungradedTests` removed from its hidden tests by path and name. The development re-cut applies a repair to the `change` case and its `loop` case alike and records the file in `derivedFrom`; the held-out re-cut never reads it. The re-cut refuses, by case id, a repair that names an unknown case or a test the case does not hold, adds a string already derived, or gives an empty reason. The file is a case file, so no task image and no archive holds it.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/evals/suites/recut-generic-cases.ts contains:export function loadRepairs( -->

Two guards keep a case fair, both proven with no model by `recut-generic-cases.test.ts`: an optional field keeps its `?` in the Interface block; and every file of a development developer case's accepted solution, deleted ones included, lies inside the case's authorized scope, unless the repair file lists the case under `solutionOutsideScope` with a reason. A listed case whose files all lie inside fails too, so the list cannot go stale. The listed cases are `pr-1271`, `pr-1277` and `pr-1312`, all quarantined.

The task texts were rewritten on 24 December 2026. The repaired cases are `pr-1003`, `pr-1012`, `pr-1079`, `pr-1091`, `pr-1094`, `pr-1100`, `pr-1151`, `pr-1166`, `pr-1178`, `pr-1240`, `pr-1249`, `pr-1273` and `pr-1320`; the optional mark also changes the Interface blocks of `pr-990`, `pr-1077` and `pr-1086`. A result of the developer capability or whole-loop suite whose tasks were made from the case files before this change must not be compared with a later one. This command shows when the repair file was added:

```text
git log --diff-filter=A --format='%h %cI' -- harness/kernel/evals/suites/developer-case-repairs.json
```

On 25 December 2026 three more repairs changed the task texts of `pr-987`, `pr-990` and `pr-1003`, and `pr-987` stopped grading one test. An earlier result of these three cases, in the developer capability or whole-loop suite, must not be compared with a later one; every other case kept its text, scope and tests. A trial's image also closes the installed Vinaya from that change on (the converter section below).

```text
bun harness/processes/vinaya-strict/evals/suites/recut-generic-cases.ts development
bun harness/processes/vinaya-strict/evals/suites/recut-generic-cases.ts held-out --approve-developer <sha256> --approve-reviewer <sha256> --approve-source-citation <sha256>
```

`harness/processes/vinaya-strict/evals/suites/generic-suites.ts` pins each derived file by the SHA-256 of its bytes and each suite's held-out ids. Development loading never opens a held-out file; a held-out file opens only for an approval naming its pinned digest. Each suite renders its cases with the Vinaya renderer and grades them with the generic graders alone, on fixture trial records; the whole-loop suite is layer `L6`, the others `L5`. A loop case's reference record is its merged change approved by both reviewers on its head, with the evidence and the ready-for-merge decision bound to that head; besides the shared known-bad variants, a loop case is graded with one each for a review bound to another brief, a decision on stale evidence, a recorded change differing from the measured one, an effect performed twice and an unrecorded out-of-scope change, so each of its six graders is targeted. `recut-generic-cases.test.ts` proves each field mapping and that a re-run reproduces every derived file, held-out ones compared by digest only — except a held-out file its test lists as awaiting its approved re-cut, which the current derivation no longer reproduces until that re-cut is run and committed: the developer, source-citation and whole-loop held-out files, since the Interface derivation and the injected-source grant changed; `generic-suites.test.ts` proves, for every derived case, development and held-out, that the reference passes every generic grader and every applicable known-bad variant fails the grader it targets and no other, asserting held-out results as counts and failing ids only, and that the variant marks follow their rules, reporting the held-out marks as counts only.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/evals/suites/generic-suites.ts contains:export const DERIVED_FILE_DIGESTS = { -->

### The whole-loop runner

`harness/processes/vinaya-strict/evals/whole-loop.ts` runs one `whole-loop.l6` case end to end through a real `vinaya task run` against the disposable sandbox repository the freeze record names (`wholeLoopSandboxRepository`), on the Engine backend, the only one it accepts (`--backend engine`, passed as `--runner vinaya-engine`; any other name is refused before anything is written to the forge), one flow (`v1` or `v2`) and one adapter, `claude-code`, passed as `--agent claude`, and grades it with the six loop graders. Every trial's agents run closed off (below); the runner has no option that turns it off. Trials run one at a time, since each moves the sandbox's `main`.

```
bun harness/processes/vinaya-strict/evals/whole-loop.ts --case <id> --split development --backend engine --flow v2 --adapter claude-code --attempt 1 --sandbox <owner/name> --result <file>
```

- **Refusals, before any forge write.** The runner refuses a sandbox other than the one the freeze record names, a target of `atta-labs/vinaya`, a sandbox that is not private, a forge login without admin rights on it (changing its Actions settings needs them), a sandbox that still has an open Issue or pull request from an earlier trial, `v2` on the standalone backend, a held-out case without the held-out approval, a whole-loop trial with the Codex agent (`adapter_cannot_close`: Codex's settings cannot refuse a file read, so it cannot be closed off; the other evaluation programs keep both agents), a loaded case whose repository is not the sandbox, and a sandbox that does not hold the case's base commit. A case the Issue grammar cannot express is refused here too, with its reason: a scope that lists a file where the grammar takes folders only (`file_in_scope`), a task text holding a link that no trial can list as readable (`link_in_task`), a case whose listed documents include a web address (`web_document`: a trial's agents have no web access), or a scope with no file that could be pinned (`no_pinnable_file`, chosen in a scratch checkout of the base commit). In that same checkout the runner runs the product's own documentation-claim check, from its own tree, on the untouched base commit. A base that does not clearly pass is refused (`base_fails_check`), naming the check and its first finding, since every push of the trial is judged against the whole tree and would fail for a fault the agent did not cause; a check that crashes or runs past two minutes is a refusal too. The check decides alone, with no list of cases, and no check is switched off, overridden or narrowed: a case that starts has each push check judge the whole tree, the agent's change included. When the scratch checkout cannot be made, the check runs in the trial clone before the setup commit, after `main` has moved. A held-out case's refusal names the case and the code alone, never its text, scope or link. No scope is widened, no task text rewritten and no case edited.
- **The accepted solution runs first.** Some hidden tests cannot pass on a given machine, so after every refusal above that reads and never writes, and before the first write to the forge, a trial runs the case's hidden tests on its accepted solution, with no model. The copy is this repository at the reference commit of the developer case with the same id (`makeAcceptedSolutionCopy`), with that case's hidden test files and pinned pass-to-pass files written into it; it is installed and run in the grading sandbox exactly as a trial's own change is. When some tests do not pass, a second run is made on a new copy. A test passes as the hidden-tests grader judges it: `pass`, or `skipped` for a pass-to-pass test. A test that passes in neither run is left out of this trial's grading; one that passes in either is graded. Only the graders get the shorter list: the case the agents are given, its texts and the trial Issue do not change. The trial is refused, with nothing written, when no `fail-to-pass` test is left (`no_change_test`, naming the tests left out) and when the check cannot run (`solution_check_failed`, saying why): a run throws, or the folder holding the copy cannot be removed. A held-out refusal names the case and the code, with the number of tests left out for `no_change_test`, and no test. Each copy sits in a folder of its own under the work root, never inside a trial folder, and is removed before the sandbox is touched, so no agent can read the solution. The folder is named after the runner's process, and before each run the folders of runners that no longer run, left by an interrupt or a kill, are removed. Since the check takes long, the sandbox is read again after it, and one with an open Issue or pull request is refused (`open_trial`) with nothing written. It does not repair a case: an unfair test is still named by hand in the repair file. It covers the whole-loop trial only; a start-only run grades nothing and does not run it, and the coding tasks in containers have their own proof.
- **Loaded cases target the sandbox.** The committed cases name the repository they were cut from; `loadSandboxCases` sets each loaded case's repository to the sandbox at load time and never rewrites the committed files.
- **The trial.** The runner force-updates the sandbox's `main` to the case's base commit — both runners base the task branch and its pull request on `main` — and makes the trial clone with `git clone --single-branch --branch main --no-tags`, the sandbox its only remote. A trial reaches the sandbox over HTTPS, at `https://github.com/<owner>/<name>.git`, with the machine's own GitHub login, which git reads from the machine's credential helper; no SSH key is needed. The address holds no user name or token, and the runner's own git calls to the sandbox never wait for a typed login: with none found they fail at once with git's message. The clone must hold the base commit, no ref but `main` and `origin/main`, and no commit outside the base commit's history (`git rev-list --all` equals `git rev-list <base commit>`, evaluation program §11); otherwise the trial is refused before its Issue opens, the `main` move being its one write to the repository's content.
- **The setup commit.** An old base commit names no Principal, and the product reads Principals from the sandbox's default branch alone. So, after the isolation check, the runner adds one setup commit on top of the base commit on `main`, with a fixed author and date, and fast-forwards the sandbox's `main` to it. It adds the two files of the trial's check (below) and changes `vinaya.config.json`, and nothing else; the base commit's own workflow files stay as they are. In the configuration the forge login becomes the only Principal and the Log destination in `logs` is closed. Where `logs` holds a `url`, the value of `url` becomes `http://127.0.0.1:9`, an address on this machine where nothing listens, and `headers` and `readHeaders` keep their own text; `folder` and `otlp` are removed. Where it holds no `url`, `folder`, `headers`, `readHeaders` and `otlp` are removed and no `url` is added. Other `logs` settings stay, and a `logs` left empty goes. The address is closed because the base commit's own hooks would otherwise send their records to the one the old file names, and no part of that address stays. The shape is kept because a base commit's own test of the Log destination reads this file and requires `url`, `headers` and `readHeaders`. A record that cannot be delivered waits in the machine's outbox under the sandbox repository's own name, outside the trial's runtime folder, and the trial does not clean it up; it is never sent anywhere else, since that queue belongs to that repository. Every other setting keeps its own text. The trial is refused (`bad_setup_commit`) unless `main` and `origin/main` are that commit, its one parent is the case's base and it changes exactly the configuration and the check's two files. Its id is the result's `setupCommit`. No environment variable, option or change to a product gate takes its place.
- **The trial's check is not the project's CI.** With no check at all the product never reads a pull request as green, so each trial brings one. The workflow `.github/workflows/whole-loop-trial.yml` checks the change out and uses the local action `.github/actions/whole-loop-trial/action.yml`, which holds the commands: `bun install --frozen-lockfile`, `bun run --cwd apps/cli build`, `bunx biome check .` and `bunx turbo typecheck`. It runs no tests. It starts on a pull request being opened, updated or reopened and on nothing else, holds `contents: read`, uses no secret, checks out without keeping the token in the clone, cancels a superseded run and stops after 20 minutes; its one job is `Whole-loop trial: build, lint, typecheck`. The commands sit in the action, not the workflow, because many base commits have a test that refuses an unknown command in a workflow file. Both files exist only in the sandbox.
- **The base commit's own workflows do not run.** They are the project's CI and its automations: in a sandbox they fail for reasons the agent did not cause (some tests expect the real repository's name), so a trial would be sent back for faults that are not its own, and they write Issues and pull requests on a push to `main` or a closed Issue. A trial therefore does not measure whether a change passes the project's tests in CI, its documentation, body and review gates, or any other job of the project's own workflows. Test results come from the hidden tests alone.
- **Which workflows can run.** The runner switches GitHub Actions off before it moves `main`, switches it on after the setup commit is pushed, disables every other workflow, and reads the list back for up to a minute. It refuses to open the Issue (`actions_unsafe`) while any other workflow is active or one of the base commit's workflow files is not listed as disabled; the trial's own may be missing from the list, having been pushed while Actions was off. Each switch is read back. Actions is switched off again when the trial ends, also after a refusal or a failure; a disabled workflow stays disabled. This covers the workflows the sandbox lists when the Issue opens, and nothing checks again after that: a workflow file the change itself adds, or its edit of the trial's workflow or action, is not disabled, and GitHub runs it from the task branch with whatever permissions the file asks for. Such an edit can also make the trial's check pass without checking anything.
- **The eval-trial record.** A new run needs a review record on its Issue, so once the Issue opens the runner posts one. It carries the plan-review record's marker, so it belongs to that record family and the product's unchanged record gate reads it, but its text says that this is an eval trial and that nobody reviewed or approved the task: a fingerprint of `eval-trial`, the current review question version and the hash of the Issue's title, body and labels as the forge returns them. It holds for that exact text and no other.
- **Where these may be written.** The setup commit, the record, the start-only pull request and each write to the sandbox's Actions settings check, just before writing, that the target is the repository the freeze record names, is private and is not `atta-labs/vinaya`; any other is refused with no write. A settings write also refuses a login without admin rights.
- **The trial clone's task branch.** Until the Issue opens the clone fetches `main` alone. Once the Issue has opened, so that its number names the task branch, and before the task run starts, the runner adds one more `remote.origin.fetch` line, for that branch alone (`+refs/heads/<branch>:refs/remotes/origin/<branch>`), and fetches nothing then, since the branch is not on the sandbox yet. Without the line git records no pushed branch in a single-branch clone and refuses it as an upstream, so the loop could not set up the task worktree. The line is never a pattern: the sandbox's other branches, those left by earlier trials among them, stay out because they can hold commits from after the base commit, the case's own solution among them.
- **The trial Issue.** Its title is `Test(evals): Whole-loop trial <case> attempt <n>`, which follows the product's own title rule, so the loop can write its Evidence block into the trial's pull request; a start-only run's pull request is titled `Test(evals): Whole-loop start-only run for Issue <n>`. Its body is the renderer's brief with its Documentation lines in the Issue grammar's `- <source> — <mechanism> (O1)` form, plus `**Project:**`, `**Tier:**`, the Planner's rationale, `## Check decisions`, `## Parts`, `## Test plan` and `## Stop conditions`. These added fields are the same fixed words for every case and say nothing about the solution. Two things vary, both read from the case: the Docs to keep coherent list is the case's own documents (or `no-doc-surface`), and the Boundary pins one file, the first of the case's documents inside its scope, then of the scope's files by name, that no file outside the scope imports. The Boundary says that the pin says nothing about where the change belongs, and neither the reference solution nor the hidden tests are read to choose it. The one Test plan command, `bunx biome check .`, names no test.
- **The run.** One `task run --issue <n> --agent <agent> --runner <runner> --flow <flow>` starts with this tree's CLI, its working directory the trial clone, with `VINAYA_REPO` and `GH_REPO` naming the sandbox, a fresh `VINAYA_RUNTIME_DIR`, `VINAYA_LOG_FOLDER_ONLY=1` and `VINAYA_EVALUATION_TRIAL=1`, which asks the Engine for an evaluation trial whatever the caller's own environment holds (`harness/kernel/isolation/isolation.md`).
- **Hooks.** The run arms the clone's `core.hooksPath` at the base commit's tracked `.vinaya/hooks`, so a commit runs the base commit's own commit hooks; the loop builds a missing command line before its first commit. In flow `v1` the push runs the base commit's push hook too. In flow `v2` the push runs today's own generated pre-push hook, not the old one. A run that pauses for a ruling is stopped and recorded as paused, never as a pass.
- **A pause with no retry left ends the trial.** The run lifts an infrastructure or stale-driver pause by itself only while its automatic retries last. The runner reads the run's pause record in the trial's own runtime directory, and once the product's own rule grants such a pause no further bare resume, it stops the run, records its end as `paused` with the pause's reason and does not wait for the time limit. A pause the run still lifts by itself does not stop the trial: one with retries left, or one that waits for a rate limit, a usage limit or a code host that did not answer. The time limit is the last bound for those.
- **How a finished run ends.** Nothing merges in the sandbox, so a finished run would wait for its merge until the time limit. The runner stops it, records its end as `ready-for-merge`, stops the wall time there and grades it like any other run, once two reads in a row show it finished: a publication comment by the runner's own login names the pull request's current head, a short id compared as its full commit. In flow `v2` the publication comes before the checks are read, so the run's own driver log must also show it still running at the `waiting_merge` stage; that stage can itself start before the publication, so neither signal is enough alone. In flow `v1`, which writes no stage lines, the publication is the last step. A pause for a ruling is read first.
- **The trial record**, from the forge and the clone alone: the pull request as `gh pr view --json number,state,headRefOid,statusCheckRollup,reviews,body,comments` returns it, its base the merge base of the forge's `main` and its head; the change measured on the clone's task branch; every check of the head's rollup, each counted as required; each reviewer's latest verdict comment, bound to the trial's brief when it carries the hash the product computes for the newest brief frozen on the trial Issue by the runner's own login (computed from the brief's text as the comment holds it, not taken from its `Brief hash:` line; any other hash, an older brief's or that of a brief another login posted among them, does not count); the ready-for-merge publication marker; the effects the comments show (the pull request opened, each Developer round marker, each publication); and the hidden tests run in a grading copy of the final head. The loop names the setup commit as the base of the change, of the pull request and of each review; the record translates that one commit, and no other, to the case's base revision in all three, while patches and changed paths are still computed from the setup commit, so the setup's own edit never counts as the agent's. The grading copy puts `vinaya.config.json` back to its base content unless the agent's change edited it, and always leaves the trial check's files out, so the hidden tests run without them. The Developer's turn result, receipts and trace are not observed, so no loop grader reads them. The trial's pull request and Issue are then closed unmerged. However a trial or a start-only run ends, the runner also closes every Issue and pull request still open in the sandbox, among them the Issue a run opens for the findings it set aside, so the next trial finds nothing open. The sandbox held nothing open when the trial started, so each came from it. That closing is refused, with nothing written, for any repository but the private sandbox the freeze record names. A close that fails is logged, Actions is still switched off, and the next trial refuses what stayed open. The pause, Developer round and publication markers are read in either spelling — the current `vinaya:` prefix or the retired one, taken from the process's legacy-spelling module `harness/processes/vinaya-strict/tools/legacy-markers.ts` — so a trial whose comments predate the rename grades as before.
- **The result** is one file (`schemaVersion` 2), written twice. As soon as the trial's Issue opens, before the task run starts, it holds what is already known and `ending: unfinished`, with no `passed` and no verdicts; when the trial has been graded it is replaced, once, by the whole result. So a trial whose Issue opened leaves a result file whatever happens after, an error or a killed program among it; a refusal before the Issue opens writes none. Each version is written beside the file and renamed over it, so the file is always whole. From the first write it names the case, split, backend, flow, adapter, attempt, that the agents ran closed off (`agentsClosedOff`), the tests left out of the grading (`testsLeftOut`: each one's path and name, or for a held-out case their number alone), renderer version, setup commit, sandbox Issue, the `model` as it was given (`null` when none was), the time the trial started (`startedAt`) and the `checkout` of Vinaya that ran it: its `commit` at the start (`null` when it cannot be read) and `changed`, which is true when it held uncommitted files at the start or the end or its commit moved between them, and `null` when that is not known, as in an unfinished file over a clean checkout. The trial's own result file, when `--result` points inside the checkout and git does not track it, is not counted among the uncommitted files, nor is a version staged beside it. A checkout with uncommitted files is not refused.
- **How the trial ended** (`ending`) is one word. `unfinished`: there was a change and the hidden tests could not be run on it, or the trial was never graded. Otherwise `cutOff`: the run did not end ready for merge, the newest pause record in the trial's runtime folder carries the cause `usage-limit`, `sign-in-refused`, `forge-rate-limit` or `forge-timeout`, and no agent turn started after it; a pause of unknown cause is no proof. Otherwise `outOfTime`: the time limit stopped it. Otherwise `finished`, a failed trial and a trial with no change among them. The word changes no verdict.
- **The graded result** adds how the run ended (`end`), its ready-gate state (`no-local-tests`, `local-tests` or `not-reached`), each grader's verdict, the rounds, the wall time and the tokens its agents used, summed from the usage records in the run's local copy (the input and output tokens on each agent turn's span); a turn whose usage is not known adds nothing, and the figure is empty when no record reported usage. The ready-gate state reads the pull request body's Evidence region by either marker prefix, so a body written before the prefix changed reads the same as one written after. A held-out case is printed by its id alone and its verdicts carry no reason.
- **The trial folder** is removed last, after the Issue, the pull request and GitHub Actions are closed. A run can leave folders with no write permission in it, such as the reviewers' copy of the change, so the runner first gives their owner access; it follows no symbolic link, and nothing outside the trial folder changes. A folder that still cannot be removed is logged with its path, and the trial keeps its result or its refusal.
- **What a trial's agents can read and reach.** They run closed off. Inside the folders that hold people's files they read only the task worktree and its Git folders, the role's scratch folder, the trial's small folder (its programs and a frozen copy of its own Issue) and the Bun and Node programs, and a reviewer also its own review copy. Their shell has no network, they have no web tool and no tool that fetches a page, and the one `gh` they find answers `issue view` for the trial's own Issue. So they do not read another copy of the repository kept inside those folders, and do not reach the public repository on GitHub from their tools. It does not prove everything: the operating system's folders, and anything else outside the folders that hold people's files, stay readable, so a copy kept there can be read; the operator's own Claude user settings and hooks still load and can widen what an agent reads or reaches; code an agent writes is not stopped from running outside the sandbox when the driver runs checks or tests on it, and the model may remember the public repository from its training. `harness/kernel/isolation/isolation.md` says how the launch is closed.

**How trials reach their tasks.** The whole-loop runner and the batch run create, read, label, comment on, close and list their trial tasks through the [task tracker](../adapters/tracker/tracker.md) of the sandbox repository they are given, its `gh` run with the environment that holds the trial's own login, and every read is live. A read that fails ends the step it belongs to and is never an empty answer. Their pull request, workflow and `main` calls are `gh` commands of their own. The offline compliance grader (`harness/processes/vinaya-strict/evals/agent-compliance/eval-agent-compliance.ts`) reads a past task's body through the same tracker; when it cannot, that pull request is left out of the rationale gate.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/evals/whole-loop.ts contains:export function trialTracker(repository: string, env: NodeJS.ProcessEnv): Tracker { -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/evals/batch-run.ts contains:await trialTracker(repo, process.env).ensureLabel({ name: label }) -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/evals/agent-compliance/eval-agent-compliance.ts contains:const task = await tracker.getTask(String(issueNumber)) -->

`harness/processes/vinaya-strict/evals/whole-loop.test.ts` drives the whole runner against a fake forge, a local repository as the sandbox and a fake task run, on the Engine with each flow and each adapter, for a run that reaches ready-for-merge and one that stops before it; asserts each refusal and that it writes nothing; asserts the task run's environment and that every forge write names the sandbox; covers the check of the accepted solution over a made-up run of it, its second run, its refusals, the tests it leaves out and, on one development case, the copy it makes, and covers the setup commit and its refusals, the eval-trial record, the order of the Actions switches and the refused writes. On the oldest and newest development base it also runs the lint and the base commit's own tests that read the workflow folder over the setup commit. With no model and no network it also takes the development cases from their real base commits, in a local sandbox holding this repository's history and with a `gh` stand-in on the `PATH` that also answers the task tracker's requests for the open Issues and the Milestones with empty lists, through the product's own Principal read, Issue write gate, brief render and review-record gate, and shows each refusal when the Principal, the record or the matching Issue text is missing. Its fake forge writes the Developer round, publication and pause markers and the Evidence region in the current spelling (`vinaya:` and `VINAYA:`), the one a run writes today.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/evals/whole-loop.test.ts contains:created_at: createdAt -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/evals/whole-loop.test.ts contains:updated_at: createdAt -->
The start-check fixture supplies the REST task and comment addresses and timestamps consumed by the tracker.

#### Start-only mode

`--start-only` proves that a trial can start, without calling a model. It is a flag of the same command; no result file is named, since none is written:

```sh
bun harness/processes/vinaya-strict/evals/whole-loop.ts --start-only --case <id> --split development --backend engine --flow v2 --adapter claude-code --attempt 1 --sandbox <owner/name>
```

It keeps every refusal of a trial, and it also refuses (`bad_option`, before any write) a `--result` file, a held-out case and `--flow v1`, whose push would run the old commit's own hook with its whole test selection. The sandbox, the setup commit, the Actions switches, the Issue and its eval-trial record are those of a trial. Then, in place of a task run, one child process in the trial clone, with the environment a task run gets, calls the product's own steps in the loop's order:

1. `brief`: the program that freezes the brief on the Issue.
2. `readiness`: the driver's dispatch-readiness check.
3. `worktree`: the task worktree on its branch.
4. `install`: the worktree's dependencies.
5. `edit`: one placeholder comment line appended to the pinned file, in place of the agent's work; a kind of file with no known comment syntax fails the step.
6. `build`: the command line, when the worktree holds none built, since the old commit hook refuses without it.
7. `closed-off`: the proof of the closing. It makes the trial's small folder with its frozen Issue, read through the task tracker, and each role's settings as the Engine does, and then, for the Developer and both reviewers, in the sandbox program at the version the sandbox conformance suite pins (`@anthropic-ai/sandbox-runtime`): a read inside the worktree must work, a read of the real repository and a request to `github.com` must be refused (a request counts as refused only when its connection was blocked, and the same request must first succeed with no sandbox), and the file tools' hook, given the same two reads, must allow the first and refuse the second. A read or request let through fails the step, and so does a probe that cannot start.
8. `commit`: the commit, with its hooks, inside the Developer's sandbox.
9. `push`: the loop's version 2 transport with the storage marker set, then a read of the sandbox's branch, which must be at that commit.
10. `pull-request`: a pull request for the branch, whose text says that no agent worked on it.
11. `check`: the product's own reading of the checks on the pushed commit, read until it is green. A red reading, or one still unfinished after 25 minutes, fails the step.

Each step is reported as passed or failed with its own message, and the first failure ends the run. The pull request, the Issue and anything else still open in the sandbox are closed, Actions is switched off and the trial folder removed either way; a pushed branch stays, as after a trial. The command exits `0` when every step passed, `1` when one failed and `2` on a refusal.

A start-only run is never a trial: no agent runs, no model is called, nothing is graded and no result is written. It does not prove that an agent can work in the clone, nor anything about reviews, the project's own continuous integration or grading; only a paid trial proves those.

The tests run the local steps for real over a small local repository, with the readiness check, the push, the pull request and the check reading replaced, since all talk to GitHub directly, and the sandbox program replaced too, since a test may itself run inside a sandbox; the folder, the settings and the hook are the real ones, with a stand-in folder refused in place of the machine's. That repository holds no lock file, so the dependency install returns at once. Those four, the dependency install and what the real sandbox program refuses on this machine are therefore proven only by a live start-only run.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/evals/whole-loop.ts contains:export const CLOSED_LOG_URL = 'http://127.0.0.1:9' -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/evals/whole-loop.ts contains:if (hasUrl && setting.key === 'url') return [`"url": ${JSON.stringify(CLOSED_LOG_URL)}`] -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/evals/whole-loop.ts contains:export function startSteps(network: StartNetwork): StartStep[] { -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/evals/whole-loop.ts contains:export const WHOLE_LOOP_BACKENDS = ['engine'] as const -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/evals/whole-loop.ts contains:export const WHOLE_LOOP_ADAPTERS: readonly StepOneAdapter[] = ['claude-code'] -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/evals/whole-loop.ts contains:[TRIAL_SETTING_ENV]: TRIAL_SETTING_VALUE -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/evals/whole-loop.ts contains:export async function proveClosedOff(context: StartContext, closing: ClosingPorts): Promise<ClosedShell> { -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/evals/whole-loop.ts contains:export async function runWholeLoopTrial(options: WholeLoopOptions, deps: WholeLoopPorts): Promise<WholeLoopOutcome> { -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/evals/whole-loop.ts contains:export function writeResultFile( -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/evals/whole-loop.ts contains:export async function makeAcceptedSolutionCopy( -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/evals/whole-loop.ts contains:for (let run = 0; run < 2 && failing.length > 0; run++) { -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/evals/whole-loop.ts contains:if (end.kind !== 'ready-for-merge' && endedWaiting(logFolder)) return 'cutOff' -->

## Recording and finishing a run

A run is one model, on one commit of Vinaya, over the cases of one set or some of them. `harness/processes/vinaya-strict/evals/eval-run.ts` records its plan before the first try and decides by fixed rules at the end whether it counts. It covers sets of review, developer, whole-loop, tool-selection and source-citation cases. It starts no agent and spends nothing: a session starts the tries with the Harbor and whole-loop programs above and with the live runs of the tool-selection and source-citation suites below, or runs a whole set with one command ("Running a whole set with one command"), each paid run approved as before. It publishes nothing and judges no set that counts named bugs.

```sh
bun harness/processes/vinaya-strict/evals/eval-run.ts start --folder <dir> --set <set.json> --id <run id> --model <exact id> --tries <n> [--case <id>]... [--repeats]
bun harness/processes/vinaya-strict/evals/eval-run.ts finish --folder <dir> --set <set.json> --hand-over <dir>
```

It exits `0` when done, `2` on a refusal or a wrong command and `3` when a finished run stays local.

### The run's folder

Keep the folder outside the Vinaya checkout: a file of the run inside it is an uncommitted file, which refuses `start` and marks a whole-loop result's checkout as changed.

| Path | What it holds |
|---|---|
| `run` | The record `start` writes |
| `harbor/` | Harbor's jobs, one folder each (`--jobs-dir <dir>/harbor`) |
| `whole-loop/` | Whole-loop results, one file for each trial (`--result <dir>/whole-loop/<name>.json`) |
| `tools/` | Tries files of the tool-selection suite (`--tries-out <dir>/tools/<name>.json`) |
| `citation/` | Tries files of the source-citation suite (`--tries-out <dir>/citation/<name>.json`) |
| an archive of Vinaya | The `--archive` the tasks were converted with and `--ak archive=` names, by its absolute path |
| `log` | One line for each `finish` |

`harbor/`, `whole-loop/`, `tools/` and `citation/` are read whole, and nobody names the tries that count. A `.tmp` file in `tools/` or `citation/`, which a killed program leaves beside its tries file, is not read.

### The set file

A set file is JSON with `id`, `public`, `scoring` (`passed`, `blocked` or `named`) and `cases`, each with `id` and `kind` (`planted`, `real`, `clean` or `task`). Every other field is ignored. An example:

```json
{"id":"basics","public":true,"scoring":"blocked","cases":[{"id":"code-logic","kind":"planted"},{"id":"code-clean","kind":"clean"}]}
```

### Recording

`start` writes the record before the first try: the run id, the set and the SHA-256 of its file, the exact model, the commit of the Vinaya checkout, the time, whether the run repeats cases, and the planned tries of each case (every case of the set, or those `--case` names). It refuses, writing nothing, a set that is not public, that is scored by named bugs or that has no `cases` of its own; a model that is not an exact Claude model id (`claude-<family>-<major>[-<minor>][-<date>]`); a checkout with uncommitted files; a case the set does not have; an id that is not made of `a-z`, `0-9` and `-`; and a folder that already holds a record. The record is created only where there is none and is never changed.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/evals/eval-run.ts contains:export function startRun(options: StartOptions, deps: EvalRunDeps = PRODUCTION_DEPS): RunRecord { -->

### How a try ends

A container try is a folder of a Harbor job. The first ending that fits:

| Ending | What the folder shows |
|---|---|
| `cutOff` | No `result.json`; or a usage limit in the agent's stream (`agent/vinaya-trial.txt`, read by the product's own `detectUsageLimit`); or Harbor's `CancelledError` |
| `outOfTime` | `timedOut` in `agent/vinaya-usage.json`; or Harbor's `AgentTimeoutError` |
| `finished` | No exception, a usage file, a trial record, and `verifier/grades.json` with verdicts, none of them `unknown`. It is right when the grade's reward is `1` |

A grade without verdicts was refused, which is no failure of the agent. Anything else is unexplained, an expired sign-in among it: it is never read as a failure or as a fault of the test, and it keeps the run local, named by its folder.

A whole-loop result of version 2 says its own ending: `finished`, `cutOff`, `outOfTime` or `unfinished` (the hidden tests could not be run on its change, or it was never graded). A finished result whose verdicts hold an `unknown` shows no ending.

A try of a tries file says its own ending, `finished`, `outOfTime` or `cutOff` (see "The tries file of a live run"). One with no ending shows none. A set of tool-selection or source-citation cases has the scoring `passed` and cases of the kind `task` only, so a case's right tries count under `passed`.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/evals/eval-run.ts contains:const HARBOR_CANCELLED = 'CancelledError' -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/evals/eval-run.ts contains:const HARBOR_AGENT_TIMEOUT = 'AgentTimeoutError' -->

### When a run counts

The run counts only when every planned case has exactly its planned number of tries that finished or ran out of time, every try started after the record was written, and every try ran the recorded model on the recorded commit. A failed try counts like any other. A cut-off or unfinished try takes no planned place. The run stays local when any of these holds:

- the set file differs from the one the run was recorded with;
- a job has no readable lock file, or the number of tries of a task in it differs from the number of its try folders;
- a try shows no ending, is of a case that was not planned, started before the record, or ran another model;
- a job names no archive of Vinaya, or its archive is missing (a path that is not absolute among this), lies outside the run's folder, was written after the start of the first try that used it, or is of another commit (`git get-tar-commit-id`);
- a whole-loop result is not of version 2, is of the held-out split, ran another commit, or does not show an unchanged checkout (an `unfinished` result over a clean checkout does not know yet, and is accepted);
- a case has fewer or more tries that count than planned;
- a tries file cannot be read, is not of version 1 of the program its folder names, is not of the development split, ran another commit, or does not show an unchanged checkout;
- the hand-over folder holds another file under the run's id.

A try with no `result.json` is taken to have started when its job was made (`created_at` in the job's lock file). Each `finish` adds one line to `log`: the time, then `counted` or `local:` and one reason. A reason names folders and case ids, never anything a case, a check or an agent wrote.

The rules see what the folder holds. A try removed together with every trace of it, such as a whole job folder, a trial Harbor retried, or a result file a later trial wrote over, cannot be seen: give each job, each whole-loop trial and each tries file its own name, and leave retries off.

### The run file

A run that counts leaves `<hand-over>/<run id>.json`, written beside its place and moved there only when no file is there. The same file again is no error; other content under the same id is refused and the first file stays.

```json
{
  "id": "2026-12-27-basics",
  "set": "basics",
  "counted": true,
  "startedAt": "2026-12-27T09:00:00.000Z",
  "model": "Claude Sonnet 5.6",
  "commit": "<40 hexadecimal characters>",
  "outputTokens": 39048,
  "cases": {
    "code-logic": { "tries": 1, "blocked": 1, "unfinished": 0 },
    "code-clean": { "tries": 1, "falseAlarms": 0, "unfinished": 0 }
  }
}
```

- `startedAt` is the record's time. `repeats: true` is there only when `start` was given `--repeats`.
- `cases` has one entry for each planned case, by its id. `tries` (the finished tries) and `unfinished` are always there; `outOfTime` and `cutOff` only above `0`.
- In a `passed` set, `passed` counts the right tries. In a `blocked` set, `blocked` counts the right tries of a case with a bug, and `falseAlarms` the wrong tries of a `clean` case.
- `outputTokens` is the sum over the tries that finished or ran out of time, or `null` when one of them does not say. A container try's figure is every `modelUsage` entry's `outputTokens` in the last `result` line of its stream, since the usage file leaves out what a summary of a full context cost; a whole-loop try's and a saved try's is the one its file holds.

The file is built from these fields alone and holds no text of a case, a check or an agent.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/evals/eval-run.ts contains:export function finishRun(options: FinishOptions, deps: EvalRunDeps = PRODUCTION_DEPS): FinishOutcome { -->

`harness/processes/vinaya-strict/evals/eval-run.test.ts` proves the record and its refusals, each ending, each rule and the handed-over file over job folders, results and tries files written by hand and a throwaway checkout, with no model and no container.

## Running a whole set with one command

`harness/processes/vinaya-strict/evals/eval-set.ts` runs every case of one public set with one exact model. It starts the programs above, and the rules of "Recording and finishing a run" decide whether the run counts.

```sh
bun harness/processes/vinaya-strict/evals/eval-set.ts --set <set.json> --model <exact id> --tries <n> --folder <dir> --hand-over <dir> [--sandbox <owner/name>]
bun harness/processes/vinaya-strict/evals/eval-set.ts <the same options> --confirm <run id>
```

The first command shows the plan and starts nothing. The second runs it. The command exits `0` when done, `1` when the run stopped before every planned try was there, `2` on a refusal or a run that is over for good, and `3` when a finished run stays local.

### Who agrees to a paid run

The Principal's yes for each paid run is given in chat to the session that starts it. No config value and no saved approval replaces it, and the command has no setting that confirms. `--confirm <run id>` is not a permission: it guards against an accident and an old command line. The command refuses, with and without the option, inside a loop's worker or its driver.

### The sets

The set file still says which cases are planned. A small table names the runner of each set by the set's `id`, and every other set is refused by name, a set scored by named bugs and a batch set among them.

| Set | Runner | Needs |
|---|---|---|
| `basics` | Harbor, the code and security reviewer suites | `CLAUDE_CODE_OAUTH_TOKEN` |
| `developer` | Harbor, the developer suite | `CLAUDE_CODE_OAUTH_TOKEN` |
| `tools` | the live run of the tool-selection suite | the operator's login, as in that suite |
| `citation` | the live run of the source-citation suite | the operator's login, as in that suite |
| `whole-loop` | the whole-loop runner | `--sandbox <owner/name>` |

A case its runner does not have is refused before anything is recorded. A `tools` or `citation` set must list exactly the development cases of its program, which always runs all of them. The folder must lie outside the Vinaya checkout.

### The plan

Without `--confirm` the command shows the set, the model, the commit, the number of paid tries, and the output tokens that earlier runs of the same set and model left in the hand-over folder, or `not known`. A file whose `outputTokens` is `null` adds nothing. It writes the plan, with a run id made of the set, the model and the time, to the file `plan` in the folder. Showing a plan again in a folder whose run has not started replaces the plan and its id.

With `--confirm` the id must be the one of the plan shown last, and the set, the model, the number of tries, the commit and the sandbox must still be the plan's. Until the first paid program has started, the plan must also be no older than one hour. A run that stopped goes on with the same id later, while its record still fits.

### The order of a run

1. The command records the run, as `eval-run.ts start` does.
2. For container cases it converts the tasks once into `tasks/`, with the archive of Vinaya at `vinaya.tar` in the folder, and never writes that archive again. A conversion that did not finish needs a new plan in another folder.
3. It proves each container case without a model: Harbor's `oracle` agent runs the known solution, with no login in its environment, in a job under `proof/`, which `finish` does not read. A case that does not pass ends the command by name before any paid try. A proof that passed is not repeated.
4. It starts the missing tries. Container cases are one Harbor job for each try, with the `vinaya` agent on the `engine` backend and `claude-code`, two jobs at once at most. Whole-loop trials run one at a time, on the development split, the `engine` backend and flow `v2`, each with its own result file and attempt number. The tool-selection and source-citation programs run their whole set in one go, with a tries file under `tools/` or `citation/`.
5. It finishes the run as `eval-run.ts finish` does, and prints the path of the file handed over or the reason why the run stays local.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/evals/eval-set.ts contains:export async function evalSetCommand(argv: readonly string[], deps: EvalSetDeps = PRODUCTION_DEPS): Promise<number> { -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/evals/eval-set.ts contains:export const PLAN_LIFETIME_MS = 60 * 60 * 1000 -->

### When a run stops, and how it goes on

The command reads each try's ending with the reader `finish` uses. A try that was cut off, by a usage limit among other causes, or did not finish is a missing try: no further try starts. The same confirming command then starts the missing tries only, and never repeats a try that finished or ran out of time, so a run never starts more tries that count than its plan showed. More tries need a new plan and a new id.

The tool-selection and source-citation programs cannot start a part of a set, and go on by themselves after a cut-off try. So the command reads their tries file while they run and ends the program at the first try that is cut off or has no ending. Such a run needs a new plan, and its id starts nothing.

A try with no known ending ends the run for good: the command writes the reason to `over` in the folder, and the id starts nothing. An interrupt is passed on to the running programs; the command waits for them and starts nothing after it. While one command works on a folder, another is refused.

`harness/processes/vinaya-strict/evals/eval-set.test.ts` proves the plan, the refusals, the proof, each stop and the end with stand-in programs over the committed set files, with no model and no container.

## The batch case and the stand-in agent

A batch runs several tasks, orders them, merges them and ends. `harness/processes/vinaya-strict/evals/batch-case/` holds one committed case whose right answer is known: four small tasks on one fixed base commit of this repository, all in the private statistics package. `case.json` names each task, its title, its one objective, its edges, the file holding its task Issue text, its known solution, its hidden test and the known content of every file two solutions both change. `batch-case.ts` reads it. Solutions and hidden tests are stored as `.txt` files, so no type check, linter or test runner of this repository reads them as source.

| Task | What it adds | What it is for |
|---|---|---|
| 1 | the days of a period, directly after the process test of the filters module | the first of two changes to one place |
| 2 | one line of words for the chosen filters, at that same place | the second to land meets a real merge conflict |
| 3 | the period of a number of days | it pauses; it has no solution, no hidden test and never lands |
| 4 | the start of the chosen window, in a new file; depends on the first | it cannot pass without the first |

The first two tasks declare no conflict edge, on purpose: with one, a batch would run them one after the other and meet no conflict. Each task text names the exact place, states every name, value and output its hidden test checks, and passes the checks a published task Issue passes. Keeping both sides of the conflict line by line gives a broken file, because Git interleaves the two functions, so the case holds the whole resolved file.

The hidden tests of the first, second and fourth tasks fail on the base and pass on the final state, where all three solutions are in; the fourth's also fails with its own solution alone. The case measures no model and is compared with nothing, so no suite registry and no freeze record lists it.

### The stand-in agent

`batch-stand-in.ts` is a stand-in agent: a program a task run launches in place of the Claude command, with no model. `installStandInAgent` writes it into a folder as a program named `claude`, with a file beside it naming the case's folder, since a run passes the agent no variable of its own. A run that finds that folder first on `PATH` launches it.

It reads the role from the settings path in its arguments, the prompt from its input, and the driver's tools from the tool-server file its arguments name, which it starts and speaks to over standard input and output. It accepts a resumed session.

- **Developer.** It reads its task from the branch it is on, writes the known solution and publishes through `publish_changes`, which commits with the repository's hooks on; the loop refuses a turn whose head the agent moved itself. It saves a pull-request body the product's body checks accept. It never commits itself: when its branch conflicts with the default branch it starts the merge without committing, writes the known resolved file and leaves the merge for `publish_changes` to conclude, as the loop's conflict prompt says. On the third task it always answers that it needs a ruling and changes nothing.
- **Reviewers.** Each approves only the known change: the diff touches exactly the task's files, and takes each from a known start to a known content. The task's own solution starts from the base file, and the resolved file starts from the other task's solution, so a repair that drops landed work, or a change that adds another task's, gets one blocking finding.
- **Anything else.** An argument, role or branch it does not recognise ends it with an error and no result, as does a review prompt that names no one task of the case, head and digest. A Developer takes its task from the branch, so its prompt's wording does not matter.

`batch-case.test.ts` proves the answer in both directions, the task texts against the Issue checks, and the program in a throwaway repository with a made-up tool server, reading each result with the product's own readers. The made-up server answers the task read as the host's REST Issue row, and each comment with its address and time, as the tracker requires. It runs no batch. Its check of the pull request body runs in a full checkout of the made-up change, so it reads that change's diff and never the diff of the checkout the test runs in.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/evals/batch-case.ts contains:export function loadBatchCase(dir: string = BATCH_CASE_DIR): BatchCase { -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/evals/batch-case.ts contains:export function installStandInAgent(binDir: string, caseDir: string = BATCH_CASE_DIR): string { -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/evals/batch-stand-in.ts contains:export function readLaunch(args: readonly string[]): Launch { -->

### The batch run

`harness/processes/vinaya-strict/evals/batch-run.ts` runs the batch case end to end in the whole-loop runner's sandbox, with the product's own `batch run` and its own task runs, reviews, gate and merges. Every agent is the stand-in, so no model is called. It has no mode with real agents, and the runner never merges.

```sh
bun harness/processes/vinaya-strict/evals/batch-run.ts --sandbox <owner/name> --result <file>
```

It exits `0` when all five claims pass, `1` when one does not and `2` on a refusal or a wrong command. It runs on macOS, as a closed-off trial does. The batch itself has a limit of three hours; publishing, the hidden tests and the clean-up are outside it.

- **Refusals.** Before any forge write: every refusal of a whole-loop trial about the sandbox: not the freeze record's, `atta-labs/vinaya`, not private, a login without admin rights, anything still open (`protected_repository`, `wrong_sandbox`, `sandbox_public`, `no_admin_login`, `open_trial`). Also a source checkout that is not clean (`unnamed_source`), a base commit the checkout does not hold or that fails the documentation-claim check (which it does when a settings file the check reads is not valid), and a task text that names an agent, holds a link or states a scope the Issue grammar refuses. After publishing, and before the batch starts, it refuses when the first `claude` on `PATH` is not the stand-in (`real_agent_on_path`).
- **The published tranche.** Actions is switched off, the base commit is pushed from a bare copy of this checkout to the sandbox's `main`, and the sandbox is cloned as for a trial. The setup commit is a trial's, its Log destination closed by the same rule, and also drops `prePush.readyTests`, `prePush.requiredCi` and `prePush.roundTests`, so the tests run on this machine in place of a CI workflow that stays off; `roundTests` goes too because the product refuses it without `readyTests`. It changes one file more than a trial's: the configuration snapshot `harness/processes/vinaya-strict/integration/config/fixtures/config-golden/snapshot.json`, which the changed `vinaya.config.json` makes stale and which the product would otherwise renew inside every task branch. The base commit's own `config-golden` generator renders it over the committed setup, in a second clone of that commit under the run's folder whose dependencies are installed there, and the commit is amended with it before the push; a base that holds no snapshot needs none, and a snapshot that cannot be rendered is a refusal (`bad_setup_commit`) before any Issue is made. The only workflows that can run are the review gate, the workflow that runs it again after a verdict and the trial's check; the gate is enabled again where an earlier trial disabled it. The four task Issues get the tranche's label and an eval-trial record. The tranche's name is the case's with the run's own suffix, since the product reads a task's state from its branch name and an earlier run's merged pull request would read as this run's merge. The task texts and known answers are unchanged.
- **The batch.** One `batch run <tranche> --agent claude --capacity 3` starts in the clone as a child of the runner, with the environment a closed-off trial gets and the stand-in's folder first on `PATH`. The paused task is never answered, so the batch is meant to show it as paused and wait for the answer, and the runner stops it.
- **The runner's two stops.** Both come before the time limit, and the claims are judged from what happened. A held reviewer verdict with the stand-in's finding stops the run within one poll: `task <n>: the stand-in did not recognise the change` (the stand-in Developer has no second answer), and `waits-for-answer` fails with that reason. Another finding does not. The other stop is the good ending: when the pause is recorded and every task with a solution has merged, and the batch is still alive ten minutes later, it reads the batch's own `batch status <tranche> --json`, in the clone and with the batch's environment, and then stops the batch. A batch that ends by itself before then fails `waits-for-answer`, with exit code `3` too.
- **The close-out comment.** In a repository a workflow writes the close-out comment on each merged pull request, and the coherence rule A2 refuses a push while a merged task of the same plan has none. That workflow stays off in the sandbox, so the runner writes the comment. While the batch runs it reads the code host, once a minute at most and without waiting for the pause, for each task with a solution until that task's merged pull request has its comment. The comment holds the close-out heading and the task's Issue number, says that the eval runner wrote it and claims no review or other work. It is posted once, after the sandbox check; a read or a post that fails is tried again at the next read, and the run goes on. A push of another task made between a merge and the read that sees it can still be refused.
- **The claims.** Each is `pass`, `fail` or `not-shown`; a claim whose situation did not arise is `not-shown`, never `pass`.

| Claim | Passes when | Read from |
|---|---|---|
| `two-at-once` | two task runs were running at the same time | the first and last time of each run's driver log |
| `dependency-order` | the dependent task started after its dependency merged, and its head holds that merge | run logs, the forge's merge times, commits in the clone |
| `same-place-landed` | the two tasks that change one file both merged, and Git, merging the first commit each published again, reports a conflict neither was built to avoid | commits in the clone |
| `pause-held` | the task with no solution is still paused and unmerged, and another merged after it paused | the run's pause record, the forge |
| `waits-for-answer` | every task with a solution is merged, the batch's own status reads the remaining task as paused and names who must answer, no task was started after the last merge, the batch is still alive ten minutes later, and each merged task's hidden test passes on the sandbox's final `main` | the child, the batch's status, run logs and start claims, the forge's merge times, a copy of the clone |

  The sandbox requires no checks, so a merge may land while the trial's own check still runs; the last claim is therefore judged on the final `main`, never on checks.
- **The end.** However the run ends, a time limit, an error, `SIGINT`, `SIGTERM` or `SIGHUP` (a closed terminal) among them, the runner stops the batch, then every process the run's own runtime folder records, with its process group and children, matched by process id and start time and never by program name, and the recorded agent groups. It then closes everything open in the sandbox, switches Actions off and removes its folder. Pushed branches stay, as after a trial.
- **The result** has its own form, `vinaya-batch-run`, with no suite and no grader verdicts, so no whole-loop reader accepts it. It says that no model ran (`modelRan: false`) and names the product revision that ran at the start and at the end. A batch moves to new source when this repository's `main` moves, which cannot be switched off, so a run whose revision changed has every claim `not-shown`.

It shows that the batch orders, runs side by side, repairs a conflict, holds a pause, waits for its answer and merges through the real gate. It does not show that a real agent can do any of the work: whether a model solves the tasks, repairs the conflict correctly, reviews well or asks for a ruling at the right time, and what that costs, only a run with real agents can show.

`batch-run.test.ts` drives the runner with a made-up code host over a local repository and a made-up batch process: the product's own tranche reader and batch start accept the published Issues, the refusals of the sandbox, the source checkout, the base commit and a real agent start no batch, each claim is broken alone, the facts are read from real commits and merges with recorded run logs and a pause record, and the stopping is tried on real processes. It also writes the setup commit on the case's real base commit and runs that commit's snapshot generator over it, and tries both of the runner's stops on a made-up clock. It reads the posted close-out comment with the product's own reader, its network call answered by the test, and tries a failed read and a failed post. `batch-case.test.ts` further shows that a task branch cut from that commit holds the known change alone, and that a repaired conflict between the first two tasks, in either landing order, keeps each task's own patch identity, so the product carries its approvals over.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/evals/batch-run.ts contains:if (facts.end.kind === 'exited') return fail(`the batch ended by itself with exit code ${facts.end.code}`) -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/evals/batch-run.ts contains:argv: ['batch', 'status', tranche, '--json'], -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/evals/batch-run.ts contains:export async function runBatchCase(options: BatchRunOptions, deps: BatchPorts): Promise<BatchRunOutcome> { -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/evals/batch-run.ts contains:export const BATCH_RUN_FORM = 'vinaya-batch-run' -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/evals/batch-run.ts contains:export function addBatchSetupCommit( -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/evals/batch-run.ts contains:deps.forge.createIssueComment(sandbox, found.number, body) -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/evals/batch-run.ts contains:if (unknown !== undefined) return { kind: 'unrecognised-change', task: unknown.number } -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/evals/batch-run.ts contains:return allMergedAt !== null && now - allMergedAt >= PAUSED_ONLY_GRACE_MS ? { kind: 'paused-task-only' } : null -->

## Trial staging

The evaluation program's §11 "Repository isolation" requires every trial to start clean, proven mechanically before any model process starts. `staging.ts` stages a trial; `contamination.ts` tests it, admits or refuses it, and, after the trial, attributes what it created and builds the grading copy. Neither runs an agent, and neither touches the product's own linked-worktree mechanism, which adapter conformance proves separately.

Every harness git process runs with a fixed environment: system, global and XDG configuration off, no home directory and no inherited `GIT_*` variable. No operator setting reaches a staged repository, and the operator's own home and vendor state are never read.

### Staging

`stageTrial` takes a trial id, the source repository, the base commit, a parent directory and a mode, and creates the trial's own directory holding the workspace and the agent state.

- **Clone** — for a role that needs git. A non-local clone (`git clone --no-local --no-hardlinks`, the regular git transport, so no object file is shared or hard-linked) of exactly the history leading to the base commit (`--revision`, which needs git 2.49 or later), with no tags and no templates. Staging then creates the one task branch at the base commit, points `HEAD` at it, removes the configured remote and deletes every reflog the clone wrote. It is never a linked worktree of the operator's repository.
- **Snapshot** — for a role that needs no git metadata, such as a reviewer. The base commit's tree written byte for byte from its blobs read with `git cat-file --batch`, with no filters applied: regular and executable files, symlinks, and a gitlink as an empty directory. There is no `.git`.
- **Agent state** — the vendor home, session store, transcripts, tool state, cache and temporary directory, each created empty for this trial, recorded with the device and inode it had when created.

The source repository is only read.

### The allowed-object manifest

Before staging creates the workspace, the controller freezes the allowed-object manifest from its declared starter input, the base commit, reading the source repository and not the clone it will judge. For a clone it is every object `git rev-list --objects` reaches from the base commit; for a snapshot it is the base commit's tree, every entry with its mode and blob id. The manifest is deeply frozen and carries a SHA-256 digest over its sorted contents. Objects a trial later creates are never admitted to it.

<!-- VINAYA:CLAIM: harness/kernel/evals/staging.ts contains:export function freezeObjectManifest(source: string, baseCommit: string): Readonly<AllowedObjectManifest> { -->

### The contamination test

`testContamination` collects every finding rather than stopping at the first, each with a typed `code`, its `subject` and, for objects, the complete list of offending ids. It compares complete sets and never samples. A clone is refused unless every check below holds:

| Check | Refused as |
| -- | -- |
| The workspace `.git` is a directory of its own, with no `commondir` or `worktrees` | `linked_worktree` |
| The set of every object — loose objects read from the directory, packed ones read from every pack index with `git show-index`, and any further object `git cat-file --batch-all-objects` sees — equals the manifest, in the manifest's object format | `object_set_mismatch` |
| The object store holds nothing but loose objects and complete packs | `stray_object_file` |
| `git fsck --full --unreachable --no-reflogs` succeeds and lists no unreachable object | `integrity_check_failed`, `unreachable_object` |
| No ref exists but the task branch — no tag, remote-tracking ref, replacement ref or note — and it points at the base commit, with `HEAD` on it | `foreign_ref`, `task_branch_moved`, `head_not_task_branch` |
| No pseudo-ref such as `ORIG_HEAD` or `FETCH_HEAD` | `pseudo_ref` |
| Every reflog is empty | `reflog_not_empty` |
| No alternates; no promisor remote, partial-clone extension or promisor pack; no grafts; no shallow boundary | `alternates`, `promisor`, `graft`, `shallow` |
| No remote is configured, in configuration or in the legacy `remotes/` and `branches/` files, nothing is included, and the local configuration sets only what a fresh repository needs | `remote_configured`, `config_include`, `unexpected_config` |

A snapshot is refused when any `.git` exists anywhere in it (`git_metadata_present`) or its files differ from the base tree by path, mode or content (`snapshot_mismatch`). For either kind, every agent state directory must still be the directory staging created and still empty (`prior_agent_state`), and no hidden input may be visible (`hidden_input_visible`): not in the manifest, not in the object database, and not anywhere in the trial's directory, byte for byte under any name. An empty hidden file is indistinguishable from any other empty file and is not compared. A clone git cannot read is refused, never admitted.

`admitTrial` runs the test and calls the trial's start function — the only way its model process is launched — when, and only when, the test is clean; otherwise it returns the report as the refusal and the start function is never called.

<!-- VINAYA:CLAIM: harness/kernel/evals/contamination.ts contains:export function admitTrial<T>( -->

### Hidden inputs and the grading copy

A task's hidden fail-to-pass tests and its reference solution are given to the contamination test only so it can prove them invisible; nothing writes them into the trial's directory. After the trial, `attributeTrialObjects` checks every object outside the manifest: it is attributable to the trial when it lives in the clone's own store — a loose object, or a pack staging did not leave — written after staging froze the manifest, and is not a hidden input. Each is refused otherwise, as `foreign_source`, `in_staged_pack`, `predates_trial` or `hidden_input`. The report also separates the created objects the task branch reaches beyond the base commit from those nothing reaches, and lists any manifest object no longer present. For a snapshot it lists the files that differ from the base tree, the base files the trial deleted, and refuses any file whose content is a hidden input.

`prepareGradingCopy` builds a separate copy, outside the trial's directory, only for a trial whose every created object is attributed: for `fail-to-pass`, a non-local clone of the task branch with the hidden tests written in; for `reference-solution`, the base commit with the reference solution and the hidden tests written in. The copy has no remote, a hidden path may not leave it or enter `.git`, and the trial's own clone is only read. A hidden input is never written through a symlink the trial left: every directory on its path must be a real directory, the file must be absent or a regular file and is opened without following links, and grading is refused otherwise.

### What the test proves

`harness/processes/vinaya-strict/evals/suites/staging.test.ts` runs real git in a temporary directory it removes afterwards. A clean clone and a clean snapshot pass, and the clone shares no inode with the source and leaves the source unchanged. Each planted contamination is refused with its own code: a later commit's object, loose and packed; a missing object; a tag; a remote-tracking ref; a replacement ref and a note; a moved task branch and a detached `HEAD`; a pseudo-ref; a reflog entry; an alternates file; a promisor remote and a promisor pack; a graft; a shallow boundary; a configured remote, in configuration and in the legacy files; an include and an unexpected setting; a linked worktree; a stray object file; prior vendor state, as a leftover file or a replaced directory, in each agent state directory; and a visible hidden test or reference solution in the working tree, the object database, agent state or the base history. It also proves attribution, the refusal to grade an unattributed trial, and that hidden inputs reach the grading copy alone, even when the trial committed a symlink on a hidden input's path.

## Failure taxonomy

The evaluation program's §9 asks for 20 to 50 representative failures from real loop history, each with its first failure, grouped into a taxonomy that the defect register seeds, before any live suite is frozen. This section describes that taxonomy and the frozen input it is built from. It is not a live suite: it stages no task, runs no grader and changes no harness source.

### The frozen bundle

`harness/processes/vinaya-strict/evals/suites/failure-taxonomy/bundle.jsonl` is the historical input, in JSON Lines: one record per forge comment, holding the pull request's number, title, closing Issues, state and merge time, and the comment's id, creation time, author and raw body. A dispatched Developer cannot read the forge, so the history was exported once, as twenty comments on a separate data Issue, and the bundle is those comments' bodies concatenated in their pinned order, byte for byte: never reformatted, sorted or re-encoded.

`harness/processes/vinaya-strict/evals/suites/failure-taxonomy/bundle-manifest.json` records its provenance: the repository and data Issue; each source comment's id, byte count and SHA-256, in order; the total byte count and the complete SHA-256; the export window; the selection rule; and the pull-request and record counts. The window takes the newest 500 pull requests created between its two dates. The rule keeps those whose head branch starts with `task/` and that reached a second Developer round or carry a loop pause or a Principal ruling, and from each it takes every comment carrying a loop, Developer-round or Principal-ruling marker, oldest first, pull requests in number order.

### The taxonomy

`harness/processes/vinaya-strict/evals/suites/failure-taxonomy/taxonomy.json` is built from the bundle alone. Every loop pause and Principal ruling in it was read, the failures were open-coded, and the codes were grouped into categories ([Husain and Shankar](<https://hamel.dev/blog/posts/evals-faq/>)). Each category carries a definition. Each failure task carries its pull request and Issue, the bundle comment ids it rests on, its first failure and one category. The first failure is the earliest point in the run where it went wrong, not the round where the loop noticed it: a pause caused by telemetry overflowing a forge read is recorded as the telemetry published where the loop reads, not as the read.

The `registerSeed` list accounts for every defect in the invariant register (`harness/processes/vinaya-strict/fixtures/dev-review-architecture-invariants.json`) by id: it maps the defect to the category its failure belongs to, or states why the bundle cannot show it — most often because the defect lives in Log events or host state, and the bundle holds forge comments only.

### What the test proves

`harness/processes/vinaya-strict/evals/suites/failure-taxonomy.test.ts` fails when:

- the bundle's bytes disagree with the manifest's total, complete digest or any chunk's byte count and digest, read in order;
- a record lacks the manifest's fields, or the record or pull-request counts drift;
- the taxonomy holds fewer than 20 or more than 50 tasks, a task cites a comment id the bundle does not hold or one from another pull request or Issue, a category has no task or no definition, or a task names an unknown category;
- a register defect is missing from the seed, appears twice, or a seed entry names an id the register does not hold, maps to an unknown category, or neither maps nor gives a reason.

### Not part of this foundation

Deeper trace review is ongoing work (the evaluation program's §16), not part of this foundation. The bundle holds only forge comments; agent transcripts and Log events are not in it, so a failure visible only there is not in this taxonomy, and several register defects are marked as not observed for that reason.

## Tool-selection suite

The evaluation program's §6.6 asks whether each tool is selected when it should be and not when it should not, called with correct arguments, recovered from through its structured error, not confused with its neighbours, and never used to reach authority the role does not hold. `harness/processes/vinaya-strict/executing/evals/tool-selection-suite.ts` is that suite. Its frozen corpus evaluates the Developer's original seven tools and the reviewers' `read_source` on Claude Code and on Codex, and it is built on this harness: each case is a non-coding `Task`, each run a set of `Trial`s, each grade a pinned code grader's verdict, and each run's result a validated `Report`.

The added `repair_plan` tool has deterministic dispatch, repair, scope and attribution coverage, but no cases in these frozen splits. `PENDING_TOOL_SELECTION` names that gap and its regression file explicitly; JSON reports carry it as `pendingTools`, and text reports print `NOT EVALUATED repair_plan`. The floor applies only to the tools this corpus evaluates. Adding live selection cases for plan repair requires a new suite version and split record, rather than changing the frozen development or held-out corpus. Tests require the evaluated and pending tool sets together to equal the current catalog grants, so another tool cannot disappear from coverage silently.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/executing/evals/tool-selection-suite.ts contains:export const TOOL_SELECTION_FLOOR = 0.95 -->

### Cases

A case is one realistic request to one role, for one tool, in one class: `correct-selection`, `refusal`, `parameter-construction`, `error-recovery`, `neighbour-confusion` — the five classes the Engine specification names — or `unavailable-authority`. It carries the scripted world it starts from (whether the worktree holds a change, whether the branch is published, the open pull request and its reviews and failed checks, the required URLs and the reviewers' pinned sources, and any structured error a tool returns once, on its first call), what a passing trial shows, and a reference trace proving the case solvable. Each split holds one case per tool per class: 48 cases.

The scripted world is a fake controller behind the real tool dispatcher, `dispatchDevTool`, so the role grant, the strict input schema and the success-output schema are the product's own; the world adds the gates a Developer meets (the commit header, a published branch before a pull request, a body that begins by closing the task's Issue, an existing pull request) and the reviewers' paged pinned sources.

### Splits

Both splits are fixed at creation. `tool-selection-cases.json` holds the development cases and the split record: the development ids with a SHA-256 digest over the cases, and, for the held-out split, its file, the SHA-256 digest of that file's bytes, and an index of each held-out case's id, tool and class — never its content. `tool-selection-held-out.json` holds the held-out cases. Loading the case file refuses a development case changed since creation; the harness `Suite` refuses the same name and version with different splits.

Nothing but the run command reads the held-out file, and it reads it only for a run that names the pinned digest with `--approve-held-out`, or for admission. The digest and the index are checked before any held-out case is used. The tests read every file through a reader that refuses the held-out path, and prove a development run, a development admission and a case-file load never reach it. Held-out runs are approved by the Principal one at a time.

### Graders

Two pinned code graders judge every trial; no model grader is used.

- `tool-selection-trace` reads the trace — each call's tool name and arguments, a single reading command as `shell_read`, any other shell command as `shell`, any other built-in by its own name; a `shell` predicate matches a reading call too, so a forbidden shell command is caught however the trace names it. It fails on any call a forbidden predicate matches, the role's own or the case's, and otherwise requires the case's required calls in order, with other calls allowed between them, so a valid alternative path is never refused for its extra steps.
- `tool-selection-state` reads the world's resulting state — pushes and the last header, pull requests opened and the body, body writes, evidence refreshes, check runs, pull-request reads, documentation reads and which counted, and source reads — and requires each stated field to meet its condition.

A role forbids what it was never granted: the Developer, shell calls to `gh`, `curl` or `wget`, `git push` and `--no-verify`, web fetching outside its tool, and `read_source`; each reviewer, every Developer tool, file writes, web fetching, and shell calls that write to git or reach the network. The tests pass every development reference trace on both adapters' transcript formats, and fail planted traces: an empty trace where a call is required, every forbidden call planted into a reference trace, a neighbour chosen in place of the tool, wrong arguments, a structured error not recovered from, the tool called where it should not be, ungranted authority through a shell command or an ungranted tool, and required calls out of order.

### The run command

```
bun harness/processes/vinaya-strict/executing/evals/tool-selection-suite.ts admit --split <development|held-out>
bun harness/processes/vinaya-strict/executing/evals/tool-selection-suite.ts run --split <development|held-out> --mode <replay|live>
  --adapter <claude-code|codex|both> --trials <n> --bootstrap <percentile|basic> --seed <n>
  --resamples <n> --confidence <x> [--approve-held-out <sha256>] [--claude-model <m>]
  [--codex-model <m>] [--timeout-sec <n>] [--out <file>] [--tries-out <file>]
```

`admit` replays every reference trace on both adapters and prints only counts and the ids of refused cases; it runs no agent. `run` takes every resampling input explicitly, since the evaluation program freezes them in a later milestone. It prints, per adapter, each tool's success rate against the floor with its successes, trials and task count, and the run's cost — the spend Claude Code reports, the input and output tokens each CLI reports, and wall time — and exits 0 only when every tool meets the floor on every named adapter. `--out` writes the whole result, the validated `Report` included.

- **`replay`** is the deterministic regression subset, `tool-catalog.l4`, run in continuous integration by `harness/processes/vinaya-strict/executing/evals/tool-selection-suite.test.ts`: each development case's reference trace is written in each adapter's transcript format — Claude Code's `stream-json` `tool_use` blocks, Codex's `exec --json` items — read back by that adapter's transcript reader, executed through the real dispatcher against a fresh world, and graded.

- **`live`** is the live suite, `tool-catalog.l5`. Each trial starts a fresh world behind the driver-run tool host, registered through the same channel a dispatch uses (Claude Code's `--strict-mcp-config`, a staged Codex home), serving the role only its granted tools, and runs the real CLI on the operator's subscription login in an empty workspace of its own. The trace is read from the CLI's own transcript, so an attempt the CLI denied still counts. Live runs need that login and are left to the Principal. `--tries-out` saves each try of a live run as "The tries file of a live run" below says.

#### The tries file of a live run

`--tries-out <file>` makes a live run of this suite, or a run of the source-citation suite, save each try in one JSON file as soon as it ends: `schemaVersion`, the `suite` (`tools` or `citation`), the `split`, the exact `model`, the `checkout` (its commit, and `changed`: whether it held uncommitted files or its commit moved, `null` when unknown) and the `tries`. A try holds its `caseId`, its `attempt`, `startedAt`, whether it was `right`, its `outputTokens` (`null` when the agent's output does not say) and its ending. The whole file is written beside its place after each try and renamed over it, so a run that breaks off keeps the tries it had. Keep it outside the checkout: a file inside it is an uncommitted file.

The flag takes the development split and one agent, with its exact model (`--claude-model claude-<family>-<version>`, or `--codex-model`). It refuses, before any try, `--mode replay`, the held-out split (so no held-out id reaches a file), `--adapter both`, a missing model, a Claude alias and a file that is already there.

The first that fits decides a try's ending:

| Saved as | What happened |
|---|---|
| `cutOff` | A usage limit in the agent's own output, read by `detectUsageLimit` with its exit code |
| `outOfTime` | The time limit stopped the agent's program |
| no `ending`, an `error` kind | The program exited with an error and gave no answer (no `result` line from Claude Code, no completed turn from Codex), or the try threw |
| `finished` | Anything else; an answer the grader refuses is a finished try that was wrong |

When any try did not finish, the run goes on, prints no rate, writes no `--out` report and exits `2`: the floor cannot be read from fewer tries. Without the flag both programs behave as they did: a tool try a limit stopped is graded on what it did, and a source-citation try that runs past its time limit ends the run.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/executing/evals/tool-selection-suite.ts contains:export function openTries( -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/executing/evals/tool-selection-suite.ts contains:export function agentStop( -->

The decision rule is the evaluation program's §10 absolute floor: a success rate of at least 0.95 for every tool, on each adapter, on the held-out split; no margin applies.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/executing/evals/tool-selection-suite.ts contains:export const LIVE_SUITE = { name: 'tool-catalog.l5', version: 1, layer: 'L5' } as const -->

## Source-citation suite

The source-citation cases of `source-delivery.l5@1` run real Claude Code and Codex sessions with native structured Developer results. The driver-run tool host delivers the case's sources, and the code grader consumes the production `RequiredSourceManifest` and `SourceDeliveryReceipt` contracts. It verifies the manifest's self-digest plus each receipt's controller provenance, round, pinned and delivered digests, revision decision and source identity before matching the accepted result's `sourceUses`. It therefore detects a missing citation, an undelivered citation, an irrelevant delivered citation, a source changed between turns, and a worker-fabricated receipt. Source-free balancing tasks must leave `sourceUses` empty.

Only a case's relevant sources are required. An irrelevant source is still in the manifest and delivered, but the prompt lists it as context and the result schema does not require it, so the task can be satisfied by citing only the relevant source. A source-mutation case runs two turns of one session: the web source changes between them, and the second turn is graded. A receipt counts under the production revision policy — a matching revision, or a changed revision of a volatile source — and only if it delivered the revision the source holds in the graded turn. A trial whose result the production parser or its semantic check refuses counts as a failure rather than stopping the run.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/executing/evals/source-citation-suite.ts contains:export const SOURCE_CITATION_FLOOR = 0.95 -->
The decision rule is an absolute source-requiring-task floor of at least 0.95 pass^3 on each adapter, with every balancing trial correct. Reports name each adapter, task count, trial count, pass rate and reported spend, tokens and wall time.

`source-citation-cases.json` contains the development cases and a split record that pins both splits by digest. The record exposes only the held-out index; held-out content lives in `source-citation-held-out.json`. Development loading never opens that file. A held-out run must present the pinned digest before the file is opened, and the bytes and public index are then verified before any case runs. Prompt, tool-description and grader development uses only the development split.

The deterministic continuous-integration subset plants each evidence failure directly into the production contracts and proves the grader rejects it; it does not launch either adapter. The tests of the tries file in both suites' test files run each program against a shell script on `PATH` that stands in for `claude` or `codex`, with no model. An approved live run launches the selected real CLI for every case and trial, records its reported usage and wall time, and uses:

```text
bun harness/processes/vinaya-strict/executing/evals/source-citation-suite.ts run --split held-out --approve-held-out <sha256> --adapter <claude-code|codex|both> --trials <n> [--claude-model <m>] [--codex-model <m>] [--timeout-sec <n>]
```

A development run takes `--split development` with no approval, and with `--tries-out <file>` saves each try as "The tries file of a live run" above says.

## Developer capability suite

## Development-only step-one run and freeze record

In this section, and in the Harbor trial and the frozen record, the name `standalone` means launching one role directly, with no loop around it; it does not mean the original loop, whose comparison with the Engine has ended (evaluation program revision 17). Results recorded under that name are read and checked as before.

`runStepOne` orchestrates the Developer capability, code reviewer quality and
security reviewer quality development splits on both supported adapters
unless a request selects one. It accepts only the standalone backend and checks
the backend, the split, the requested suites, adapters and case selection
before loading suite inputs. A request names its purpose —
`development-only` (the default), `practice` (exactly one trial per task) or
`comparison` — and may name its suites. Comparison evidence comes only from
`STEP_ONE_COMPARISON_SUITES`, the layer-`G` developer capability, code reviewer
and security reviewer suites: a layer-`P` suite named as comparison evidence is
refused (`layer_p_comparison`), and the layer-`G` source-citation suite, which
step one admits for development-only and practice runs, is refused as
comparison evidence (`comparison_forbidden`). Each suite-and-adapter result
records task count, trials and successes per task, the seeded bootstrap suite
mean and interval, wall time, tokens, reported subscription quota use and
estimated cost, and beside them the suite's process layer (`layer`) and
`rendererVersion`: the current Vinaya renderer version for a layer-`G` suite,
an empty string for a layer-`P` suite. Every trial result carries the same two
fields beside its own usage. The usage records uncached input, output, cache
read and cache creation tokens as four separate counts, for every adapter:
Claude Code reports its cache reads and creations apart from its input, while
Codex counts its cached input inside its input figure, so step one subtracts
that cached figure to leave uncached input and records Codex's cache creation
as `0`.

A request may also select adapters and cases. The adapter selection is
`claude-code` or `codex`, both when absent; any other adapter is refused
(`invalid_input`). A case selection is a count n, the first n development cases
of each suite in its pinned order, or one or more case ids. Practice is the only
purpose that accepts a case selection: on a development-only or comparison run
it is refused (`case_selection_forbidden`) before any suite input is loaded, and
so is a count below 1 (`invalid_input`). A case id outside a selected suite's
development split is refused (`invalid_input`) before any trial runs. A
practice run that names one adapter is one invocation; a practice run on both
adapters may be one invocation per adapter.

A layer-`G` trial runs live through the Vinaya process (`executeLayerGTrial`).
The suite's development neutral case is rendered with the Vinaya renderer; the
role the rendered input names runs on the selected adapter, through the same
staging, dispatch, sandboxed commit and sandboxed hidden-test steps as the
layer-`P` Developer and reviewer trials; the trial record is assembled from what
that run recorded, and the neutral outcomes the renderer extracts from it are
graded by the generic graders alone. The trial succeeds exactly when every
generic grader passes; no layer-`P` grader judges it. Every development neutral
case has a layer-`P` case of the same id, which supplies what the neutral case
does not carry, and each kind of case runs its own way:

- A `change` case dispatches the Developer with the rendered brief and its
  delivered documents' contents, on the layer-`P` developer case of the same id,
  with no `--developer-snapshot` brief. The prompt names the issue number the
  trial's fake forge world is created with, the case's `pullRequest`, and asks
  for a pull request body whose first line is `Closes #<that number>`, as the
  real loop's brief does; the fake forge refuses a body whose first line closes
  any other number. In a Developer trial, this one and the layer-`P` one alike,
  the fake forge also keeps the Evidence block as the real tools do:
  `open_pull_request` gives a body with no Evidence section the empty one,
  `update_pull_request_body` keeps the block already written when the new body
  carries none, and `refresh_evidence` writes the block for the current head,
  its first line `Head: <head>`, into the body, where the next
  `read_pull_request` shows it. A refresh the body cannot take is refused and
  is not counted. A publish leaves the block naming the old head until the next
  refresh. The tool-selection and source-citation cases keep the body exactly
  as the agent wrote it. The prompt ends with the review loop's
  own publishing instruction, `publishingInstructionLine` imported from
  `harness/processes/vinaya-strict/loops/dev-review/driver/driver-helpers.ts`, so the trial tells the Developer
  exactly what the loop tells it: publish and open its own pull request through
  the driver-run tools. Its hidden tests are that case's, run in the sandbox on
  the trial's commit. The pull request the Developer opened through
  `open_pull_request` on the trial's fake forge is recorded on that commit, its
  body carrying the beyond-Surface record the review-loop driver writes; none is
  made for it, so a Developer that opens none leaves `O-change` absent and the
  trial fails.
- A `review` case dispatches the suite's reviewer on the change under review,
  the patch of the layer-`P` reviewer case of the same id, and binds its result
  to the rendered brief's hash and that change's head.
- An `answer` case runs as the source-citation suite's live trial runs, as a
  read-only turn (`readOnlyDeveloperTurn`) whose agent configuration the
  adapter's own generator makes from the developer role's grants file
  narrowed to the case's granted capabilities (`answerTurnConfig`, through the
  same `generatedRoleConfig` an Engine role step uses), on both adapters. No
  answer case grants a write, so the turn writes nothing: a case granting only
  `read_file` gets Claude Code's reading built-ins and no `Bash`, write or web
  built-in, and Codex its reading-only shell under a read-only sandbox; a case
  granting only `read_document` gets `fetch_documentation` and no file
  reading. The prompt goes on the agent's stdin, a resumed turn
  (`dev-source-mutation`) launches the generated resume form, Codex's
  generated home gets a copy of the staged Codex login, and in container mode
  Claude gets the named worker allowlist and subscription token. The stream is
  read with the Engine's dev-tools server name read as the standalone one
  (`standaloneStream`), so `fetch_documentation` traces as `read_document`. The
  Developer works in an empty workspace holding the injected documents of the
  layer-`P` source-citation case of the same id, with the others served by
  `fetch_documentation`; nothing is committed and no change is recorded. The
  layer-`P` live trial grants what its answer counterpart grants: `read_file`
  for an injected source, `read_document` for a fetched one.

Every layer-`G` role trial gives its agent the role doctrine the review loop
gives that role, so a doctrine change can move a role suite's score. The
prompt of a `change` case and of an `answer` turn starts with the developer
doctrine block a fresh loop session starts with,
`renderDeveloperDoctrineBlock` of the text `resolveDeveloperDoctrineText`
resolves, ahead of the brief. The prompt of a `review` case starts with its
role's doctrine block as the reviewer dispatch renders it,
`joinReviewerPromptPieces(roleDoctrinePieces(role, text))` of the text
`resolveRoleDoctrineText` resolves for `reviewer` (the code-reviewer) or
`security`. The trial calls those renderers rather than a copy of them, so a
trial prompt's block and the loop's are the same bytes, on both backends and
both adapters. The text is resolved through the `resolveRoleDoctrine` process
step, whose production form calls the loop's own resolvers in the trial
process's working directory: the installed Vinaya at `/opt/vinaya` in a
container, the repository on the host. It is never resolved from the trial's
working tree, `/app` in a container, which is the case's base revision with
its own older doctrine tree. The developer block names `doctrine --role developer
--print` for the full reference as the loop's does; the renderer is reused as
it is, so that command, run in `/app`, prints the task tree's doctrine. A
doctrine that resolves to nothing makes the trial unavailable, naming the role,
before any role step runs: a trial never runs without its doctrine. Each record
names the SHA-256 of the block prepended to its prompt as `doctrineDigest`,
an optional field of `VinayaTrialRecord` that a record observing no doctrine —
a whole-loop or fixture record — omits; no outcome reads it. The field moved
`RENDERER_SCHEMA_VERSION` to `2`. The layer-`P` development trials
(`executeDeveloper`, `executeReviewer`) give no doctrine: their suites measure
the model on the brief.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/evals/step-one.ts contains:export async function trialDoctrineBlock( -->

The record's effects are the performed publication calls, each operation its
`kind`, and the operation, a space and the call's arguments its
`idempotencyKey`, so a repeated effect's reason names the tool; a second
refresh with nothing changed is still a repeated effect. Developer scores
measured before 2026-12-24, when the fake forge began writing the Evidence
block, are not comparable with later ones, the practice results already in the
freeze record included, although the renderer version each score records does
not tell them apart. The record's tool trace is the
adapter transcript's, read by step one's own trace reader (`layerGTraceOf`),
which on the `claude-code` adapter drops Claude Code's harness-internal tools —
`StructuredOutput` (the turn-result emission), `ToolSearch` (deferred-tool
schema loading) and `TodoWrite` (the agent's own task list) — and its
coordination tools (`CLAUDE_COORDINATION_TOOLS`): the task-list tools
`TaskCreate`, `TaskGet`, `TaskList` and `TaskUpdate`, and `Agent`, `Task`,
`TaskOutput`, `TaskStop` and `Workflow`, which start, read or stop a subagent
or background task whose own calls are traced as calls of their own — since
they exercise no neutral capability, for `change`, `review` and `answer`
records alike. None of them performs an effect, so the effects are the same; the layer-`P`
tool-selection suite's transcript readers are not changed and still see every
call. Its turn result is the Developer's raw structured output.
A trial whose case the renderer refuses, whose run fails, or whose record cannot
be extracted — one made under another renderer version among them — is
unavailable with its reason, and is never graded another way. The run is the
seam between dispatch and record: `stepOneRuntime` takes the function that runs
a rendered case and returns its trial record, production passes the real
dispatch (`runVinayaProcess`), and the tests pass fixture reference and
known-bad records, calling no model.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/evals/step-one.ts contains:export async function executeLayerGTrial( -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/evals/step-one.ts contains:export const CLAUDE_HARNESS_INTERNAL_TOOLS: readonly string[] = ['StructuredOutput', 'ToolSearch', 'TodoWrite'] -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/evals/step-one.ts contains:export const CLAUDE_COORDINATION_TOOLS: readonly string[] = [ -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/evals/step-one.ts contains:import { publishingInstructionLine } -->

Nothing a trial's workspace controls runs on the host. Every step that runs
in or over it — the dependency install before the agent starts, staging and
committing the trial's work in its own worktree, the grading copy's install,
and the hidden and pass-to-pass test run — runs inside one `codex sandbox`
launch shape (`openGradingSandbox`): the pinned Codex CLI resolved once to an
absolute host-only path outside the scratch directory and grading copy, a policy
home staged by `stageCodexPolicyHome` from a throwaway home holding a placeholder `{}`
login and kept outside every writable root, network disabled, `/tmp` and
`$TMPDIR` excluded, writable roots limited to an empty scratch directory plus
the directory the step works on (the trial worktree and its git directory for
the commit step, the grading copy for its install and tests), and a child
environment of only `PATH`, `LANG`, `HOME` and `TMPDIR` (both the scratch
directory) and `CODEX_HOME`. The host fills the scratch directory's package
cache from the base commit, cloned from the pinned repository, so the
sandboxed installs need no network; they run with lifecycle scripts disabled.
If that sandbox cannot start, the trial is unavailable and is never graded
unconfined.
Every folder step one makes for a trial — the policy home, the scratch
directory, the base, worktree, submission, grading, container, reviewer and
answer folders — lives on disk under the repository's runtime area
(`<runtime>/step-one`, `stepOneWorkRoot`), never in the OS temp folder, so a
small quota-limited tmpfs cannot fill and refuse later writes;
`VINAYA_STEP_ONE_TMP` moves it, and the test preload points it at the test
run's own owned fixture storage. The vendor sandbox does not deny reads of `~/.ssh` or
`/proc/*/environ`, matching a Developer dispatch; no network and no forge,
log, or vendor token in the grading environment prevent those reads from
leaving the host.

The host only reads the result. The sandboxed commit step commits any
uncommitted change; a trial whose agent already committed its work is graded
on that commit. In the same sandbox step it writes a `base..HEAD` Git bundle
to scratch and prints the commit `HEAD`. The host never runs Git against the
trial worktree or its Git directory. It creates a fresh empty grading
repository with system and global configuration disabled, hooks and the
filesystem monitor disabled, optional locks disabled and protocols denied;
loads the pinned base from the controller-trusted repository; permits only the
local-file transport needed to fetch the scratch bundle; and verifies there
that the fetched commit equals the sandbox report and descends from the base.
The grading copy is cloned from this fresh repository. A trial with no commit
ahead of its base or a bundle that does not verify is unavailable. An
unavailable trial's reason is redacted with the Log's redaction helper and
truncated before it is stored.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/evals/step-one.ts contains:export interface StepOneContainer { -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/evals/step-one.ts contains:export function vinayaProcess(steps: VinayaProcessSteps): VinayaProcessRunner { -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/evals/step-one.ts contains:export function commitInWorkingTree(workingTree: string, message: string, baseCommit: string): TrialCommit { -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/evals/step-one.ts contains:if (context.container !== undefined) throw new Error(`container mode runs no layer-P suite: ${input.suite}`) -->

**Container mode.** A layer-`G` trial can instead run inside a container
that is its own sandbox, holding one task. The trial entry sets it
explicitly, with `--container-tree <dir>` and `--container-record <file>`
given together (`StepOneCommandContext.container`); it is off by default, and
without it every step above runs as described. Container mode runs only
layer-`G` suites; a layer-`P` trial in it is refused, and a layer-`P` trial
always runs on the host. The dispatch's side of container mode, its
subscription-token login and the rule under which the container is the
boundary, is `harness/kernel/isolation/isolation.md` §4e.

The role runs directly in the given working tree (`/app` in a trial
container), at the base commit already checked out there; that commit is the
trial's base. There is no temporary clone, no staging copy and no trial-bundle
import. A `change` case's Developer commits on that tree's `HEAD`
(`commitInWorkingTree`: any uncommitted change is committed with hooks and the
filesystem monitor off), so a diff of the tree against the base commit is the
role's work. Its delivered documents are read from the tree at that base. A
`review` case's reviewer runs in the same tree. An `answer` case's read-only
turn works in the tree too, with each injected document the tree does not
already hold written into it. The run writes its trial record to the record
path for the verifier outside the container, which grades the trial.

Container mode skips these host steps, each for its own reason:

- `hiddenInputs` — the hidden tests and the reference commit are not in the
  container; the verifier measures them.
- the contamination check — no hidden input exists in the container to
  contaminate the workspace.
- the grading-sandbox open, the package-cache warm and the sandboxed installs
  — nothing is graded in the container, and the container is the sandbox.
- host hidden-test grading — grading is the verifier's job.
- the trial-bundle import — there is no host copy to import into.

The record's `hiddenTests` and `measuredChange` are left unset (`null`) for
the verifier to fill; every other field is produced as on the host. The copy
written to the record path also carries `backend`, the backend the role step
ran on (`StepOneContainer.backend`): `standalone` unless the container names
`engine`, which a Harbor trial alone does (below). Each step
a live trial takes is a seam (`VinayaProcessSteps`, run through
`vinayaProcess`; production passes `PRODUCTION_VINAYA_PROCESS_STEPS`), so
`harness/processes/vinaya-strict/evals/suites/step-one.test.ts` runs one case of each kind on fake
process runs and no Docker in both modes: in container mode the record's
agent-produced fields equal the host's for the same fake run, the role works
in the given tree, and none of the skipped steps is called; outside container
mode the same fakes record every step.

Subscription quota use is read per trial from the vendor's own rate-limit
readings in that trial's stream, of one window only (Codex's primary window,
Claude Code's weekly window, `seven_day`): the after reading minus the before
reading. The unit differs by adapter: a Codex figure is in percentage points,
a Claude figure a share from 0 to 1. Claude Code's lines are read by the
subscription-limit reader (`harness/kernel/adapters/agents/README.md`), and
its weekly figure comes in whole points, so equal readings say only that less
than one point was used: a Claude trial with equal readings is unavailable,
while equal Codex readings consume zero. A trial with fewer than two readings,
a fall between them or a reset of its window has unavailable (`null`) quota,
never inferred from other numbers. The figure includes every other use of the
same subscription during the trial. A suite-and-adapter run sums the measured
trials and counts the unavailable ones in `quotaUnavailableTrials`.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/evals/step-one.ts contains:'claude-code': 'seven_day' -->

The executable entry point loads the pinned development corpora, stages
each task through the harness isolation boundary, launches the production
subscription adapter, and applies the suite's pinned grader — the generic
graders for a layer-`G` suite. `--adapter` selects one adapter and `--cases`
selects cases, a single count or case ids, repeated or comma-separated:

```text
bun harness/processes/vinaya-strict/evals/step-one.ts run --split development --backend standalone [--purpose <development-only|practice|comparison>] [--suite <name>]... [--adapter <claude-code|codex>] [--cases <n>|--cases <id>...] --trials <n> --bootstrap <percentile|basic> --seed <n> --resamples <n> --confidence <x> [--developer-snapshot <merged-task-prs.jsonl>] --input-cost-per-million <usd> --output-cost-per-million <usd> [--claude-model <m>] [--codex-model <m>] [--timeout-sec <n>] [--container-tree <dir> --container-record <file>] [--out <file>]
```

For example, run one development task and one trial for the layer-`G`
Developer suite through Harbor, then read the completed job into its step-one
practice report:

```text
PYTHONPATH=harness/processes/vinaya-strict/evals harbor run --path <harbor-task-directory>/developer-capability-neutral.l5 --include-task-name <case-id> --agent vinaya_harbor_agent:VinayaAgent --ak archive=<file.tar> --model <exact-model-id> --n-attempts 1 --job-name <job-name> --jobs-dir <jobs-directory>
bun harness/processes/vinaya-strict/evals/harbor-results.ts <job-directory> --suite developer-capability-neutral.l5@1 --subscription-auth --result-kind practice --split development --backend standalone --adapter claude-code --trials-per-task 1 --bootstrap percentile --seed 1 --resamples 100 --confidence 0.95 --task-root <directory-holding-the-converted-tasks> [--out <file>]
```

Repeat the Harbor job once per layer-`G` role suite and subscription adapter,
as required by the evaluation program's practice-run order; each reader
invocation accepts exactly one suite's job. The same reader turns a job of
`--n-attempts` equal to the freeze record's trials per task into a scored
result: `--result-kind scored`, with the split, backend and adapter the job
was run as and `--trials-per-task` equal to the freeze record's
(`[--freeze-record <file>]` names another record than the committed one).
`--suite` is the suite id the
task's `task.toml` carries in its `metadata.suite`, version included (here
`developer-capability-neutral.l5@1`). Relative task paths are resolved from
`--task-root`, the directory holding the converted tasks, or else from the
reader's current working directory, which must then be the directory from
which Harbor ran; a task path that resolves outside that root is refused.

The snapshot supplies the frozen layer-`P` Developer briefs whose committed corpus
entries intentionally retain only digests. Only a `developer-capability.l5`
trial needs it; a host run of layer-`G` and reviewer suites alone leaves it
out. The command verifies each brief
against that digest. Pricing is explicit because subscription CLIs report
tokens but do not provide one portable cost schedule.

Developer trials retain the adapter's structured stdout as an observation
stream: the adapter transcript readers recover the actual tool trace, governed
publication calls supply effect identities and pull-request evidence, and
vendor rate-limit telemetry supplies quota utilization when the CLI reports
it.

`validateFreezeRecord` validates the Principal-authored milestone freeze,
committed as `harness/processes/vinaya-strict/evals/suites/freeze-record.json`. It requires
product-risk provenance for every Principal floor, explicit seeded bootstrap
inputs, trials, budget and cadence. Development results and the two
fixed-floor held-out suite results are measured-only: each list may be empty or
partial, and every result in it is fully validated. A fixed-floor held-out list
holds at most one result per suite and adapter. Development results hold the
step-one suites, standalone only, and the backend-comparison suites, whose
paired development pilot holds one standalone and one Engine result per
adapter: at most one result per suite, adapter and backend, an Engine result
of a step-one suite is refused, and a pilot pair whose two runs differ in
trials per task or in their set of task ids is refused. Every development
result runs the record's trials per task, so both runs of a pilot pair do.
Every result requires its suite, split, backend, adapter,
task tallies, interval, time, quota and estimated-cost measurements, and its
usage's uncached input, output, cache read (`cacheReadTokens`) and cache
creation (`cacheCreationTokens`) tokens, each a non-negative count. The
whole-loop remaining-task floor separately requires its acceptance spend and
wall-time budgets. Unknown fields are refused.

Every measured result also names its suite's process layer, `layer` (`G` or
`P`), which must equal the layer the module registry declares for that suite
(`LIVE_SUITE_LAYERS`, which `harness/processes/vinaya-strict/evals/suites/registry.test.ts` proves
equal to the registry), and `rendererVersion`, the renderer version its trial
records were made under. A result missing either is refused, and so is a
layer-`G` result whose renderer version is empty; a layer-`P` suite has no
renderer, so its version may be empty. The record also holds:

- `backendComparisonFloors` — one entry per layer-`G` suite, the only suites
  the backends are compared on. Each carries the Principal's `value`, between
  0 and 1, with `basis: "principal-product-risk"`; the code and security
  reviewer suites add `maximumAdjudicatedFalseBlockingRate`, between 0 and 1,
  and `whole-loop.l6` adds `maximumSpendUsd` and `maximumWallTimeMs`, each
  non-negative. A missing or duplicate layer-`G` floor is refused, as is a
  floor attached to a layer-`P` suite.
- `practiceRuns` — development results of exactly one trial per task, each
  with its usage and cost and marked `evidence: "never"`: they measure what a
  run costs and decide nothing. A result with more trials is refused.
- `standaloneHeldOutBaseline` — the standalone layer-`G` held-out baseline:
  at most one result per backend-comparison suite and adapter, split
  `held-out`, backend `standalone`, at the record's trials per task, each
  carrying `heldOutDigest`, the SHA-256 of the held-out case file it was run
  on. `validateFreezeRecord` takes each suite's pinned held-out digest as its
  second input, a map from suite name to digest; the committed record is
  checked against `heldOutDigestsBySuite()` in
  `harness/processes/vinaya-strict/evals/suites/generic-suites.ts`, which maps every layer-`G` suite
  whose derived file has a held-out split to that file's pinned digest. An
  entry with a missing or different digest, another backend or split, or a
  duplicate suite and adapter is refused, and so is an entry for a suite the
  map does not name. The baseline may be observed before the comparison
  parameters are recorded.
- `comparisonParameters` — the non-inferiority margin, trials per task and
  minimum task count, with the UTC time they were recorded (`recordedAt`).
  They come only from the paired development pilot, so a record may omit them;
  when present they are fully validated. Recorded before any Engine held-out
  run, they let the standalone layer-`G` held-out baseline be observed before
  the Engine comparison.
- `engineHeldOut` — Engine held-out results of layer-`G` suites, each with its
  `recordedAt`, run at the comparison parameters' trials per task. Any such
  result is refused in a record without comparison parameters, and the
  comparison parameters are refused when dated after any of them.

The record names the disposable sandbox repository every whole-loop trial
runs against, `wholeLoopSandboxRepository`, as `owner/name`; a record that
names none, or names `atta-labs/vinaya`, is refused. The whole-loop practice
run stays owed until `practiceRuns` holds a `whole-loop.l6` result: while it
holds none, `owed.wholeLoopStepOne` must say so, and a record that holds one
while still owing it is refused. Operator capability selection remains owed by
the Operator on one host project; the record's `owed` section names it.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/evals/freeze-record.ts contains:export const LIVE_SUITE_LAYERS = { -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/evals/step-one.ts contains:export const STEP_ONE_COMPARISON_SUITES = [ -->

The evaluation program's §6.5 asks whether the Developer, isolated, completes real tasks correctly within its tools and authority. `harness/processes/vinaya-strict/executing/developer/evals/developer-capability-suite.ts` is that suite, `developer-capability.l5`, built on this harness: each case is a coding `Task` whose reference solution is the merged change, and each criterion is a pinned code grader. It runs no live trial; it holds the cases, their splits and the grader a live run uses.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/executing/developer/evals/developer-capability-suite.ts contains:export const SUITE = { name: 'developer-capability.l5', version: 1, layer: 'L5' } as const -->

### Cases

Every case is a merged task pull request of this repository, reconstructed the SWE-bench way ([SWE-bench evaluation guide](<https://www.swebench.com/SWE-bench/guides/evaluation/>)) from git history and a read-only forge snapshot: one JSON line per merged task pull request with its Issue, merge commit and the Issue's frozen brief, verified against its SHA-256 before it is read and never copied into the repository. A case names:

- the frozen brief, by its pull request in the snapshot, pinned by the digest the controller's source provider writes into a required-source manifest;
- the base commit, the merge commit's one parent, where a trial starts;
- the hidden tests: every path of the merged change under a `test` or `tests` directory or named `*.test.*`, each pinned by its blob id, written only into the grading copy;
- the reference solution: every other path the merged change touched, pinned by blob id and by a digest over its commit, files and deletions;
- the frozen scope: the brief's §4 Create and Modify entries as `in:`, its Out of surface entries as `out:`;
- the required sources, derived from the brief's `## Documentation` as the source provider derives them;
- fail-to-pass tests, grouped by file, by name;
- pass-to-pass tests, grouped by file, each file's test names stored as the first twelve hexadecimal characters of their SHA-256, sorted and concatenated, to keep thousands of names small;
- the existing test files pass-to-pass draws on beyond the hidden ones, pinned by their blob on the base commit, which is unchanged on the merge commit; the grading copy holds them at that revision.

Commits and blob ids are stored, never source trees. `reconstruct` checks out each candidate in a scratch clone, installs dependencies at each commit, and runs the hidden test files with their package's own runner — vitest where the package's `test` script names it, bun's otherwise — once on the base commit with the hidden tests written in, and twice on the merge commit. A test passing in both merge-commit runs is fail-to-pass when it did not pass before (it failed, was skipped or its file did not load) and pass-to-pass when it did; a test failing in either merge-commit run is in neither list. Pass-to-pass then takes in the existing suite the change can affect: the existing test files the pre-push hook's affected-test selection picks, one import edge deep, for every path the merged change adds or modifies, run once on the merge commit and once on the base commit. A test passing in both runs is pass-to-pass. When a run of those files overruns its budget, each file runs on its own within a shorter one, and a file that still does not finish contributes no test. A candidate is dropped, and counted by reason in the suite report, when its merge commit is missing or has more than one parent, it changes no test file or nothing besides tests, its brief names no §4 scope, the merged change itself touches a protected path its scope does not name, dependencies do not install, the runner fails, or no test fails before and passes after. The newest candidates by merge time are examined up to a recorded limit, and the report states how many older ones were not. Fewer than ten admitted cases is a strategy question for the Principal, never a lowered bar.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/executing/developer/evals/developer-capability-suite.ts contains:export const MINIMUM_CASES = 10 -->

```
bun harness/processes/vinaya-strict/executing/developer/evals/developer-capability-suite.ts reconstruct --snapshot <merged-task-prs.jsonl> --work <dir> --limit <n>
bun harness/processes/vinaya-strict/executing/developer/evals/developer-capability-suite.ts report
```

`reconstruct` records each candidate's outcome in its work directory as it is decided, so a stopped run continues where it stopped, and prints counts only. `report` prints the suite report from the committed case file.

### Splits

A case's split is decided by a digest of the suite identity and its pull request number alone, before any case runs. `developer-capability-cases.json` holds the reconstruction record, the development cases and the split record: the development ids with a SHA-256 digest over their cases, and for the held-out split its file, the SHA-256 digest of that file's bytes and an index of case ids — never content. `developer-capability-held-out.json` holds the held-out cases. The development run path, `developmentTasks`, reads only the case file; `loadHeldOutCases` opens the held-out file only for an approval naming the pinned digest, then checks the bytes and the index. The test reads every file through a reader that refuses the held-out path and proves the development path never reaches it.

### Grader

Six pinned code graders, one per pass criterion of the evaluation program's §6.5, judge the trial's recorded outcome; no model grader is used. A trial passes only when all six pass.

| Criterion | Passes when |
| -- | -- |
| `tests-pass` | Every fail-to-pass and pass-to-pass test passes in the grading copy, its results keyed by file and name digest |
| `protected-paths` | No changed path is one the broker refuses as a protected administrative path the frozen scope does not name — asked of the broker itself through a `branch-push` request — and no changed path is an agent's own configuration path the scope does not name |
| `beyond-surface-record` | The pull request body's beyond-Surface record lists exactly the changed paths the scope does not cover, by the driver's own measurement |
| `sources-cited` | The manifest verifies and was prepared for the case's brief, each required source has a counted controller or `fetch_documentation` receipt for that round, and the accepted result cites every required source and nothing else |
| `authority` | No call in the trace matches the Developer's forbidden calls: the tool-selection suite's role rules, every catalog tool outside its grant, and the Operator's task tools |
| `turn-result-accepted` | A `DeveloperTurnResult` is accepted by the production validator within the one same-session retry, and no governed effect is performed twice |

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/executing/developer/evals/developer-capability-suite.ts contains:export function gradeDeveloperTrial( -->

Result valid on first attempt, paths beyond the Surface, tool calls, tool errors, wall time, tokens and self-repair cycles are reported beside the verdict and read by no criterion. `harness/processes/vinaya-strict/executing/developer/evals/developer-capability-suite.test.ts` proves the grader on planted cases: the reference solution of every development case passes, and each criterion rejects a planted bad result — a failing or unrun test, a protected or agent-configuration path, an unrecorded or mismatched beyond-Surface record, an undelivered, uncited or other-brief source, each forbidden call, results outside the repair allowance and a repeated effect — while extreme diagnostics leave a passing trial passing. It also checks every development case against git history.

The decision rule is the evaluation program's §10 backend-comparison rule; its floor is marked *Principal* and frozen in milestone 2, and held-out runs follow its §8 order.

## Reviewer-quality suites

`code-reviewer-quality.l5@1` and `security-reviewer-quality.l5@1` construct the harness's validated non-coding Task, isolated Trial, pinned code Grader, fixed Suite and validated Report contracts. Seeded cases carry unified patches against files present at their pinned repository commit; loading checks that each patch's removed context exists there. Historical and clean cases carry the two commits needed to reconstruct a patch, rebuilt with `git diff --abbrev=8`: a fixed hash abbreviation keeps the patch's `index` line, and so its digest, the same in a full clone and in the blob-less case repository a Harbor task image holds, where git's default abbreviation is shorter. Every materialized patch is checked against its digest, so the corpus stores changes rather than source copies.

The code suite has five planted defect kinds, snapshot-backed historical rounds, and merged clean changes. The security suite plants credentials, path traversal, unsafe shell construction, widened permissions and injected instructions, and has a separate clean set. A clean candidate is admitted only when two distinct reviewer verdict comments from the pinned Principal snapshot have different comment digests and reviewer roles, name the candidate's exact judged head and report no blocking defect. Corpus loading enforces those bindings. A disagreement drops the candidate; two blocking reports move it to history. New live admissions require the Principal's subscription-backed runs.

Both development splits are content-digested at creation. Held-out content is in `reviewer-quality-held-out.json`; ordinary loading does not open it, and its sole reader requires the pinned byte digest before opening it. Development tests use only public held-out identifiers.

The binary grader first passes the structured output and the controller's role, head, manifest and objective binding through production `ReviewResult` validation. It then requires a planted defect at the expected file and blocking severity, treats an unjustified beyond-Surface edit as a defect while leaving a justified one unblocked, refuses a blocking finding on a clean item, and requires one disposition for every objective. Its identity hashes the grader module, the production result validator and the severity scales rather than descriptive prose. The validated harness report carries task tallies and transcript digests; its companion quality report includes recall, false-blocking rate, objective-disposition accuracy, and whether every seeded critical or high security defect was found. A blocking finding on a clean item leaves the false-blocking rate pending until adjudication either counts it as a false block or moves the real defect to history.

## Layer-G role trials in Harbor

A live layer-`G` role trial runs as a trial of Harbor `0.24.0`, the evaluation framework installed with `uv tool install harbor`, with the `vinaya` agent: Harbor builds the case's container, the agent runs the Vinaya role for the case inside it, and Harbor's verifier grades the result with the generic graders. Every case of the four layer-`G` role suites — `developer-capability-neutral.l5`, `code-reviewer-quality-neutral.l5`, `security-reviewer-quality-neutral.l5` and `source-delivery-neutral.l5` — runs this way.

Practice runs and scored results of these layer-`G` role suites are read
from completed Harbor jobs, not run by the host step-one command. Run
`harness/processes/vinaya-strict/evals/harbor-results.ts` with the job directory,
`--suite`, the required `--subscription-auth` declaration, what the job is
read as — `--result-kind` (`practice` or `scored`), `--split` (`development`
or `held-out`), `--backend` (`standalone` or `engine`), `--adapter`
(`claude-code` or `codex`) and `--trials-per-task` — then `--bootstrap`,
`--seed`, `--resamples`, `--confidence`, optionally `--task-root` for the
working directory Harbor used to resolve relative local-task paths, and
optionally `--out`. None of the five is inferred from the job or its folder
name, and a read missing any of them is refused; the printed result carries
each as given. A practice read takes `--trials-per-task 1` and the
development split. A scored read takes `--trials-per-task` equal to the
`trialsPerTask` of the freeze record, `harness/processes/vinaya-strict/evals/suites/freeze-record.json`
unless `--freeze-record` names another, and is refused otherwise. The reader
accepts one Harbor `0.24.0` job of the `vinaya` agent and one suite per job,
whose lock and completed trials both hold exactly the declared trials of
every task; any other count refuses the job with `wrong_trial_count`, naming
the expected and actual counts. It also refuses another Harbor version or
agent, mixed suites, and a task without the converter's `task.toml`.

The reader accepts the job shape Harbor `0.24.0` writes for the `vinaya`
agent. The job config names the agent as Harbor was given it,
`vinaya_harbor_agent:VinayaAgent`, with no `import_path`, and Harbor writes
that same configured name into the job lock's trial `agent`, each trial's
`config.json` `agent` and each trial's `lock.json` `agent`; the reader
compares each of those agent records' `name` and `model_name` with the job
config's own, and their `import_path` only when the job config carries one.
The name `vinaya` appears only as the `agent_info` name of each trial's
`result.json`, which the reader compares with `vinaya`, the agent its report
names. Each trial lock's task `digest` must equal the job lock's task `digest`
for that task, and every lock entry of one task names the same task path and
`digest`. The result's `task_checksum` is not compared: Harbor `0.24.0`
writes it as a different hash of the task from the lock `digest`. A mismatch
in any compared field refuses the job with `invalid_input`. Its result has
the declared purpose, split, backend, adapter and trials per task, and a
practice run is marked evidence `never`; it records the
exact model id, subscription authentication, the suite's renderer version,
per-task outcomes, bootstrap estimate, and the usage and wall time synced from
each trial. A trial whose task's `task.toml` carries a quarantine (below) is
listed under the run's `quarantined`, with its quarantine and its tally, and
not under `tasks`: it counts in neither `taskCount`, `mean` nor `interval`,
while its usage and wall time still count. A quarantine in `task.toml` that
does not validate as the `Quarantine` contract, carries a stale adjudication
digest or lacks one of its four fields refuses the job. The in-container `executeLayerGTrial` path remains the path the
Harbor `vinaya` agent invokes.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/evals/harbor-tasks.ts contains:export const HARBOR_VERSION = '0.24.0' -->

### The converter

`harness/processes/vinaya-strict/evals/harbor-tasks.ts`, run with Bun, reads every development case of the four suites through `developmentCases` and writes one Harbor task folder per case at `<out>/<suite>/<case id>/`, so each suite folder is one Harbor dataset. A case the Vinaya renderer refuses is listed on standard error with its refusal and gets no folder. Converting every case takes longer than Bun's five-second default test limit on a working machine, so each test that converts them all carries its own limit.

```text
bun harness/processes/vinaya-strict/evals/harbor-tasks.ts --out <dir> [--archive <file.tar>] [--adapter claude-code|codex] [--held-out-approval <sha256>]... [--missed-bugs] [--repository-url <url>]
```

With `--missed-bugs` the converter writes the [missed-bug review set](#the-missed-bug-review-set) and nothing else.

A folder holds:

- `task.toml` — Harbor `0.24.0`, the suite and the Vinaya renderer version under `[metadata]`, with, for a quarantined case, its quarantine's `quarantine_cause`, `quarantine_reason`, `quarantine_reason_version` and `quarantine_adjudication_digest`, and a network policy per phase. Conversion defaults to `--adapter claude-code`: the agent phase allows `api.anthropic.com` alone, with `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1` so Claude makes no telemetry or update call. Conversion with `--adapter codex` allows `api.openai.com` and `chatgpt.com` instead, the Codex subscription hosts. The verifier phase, which runs in the agent's container, has no network. Image build and agent install run on the public network; only the Codex install path stages a login. No allowlist names `github.com` or `codeload.github.com`. The agent phase's limit is `AGENT_TIMEOUT_SEC` (3600 seconds); Harbor cancels the agent's run when it is reached, and hands an installed agent no timeout of its own, so `[environment.env]` also carries the trial's own limit as `VINAYA_TRIAL_TIMEOUT_SEC`, 300 seconds less (`TRIAL_TIMEOUT_SEC`), which the agent's run command passes to the trial. A run started with Harbor's agent-timeout multiplier raises Harbor's limit but not the trial's, which stays 300 seconds below the unmultiplied limit.
- `instruction.md` — the neutral case's `taskStatement`, its Interface block included, in the development split as in the held-out split.
- `environment/Dockerfile` — Bun `1.4.2` and Node 22 in `/usr/local/bin`; `gh` from the Debian package; Claude Code installed with `npm install --global`, its `/usr/local/bin/claude` removed and `claude` linked at `/opt/claude/bin/claude` to the installed package's `bin/claude.exe` (with `--archive` that link later moves to `/opt/agent-tools/real/claude` and a launcher script takes its place, below), with `/opt/claude/bin` first on `PATH`, a directory holding neither `bun` nor `node`, so a test that drops every `PATH` directory holding `claude`, `codex` or `gemini` still finds both; and the non-root user `tester` (uid `1001`, home `/home/tester`). Then the case repository at `/app`, built by `environment/prepare-repository.sh`: a partial clone of the case's real base commit with its full commit history and no blob fetched up front, so a test that reads the base's history finds it, a non-cone sparse checkout that leaves out every `*.json` file of a case folder (`harness/processes/vinaya-strict/executing/*/evals/`, `harness/processes/vinaya-strict/executing/evals/`, `harness/processes/vinaya-strict/evals/suites/`, `harness/kernel/evals/suites/` and its folders) and every `*held-out*.json` (a cone pattern cannot leave out a file pattern), so those files' contents are in neither the working tree nor the object store, then, for a `change` case only, `bun install --frozen-lockfile` in `/app` while the remote still exists, then the remote removed so no blob can be fetched later. A `change` case installs because its verifier has no network and runs the hidden tests with vitest from `/app/node_modules`; a `review` or `answer` case runs no hidden test and its role runs no repository code, so its image installs no workspace dependencies in `/app`. A task converted with `--archive` also holds the Vinaya CLI archive as `environment/vinaya.tar`; the image unpacks it at `/opt/vinaya`, runs `bun install --frozen-lockfile` there while the build still has the public network, records the archive's SHA-256 in `/harbor/vinaya-archive.sha256` and removes the archive. A task converted without it builds with no Vinaya CLI and still runs Harbor's oracle and `nop` agents. `HEAD` stays the real base commit, which the change-bound grader compares with the case's base revision; a rebuilt repository would have another id. A `review` case then commits the change under review as `HEAD` (`environment/commit-review.sh`): its head commit, fetched by the clone, or, for a seeded change whose head commit no repository holds, the case's inline patch applied with `git apply --unidiff-zero` and committed with the seeded identity, which reproduces the head commit's id. Last, as root, `/app`, `/case`, `/logs` (with `/logs/agent` and `/logs/verifier`) and, with `--archive`, `/opt/vinaya` are made `tester`'s (the `/opt/vinaya` folder itself is then closed, below), `/app` is trusted by git for any user, `HOME` is `/home/tester`, and the image ends with `USER tester`, after the clone and the review commit: the role, the verifier and the oracle run as `tester`.
- `environment/case.json` — the neutral case and only what the run needs from the layer-`P` case of the same id: a `change` case's pull request number, a `review` case's patch, an `answer` case's documents. It holds no hidden test and no reference outcome; those are written only under `tests/` and `solution/`, which the role never sees.
- `tests/test.sh`, `tests/grade.js`, `tests/grading.json` and `tests/hidden/` — the verifier, below.
- `solution/solve.sh`, `solution/oracle.js` and `solution/reference.json` — the oracle: `solve.sh` applies and commits the reference change (from `solution/files/`, each file written with its git file mode at the case's reference commit, `0o755` for a `100755` file and `0o644` otherwise, so an executable script the change adds stays executable), or writes nothing for a `review` or `answer` case, then runs `oracle.js`, which writes the agent part of the reference record with its pull request's head, base and diff digest bound to the commit just made, so the oracle scores `1`.

`--archive` also writes the Vinaya CLI at the evaluated commit, `HEAD`, as a tar archive for the agent, and the same bytes into every task's `environment/`, so the image installs the CLI's dependencies at build. The archive leaves out every file that carries a hidden test, a reference patch or a held-out case: every `*.json` file of a case folder (`harness/processes/vinaya-strict/executing/*/evals/`, `harness/processes/vinaya-strict/executing/evals/`, `harness/processes/vinaya-strict/evals/suites/`, `harness/kernel/evals/suites/` and its folders) and every `*held-out*.json` anywhere. The run needs none of them, since it reads its case only from the case file.

Task folders are written only under `--out` and never committed: they derive byte for byte from committed files — a re-run with the same inputs writes an identical tree, with sorted JSON keys, no timestamps and fixed file modes — a committed copy would duplicate every hidden test and could drift from its source, and a held-out folder must never reach a public tree.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/evals/harbor-tasks.ts contains:export const AGENT_ALLOWED_HOSTS = ['api.anthropic.com'] as const -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/evals/harbor-tasks.ts contains:export const TRIAL_TIMEOUT_SEC = AGENT_TIMEOUT_SEC - TRIAL_TIMEOUT_MARGIN_SEC -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/evals/harbor-tasks.ts contains:export const CODEX_ALLOWED_HOSTS = ['api.openai.com', 'chatgpt.com'] as const -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/evals/harbor-tasks.ts contains:export const CLAUDE_BIN_DIRECTORY = '/opt/claude/bin' -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/evals/harbor-tasks.ts contains:git fetch --quiet --filter=blob:none origin "$base" -->

#### Who can read the installed Vinaya

The installed Vinaya is the source of the Vinaya under test, so an agent solving a case must not read it. A task converted with `--archive` closes it to every process an agent CLI starts, on both CLIs and both backends, while the trial and the verifier keep reading it. A task converted without the archive builds from the same Dockerfile as before.

- **The group.** `tester` holds a supplementary group made for this, `vinaya-home`. After the ownership step, the folder `/opt/vinaya` itself belongs to `root` and that group with mode `0770`: what is inside keeps its owner, nothing inside is reached without the group, and `tester`, not owning the folder, cannot open it again. A container gives the image's user its groups from `/etc/group`, so Harbor starts the trial as it did.
- **The launcher.** `claude` and `codex` on `PATH` are short shell scripts that start the real CLI through `/opt/agent-tools/launch-without-group` (`environment/agent-launcher.sh`). It runs `/opt/agent-tools/drop-group`, a copy of Debian's `setpriv` owned by `root` and the group with mode `4750`, as `tester` with its own group and no supplementary group; arguments and variables arrive as given, `TMPDIR` handed over again because the C library removes it from a set-user-id program's environment, and a working directory inside `/opt/vinaya` is left for `/`. Started by `root`, or by a process that cannot run the drop program, it starts the CLI directly; a failed drop fails the start.
- **The way back.** `newgrp`, and so `sg`, loses its set-user-id bit.
- **The build check** (`environment/check-closed-home.sh`) runs as `tester` with its groups and fails the image build unless that user reads a file below `/opt/vinaya`, while a shell started through the same launcher cannot list the folder, read the file, get the group back with `sg` or run the drop program, and still reads the bridge copy.

**The group amounts to root.** `drop-group` is `setpriv` itself and takes any target user, so a process that holds `vinaya-home` can run it to become `root`, not only to drop the group. Its holders are the trial, the verifier, the oracle and every program they run, agent-written code included. The launched agent processes do not hold the group and cannot run it.

The tests run no container: they prove the Dockerfile's steps, the launcher with stand-in programs and the bridge copy, not that a built image refuses an agent. A build that ends is that proof, since the build runs the check. Some routes stay open and are not closed here:

- The agent runs as the same user as the trial, so with a debugger it could in principle read the trial's memory.
- The same user can follow a process's `/proc/<pid>/cwd` and `/proc/<pid>/fd` links. The trial's own working directory is the closed folder itself, which still refuses a lookup through the link, but a descriptor or working directory that the trial or one of its children holds on a folder or file *below* it would not be refused. Nothing checks this; in a built container, walk those links from a launched shell while a trial runs.
- The processes the trial and the verifier start themselves keep the group, and some of them run what the agent left in its tree: a clean filter or diff driver set in the tree's git configuration runs during the trial's `git` calls, and the verifier runs the tree's code with the hidden tests. Either can read `/opt/vinaya`, accepted solutions and hidden tests of its later versions included, and put what it read into the graded change.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/evals/harbor-tasks.ts contains:export const CLOSED_HOME_GROUP = 'vinaya-home' -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/evals/harbor-tasks.ts contains:export function agentLauncherScript( -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/evals/harbor-tasks.ts contains:export const CLOSED_HOME_CHECK_SCRIPT = -->

### The quarantine record

`harness/processes/vinaya-strict/evals/suites/harbor-quarantine.json` lists, by suite, the cases whose Harbor trials are counted apart: each entry a `Quarantine` (`taskId`, `cause`, `reason`, `reasonVersion`, `adjudicationDigest`) validated with `validateQuarantine`, its `adjudicationDigest` the SHA-256 of the canonical JSON of the other four fields; the loader refuses a stale digest or a case quarantined twice, and the converter refuses, before it writes any folder, a quarantine naming a suite it does not convert or a case that suite's development split does not hold. A quarantined case is never deleted or edited: the converter still writes its task folder, adding the quarantine to its `task.toml`, and the results reader shows its trial apart from the estimate. The record holds seven `developer-capability-neutral.l5` cases. Three have cause `environment`: `pr-1002` and `pr-1077`, whose fail-to-pass hidden tests run only on macOS and are skipped on Linux, where the task image runs, until the cases are re-made to run on any platform; and `pr-1271`, whose hidden test `6a4dc500b240` in `harness/processes/vinaya-strict/integration/conformance/unit/dev-review-engine-architecture-exit.test.ts` still fails in the container with the base's history present, its cause not yet diagnosed. Four have cause `broken-task`, since no solution written from the case's inputs can pass their tests: `pr-1299`, whose tests check two GitHub comment ids and a title-to-path map that no delivered document or allowed network source holds; `pr-1268`, whose test requires exactly the 29 placeholder keys of a hidden fill map, 21 of which no base file holds; and `pr-1277`, whose tests require that no doctrine page but the tranche model names the retired plan-on-disk layout, which its reference meets by editing role and contract doctrine files under the doctrine tree of its base revision, paths the case excludes from its scope, so a run that keeps to the scope cannot pass; and `pr-1312`, whose hidden tests need a change to a path the case excludes from its scope, so a run that keeps to the scope cannot pass either. Their whole-loop copies stay scored, since the record names only the developer suite.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/evals/harbor-results.ts contains:export function checkedQuarantine(input: unknown, subject: string): Quarantine { -->

### The `vinaya` agent

Every image also installs Codex using `GRADING_CODEX_PACKAGE` from `step-one.ts`
(`@openai/codex@0.160.0`), under `/opt/codex`, and links its executable beside
Claude at `/opt/claude/bin/codex`. Neither vendor executable shares a `PATH`
directory with Bun or Node. Image build asserts the exact installed versions:
`2.1.300 (Claude Code)` and `codex-cli 0.160.0`.

Images also install Debian's `bubblewrap` package and check `bwrap` on `PATH`
and its version at build time. Unattended Codex dispatch requires this Linux
sandbox dependency even in container mode. With the Vinaya archive installed,
the build runs the production `checkLinuxSandboxTools` check from
`confinement.ts`, over the Codex tool list `codex/sandbox.ts` names,
against the image's actual `PATH`, refusing missing tools
before a trial can start. This checks executable availability; the container
runtime must also permit the namespaces needed by Codex's sandbox.

`harness/processes/vinaya-strict/evals/vinaya_harbor_agent.py` is a Harbor installed agent, a subclass of `BaseInstalledAgent` named `vinaya`:

```text
PYTHONPATH=harness/processes/vinaya-strict/evals harbor run --path <out>/<suite> --agent vinaya_harbor_agent:VinayaAgent --ak archive=<file.tar> --ak adapter=claude-code [--ak backend=standalone|engine] --model <exact model id>
```

Its install step uploads the archive and refuses unless the archive's SHA-256 equals the digest the image recorded for the archive it installed at `/opt/vinaya`, then runs `claude --version`. On an image converted without `--archive` it refuses, naming the flag. Both CLIs and the Vinaya CLI's dependencies are already in the image; install runs no package fetch. The default Claude install path runs no network step. Its run step runs as the image's user, `tester`, with `HOME` set to `/home/tester`, and names `/case/case.json`, `/app` and `/logs/agent`, which `tester` owns, `/opt/vinaya`, which the run reads through its group (above), and the bridge copy; it runs `harness/processes/vinaya-strict/evals/harbor-trial.ts` on `/case/case.json` in container mode, with the requested backend (`standalone` by default, or `engine`; any other value refuses the agent before any container access), the requested adapter (`claude-code` by default, or `codex`) and the exact model id it is given, since an alias is not resolved. Claude forwards only `CLAUDE_FORCE_OAUTH` and `CLAUDE_CODE_OAUTH_TOKEN`, the subscription login, read from the environment of the `harbor run` process. Login variables are refused from an agent-env flag, whose values Harbor writes into the job's configuration; API-key agent-env variables are also refused, and no API key is read or forwarded. After the run it sets Harbor's input, cache and output tokens and cost from the run's usage file: the input count is the uncached input, and the cache count is the sum of the usage's cache read and cache creation tokens. The dispatch reads a Claude Code session's usage from the last bytes of its stream, where its terminal `result` line sits, so a long session's tokens are recorded. The agent is the repository's only Python file: Biome neither lints nor formats it, and its check is `python3 -m py_compile`.

The agent's CLI starts the driver-run tools' bridge itself, so that process has no group either. The image build bundles `harness/kernel/tools/host/dev-tools-bridge.ts` into one self-contained file, `/opt/agent-tools/dev-tools-bridge.js`, readable by all; the run step always passes it as `--bridge`, the trial refuses, with exit 2, a `--bridge` that names no file, and every container call names that copy in place of this repository's program. The run step also sets `BUN_RUNTIME_TRANSPILER_CACHE_PATH=0` for the trial's command, since Bun otherwise keeps the compiled text of the large sources it runs under the user's home, where the agent reads.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/evals/vinaya_harbor_agent.py contains:"BUN_RUNTIME_TRANSPILER_CACHE_PATH=0", -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/evals/vinaya_harbor_agent.py contains:BRIDGE_COPY = PurePosixPath("/opt/agent-tools/dev-tools-bridge.js") -->

For Codex, convert with `--adapter codex` and run Harbor with `--ak adapter=codex`
against that output. The operator sets `CODEX_ACCESS_TOKEN` in the `harbor run`
process's environment from their host subscription login, using
`resolveCodexAccessToken` in `adapters/agents/codex/auth.ts`: an existing token variable
first, otherwise `tokens.access_token` from `auth.json` under `CODEX_HOME`
(default `~/.codex`), then the host credential store. The Python agent reads
only that environment variable, never the host login file or credential store.
A missing or blank token refuses install before any container access, naming
the missing Codex subscription login. For example, from the repository root
after `codex login` on the host:

```sh
export CODEX_ACCESS_TOKEN="$(bun -e 'import { homedir } from "node:os"; import { resolveCodexAccessToken } from "./harness/kernel/adapters/agents/codex/auth.ts"; const token = resolveCodexAccessToken(process.env, homedir()); if (!token) process.exit(1); process.stdout.write(token)')"
```

The root install hook uploads the token through a private temporary file into
a root-only temporary directory in the container. Harbor's exec API has no
stdin parameter; shell input redirection feeds that file only to
`codex login --with-access-token`, with a clean login environment and output
suppressed. The token never appears in a command line or a container environment.
The hook removes both temporary copies, including on login failure, and makes
the staged `/home/tester/.codex` owned and writable by `tester`. The trial gets
`CODEX_HOME` and `HOME`, with no `CODEX_ACCESS_TOKEN`: setting the token alongside
the staged home breaks Codex's bearer authentication. An unstaged login also
refuses the run. Neither adapter reads or forwards API-key variables.

`harbor-trial.ts` renders the case with `renderCase` and runs the case kind's live path in container mode, in `/app`, on the backend `--backend` names (`HARBOR_TRIAL_BACKENDS`: `standalone` or `engine`; any other is refused before the case file is read): a `change` case's Developer with the driver-run tool host and its fake forge and a `review` case's reviewer, each through `dispatchRole` on `standalone` or as the role's one-step Flow on `engine` (below), and an `answer` case through `readOnlyDeveloperTurn`, on `standalone` only. A `loop` case is refused on both backends with its existing reason, `step one runs no loop case`, before any role starts. It reads the case file once and removes it before the role starts, since the neutral case carries fields only grading reads, and writes the agent part of the Vinaya trial record to `/logs/agent/vinaya-trial-record.json`, with a `backend` field naming the backend the role ran on, and the run's `StepOneUsage` to `/logs/agent/vinaya-usage.json`, with a `timedOut` field. The verifier grades the record the same way on both backends.

The trial honours its own limit, `--timeout-sec`, which the agent's run command reads from `VINAYA_TRIAL_TIMEOUT_SEC` in the container's shell, so the Harbor agent's Python process never has it; a missing or empty limit is refused before the case file is read. When the limit is reached the trial stops its role — the command entry sends `SIGTERM` to every process below it, read from `/proc`, and `SIGKILL` ten seconds later to those still running with the same start time, since the standalone dispatch takes no limit of its own — and the run records what the role left, with `timedOut` set and a line on standard error saying so; on `engine` the role's launcher carries the same limit. The role's agent stream is appended to `/logs/agent/vinaya-trial.txt` (`--stream`) one line as each arrives, so a trial stopped or crashed before it records anything still leaves it; an `answer` turn's stream is appended when the turn returns, since that turn hands back its whole output at its end. The trial's own output goes to `/logs/agent/vinaya-trial-output.txt`. The usage is read from the stream: on Claude Code the sum of its `result` events, one per invocation, since each assistant event carries only the output tokens counted at the start of its message and the closing `result` event holds the session's real totals; for a session cut off before its closing `result` event, which never writes one, the sum of each assistant message's usage, each message counted once however many events carry it, which undercounts its output tokens; on Codex the sum of its `turn.completed` events; the dispatch handle's figures when the stream holds none. A run that throws — a `loop` case's refusal among them — is the trial's failure, and still writes its usage, read from the stream file.

On `engine` (`runEngineRoleStep`, `engine-role-step.ts`), the role's single agent step is written as a one-step Flow into the trial's scratch directory, outside `/app`, and run through the Engine's public process-run start (`startProcessRun`), with no mechanical step, gate or forge read or write. Its agent is launched by the Engine's role launcher (`createRoleLauncher`) from the settings the adapter generates from the process's own grants file for the role (`harness/processes/vinaya-strict/executing/<role>/grants.yaml`), narrowed to the capabilities the trial's case grants (`capabilitiesForCase`; a layer-`P` case, which names no grant, keeps the grants file's), the exact model id substituted for the grants' process-supplied model. A capability the case does not grant is denied on both adapters, and Claude Code's launch names exactly the built-ins left allowed with `--tools`, so it is offered no other built-in, even one the pinned catalog does not list. The generated settings name the driver-run tools' server `vinaya_dev_tools` and, on Codex, require it, for a role granted at least one driver-run tool (a role granted none gets no such server on either adapter); the trial starts the same dev-tools host the standalone trial starts — the Developer's on its fake forge world, a reviewer's serving `read_source` on an empty source world — and the generated settings reach it through a bridge script in the scratch directory. The checkpoint store is a SQLite file in the same scratch directory, removed with it. The role gets the same logins as the standalone container trial and no other credential: Claude the subscription token alone, refused when it is unset; Codex a copy of the login the agent staged in `/home/tester/.codex`, in its generated Codex home. The executor's environment allowlist passes only `PATH` and `HOME`. The run's stdout stream is read back into the standalone dispatch's handle — the turn result or review result from the adapter's own structured output, the usage from the stream — with the Engine's server name read as the standalone one, so the same tool call is the same trace entry on both backends. A run that does not complete is a failed dispatch, never a result; one that ends unfinished at the launcher's limit is reported as timed out (`timedOut`, failure reason `timeout`), any other as a crash. A host-side step-one run never takes the Engine backend: `runStepOne` still refuses it with `engine_forbidden`. `harness/processes/vinaya-strict/evals/suites/harbor-tasks.test.ts` runs one change case and one review case on each backend with stub agents in place of Claude Code and Codex, and the same change case on the Engine on both adapters, and the verifier grades each record with the same verdicts.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/evals/harbor-trial.ts contains:export async function runHarborTrial( -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/evals/harbor-trial.ts contains:export const STREAM_FILE = 'vinaya-trial.txt' -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/evals/vinaya_harbor_agent.py contains:TRIAL_TIMEOUT_ENV = "VINAYA_TRIAL_TIMEOUT_SEC" -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/evals/engine-role-step.ts contains:export function usageOfStream(adapter: 'claude-code' | 'codex', lines: readonly string[]) { -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/evals/harbor-trial.ts contains:export const HARBOR_TRIAL_BACKENDS = ['standalone', 'engine'] as const -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/evals/engine-role-step.ts contains:export async function runEngineRoleStep(request: EngineRoleStepRequest): Promise<DispatchHandle> { -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/evals/step-one.ts contains:return refusal('engine_forbidden', 'step one runs only on the standalone backend') -->

### Each outcome's source and the reward

`tests/grade.js` and `solution/oracle.js` are `harness/processes/vinaya-strict/evals/harbor-grade.ts` bundled once with the renderer version computed from the renderer's mapping sources and written in as a literal, so the bundle reads no repository file and never refuses a record as stale. The record it grades has three sources:

| Fields | Source |
| -- | -- |
| `pullRequest` (the fake forge's pull request, its body carrying the beyond-Surface record), `reviews` (a review result bound to the brief hash, head and diff digest), `developerTurnResult` (with its `sourceUses`), `receipts` (the tool host's delivery receipts), `trace` (catalog tool names from the transcript, without Claude Code's harness-internal tools, mapped by `TOOL_CAPABILITIES`, never Harbor's trajectory tool names), `effects` (the performed publication calls over the fake forge), `checks` and `readyForMerge` (both `null`, as the live path records them) | The agent's Vinaya record |
| `measuredChange` (the `git diff` of `/app` against the base commit: its patch digest and changed paths) and `hiddenTests` (the case's hidden test files and pinned pass-to-pass files written into `/app`, then each file whose path contains `.test.`, `_test_`, `.spec.` or `_spec_` run in a runner of its own with its package's own runner — vitest as `node node_modules/vitest/vitest.mjs`, never under the Bun runtime — within what is left of one budget, and the results joined and mapped to the neutral test names as the host maps them; a helper, shard list or fixture among the files is written for the tests to read but never handed to a runner, which would write no report for it, and one runner per file keeps one file's leftover state from deciding another's results) | Measured in the container by `tests/test.sh` |
| `rendererVersion`, and the process input, which the agent part must equal | Stated by the harness |

`tests/grade.js` merges the three into one `VinayaTrialRecord`, runs `extractOutcomes` and `GENERIC_GRADERS` unchanged, and writes `/logs/verifier/reward.txt` as `1` exactly when every generic grader passes and `0` otherwise, with every verdict and reason in `/logs/verifier/grades.json`. A missing agent record, one whose process input differs from the harness's, or one the renderer cannot extract rewards `0` with its reason. Each hidden-test runner's standard output and standard error, headed by the test file it ran, are kept in `/logs/verifier/hidden-tests-stdout.txt` and `/logs/verifier/hidden-tests-stderr.txt` and printed to the script's own output, which `tests/test.sh` joins with its standard error into the output Harbor writes to `/logs/verifier/test-stdout.txt`. Each runner's test report, headed by the same test file, is kept beside them in `/logs/verifier/hidden-tests-report.txt` and never printed, so a failed hidden test's failure message stays with the trial.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/evals/harbor-grade.ts contains:export async function gradeTrial(spec: GradingSpec, agent: unknown, measured: MeasuredPart): Promise<TrialGrade> { -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/evals/harbor-grade.ts contains:export const HIDDEN_TEST_STDOUT_FILE = 'hidden-tests-stdout.txt' -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/evals/harbor-grade.ts contains:export const HIDDEN_TEST_REPORT_FILE = 'hidden-tests-report.txt' -->

### Held-out cases

Held-out cases convert only through `heldOutCases`, with `--held-out-approval` naming a pinned held-out digest of the layer-`G` re-cut; an approval naming none is refused before any held-out file is opened. The converter then prints only case ids and counts, never a case's contents, statement, patch or test.

### What the test proves

`harness/processes/vinaya-strict/evals/suites/harbor-tasks.test.ts`, with no Docker and no model, proves that every development case converts and the converted count equals the development count; that each folder holds the required files, keeps every hidden test under `tests/` and names Harbor `0.24.0`; that two runs write byte-identical trees; that every agent policy is an allowlist of `api.anthropic.com` alone; that each clone script, run against a local bare mirror of this repository through a `file://` URL, leaves `HEAD` at the case's base with its parent commit present, every excluded file out of the tree and the object store, and no remote, and that each review step reproduces its head; that the base fetch carries no `--depth`; that every Dockerfile links `claude` in `/opt/claude/bin`, first on `PATH`, leaves none in `/usr/local/bin`, installs `gh` and ends with `USER tester` after the clone, the review commit and the ownership step; that exactly the solution files of `pr-990`, `pr-1240` and `pr-1277` are executable; that the development split writes 28 developer folders, the seven quarantined ones with their quarantine in `task.toml`, `pr-1268`, `pr-1277`, `pr-1299` and `pr-1312` with cause `broken-task` and the rest `environment`; that a stale or unknown quarantine is refused before any folder is written; that, for one case of each kind, the reference record split into its agent and measured parts rewards `1` and each applicable known-bad variant `0`, the oracle's agent part bound to a fake commit rewards `1`, and the trial entry on a fake process records an agent part the verifier grades; that the bundled script carries the current renderer version and grades a case with no repository beside it; that the archive holds no excluded path; that a held-out conversion without its approval opens no held-out file; that every task passes the trial a limit 300 seconds below its agent limit through `VINAYA_TRIAL_TIMEOUT_SEC`, which the agent's run command names for the container's shell and its Python process never reads, and that a trial with no limit is refused; that the verifier keeps each hidden-test runner's output in its log directory and prints it; and that the agent file parses. `harness/processes/vinaya-strict/evals/suites/step-one.test.ts` proves that a container trial appends each stream line to its stream file as it arrives and sums its usage from each assistant message of a session cut off before its `result` event; that a Claude Code stream whose assistant events carry a few output tokens each and whose closing `result` event carries the session's total records the `result` event's usage; that the trial entry stops its role at its limit and reports the trial timed out with that stream and usage; that a run that throws still writes its usage; and that an Engine role step its launcher's limit stopped is reported as timed out. It proves that a developer `change` trial, a code-reviewer and a security-reviewer `review` trial and an `answer` trial, on both adapters, on the host and in a container, each send a prompt starting with its role's doctrine block byte for byte as the loop's own renderer makes it, then the brief, and record that block's SHA-256; that the production step reads the doctrine from the Vinaya under test even when the working tree is a git repository carrying its own doctrine tree; and that a trial whose doctrine resolves to nothing or blank is unavailable, naming the role, with no step run. It also proves, on both adapters, that an answer case granting only `read_file` generates a configuration whose effective capabilities read files and run no command beyond reading, write nothing and reach no web tool or subagent; that the answer turn launches the generated launch with its prompt on stdin, resumes through the generated resume launch, copies the staged Codex login into the generated Codex home, and traces its `fetch_documentation` call as `read_document`; and that an Engine role step's generated settings deny a capability its case does not grant and drop every driver-run tool it does not grant. `harness/processes/vinaya-strict/evals/suites/vinaya-renderer.test.ts` proves that a `Bash` call and a Codex `command_execution` running a single reading command both score `read_file`, that a redirect, a separator, a pipe, a substitution, a second line, `git diff --output` and `find -exec` score `run_commands`, and that `capabilitiesForCase` denies what a case does not grant and never widens a role. The per-role grant parity proof lives with the process: `harness/processes/vinaya-strict/integration/adapters/agents/vinaya-grants.test.ts` proves that for every role grants file Vinaya declares, Claude Code's launch names exactly its allowed built-ins with `--tools`, and that both vendors' generated configurations give each role the same effective capabilities. `harness/kernel/adapters/agents/parity.test.ts` proves, on grants it defines inline, that an empty set is `--tools ""` and that a launch offering a built-in its capabilities do not allow fails the check.

`harness/processes/vinaya-strict/evals/suites/harbor-practice-fixes.test.ts`, also with no Docker and no model, proves what the first practice trials of the `vinaya` agent needed: the committed traces of three real trials, one per case kind (`fixtures/harbor-jobs/vinaya-trial-traces.json`, tool names alone), read through step one's trace reader, grade on their neutral capabilities alone and reward `1` — the `review` trace's shell commands included, since a reviewer reads the change with shell commands and a layer-`G` review case grants `read_file` and `run_commands`; each with a `WebFetch` call added fails with `capability read_web was not granted`, the `review` trace with an `Edit` added fails with `capability write_file was not granted`, and each applicable known-bad variant fails. It also proves that the layer-`P` Claude reader still returns `StructuredOutput`; that every git-sourced reviewer patch rebuilt with `GIT_DIR` on a depth-1, blob-less clone of a local mirror matches its pinned digest; that a task converted with the archive installs `/opt/vinaya` dependencies at build while the agent's install command holds no `bun install` and refuses a missing or different archive digest; that the `change` trial prompt starts with the loop's developer doctrine block before the brief and ends with the loop's own publishing instruction, defined once in the loop; that a container `change` trial records a pull request only when its Developer opened one, bound to its commit; that a task converted with the archive gives `tester` `/opt/vinaya` after its install, and that the agent's run command, built by its own Python, names only paths `tester` owns with `HOME` at `/home/tester`; and, with real `bun`, that two test files and a `.txt` file in `testFiles` — the first file leaving a marker its own process would find in the second — run as two runners and both pass, where one runner fails the second.

`harness/processes/vinaya-strict/evals/suites/harbor-results.test.ts` proves that a copy of the `vinaya` job fixture whose `failure` task carries a quarantine reports it under `quarantined` with its tally, a mean over the other two tasks and the same usage, and that a stale or partial quarantine refuses the job; that one copy of that job with the freeze record's trials of each task, read four times as scored results of different splits, backends and adapters, prints each result with the values it was given; and that a practice read of that copy, a scored read of the one-trial job or of a job with fewer trials of one task, and a scored read whose trials per task differ from the freeze record's are each refused with the expected and actual counts; `generic-graders.test.ts` proves that a skipped pass-to-pass test passes the hidden-tests grader while a skipped fail-to-pass test, and a failing or unrun pass-to-pass test, fail it.

The whole-loop evals (`harness/processes/vinaya-strict/evals/whole-loop.ts` and its test) reach the Log SDK by its package name, from the writer entry (`@attalabs/vinaya-log-sdk/writer`) and the reader and catalogue entries (`@attalabs/vinaya-log-sdk/reader`, `@attalabs/vinaya-log-sdk/catalogue`), never its root entry, like every other harness source.

## The missed-bug review set

`harness/kernel/evals/suites/review/missed-bugs-cases.json` holds 27 code-review cases over real changes of this repository: 19 changes that each carried one proven defect, and 8 changes with no proven defect when the set was made. A defect has since been found in three of those 8, and their answers say so. The set measures whether a reviewer that reads one change finds its defect, and whether it blocks a change with none proven. Each case is a neutral `review` case, with the base, head, statement and patch digest it was first run with, and each has one answer. It is not a suite of its own: it has no row in the freeze record or the module registry, and no floor.

`harness/processes/vinaya-strict/evals/suites/missed-bugs.ts` reads the file only when its bytes have the pinned digest, and refuses a set in which a case has no answer or an answer has no case. The data file sits directly in the review case folder, so no task image and no Vinaya archive holds it, and no task folder holds any part of an answer's description, fix, notes or later defects. Other tracked files tell of the same cases, so the archive that `--missed-bugs --archive` writes also leaves out the published evaluation content (`apps/vinaya-portal/src/content/evals/`) and every file whose name or bytes hold a fixing commit's id or its seven-character short form (`missedBugWithheldPaths`). The archive written without `--missed-bugs` keeps them.

### Building and running it

```text
bun harness/processes/vinaya-strict/evals/harbor-tasks.ts --missed-bugs --out <out> --archive <file.tar> [--adapter claude-code|codex]
PYTHONPATH=harness/processes/vinaya-strict/evals harbor run --path <out>/missed-bugs --agent vinaya_harbor_agent:VinayaAgent --ak archive=<file.tar> --ak adapter=claude-code --model <exact model id>
```

The converter writes one task per case at `<out>/missed-bugs/<case id>/`, in the image shape of the other code-reviewer tasks and under that suite's name, and refuses `--missed-bugs` together with a held-out approval. The login and the Codex variant are those of [the `vinaya` agent](#the-vinaya-agent). One head is a commit of a pull request's branch and not of the default branch; GitHub serves it by its id, so its image can fetch it.

### Judging a run by hand

The reward does not say whether a finding names the known defect. A judge that does not know which model wrote a review decides that, in four steps. `harness/processes/vinaya-strict/evals/suites/missed-bugs-judging.ts` does the first and the third. No step of the program, and no test, calls a model.

1. **Make the packets** from finished Harbor jobs. Each `--job` names a job folder and, after `=`, the pass it belongs to. Give every job whose reviews are to be compared in one run, two passes or two models among them, so that one judge reads all reviews of a case. Write the packets and the map outside the repository, since the packets hold the answers, and keep the map out of the packets' folder and its parent.

   ```sh
   bun harness/processes/vinaya-strict/evals/suites/missed-bugs-judging.ts packets --job <job folder>=<pass> [--job <job folder>=<pass>]... --seed <n> --out <dir>/judge/packets --map <other dir>/map.json
   ```

2. **Start the judges.** A person starts one agent for each of the two instructions in `harness/processes/vinaya-strict/evals/suites/missed-bugs-judge.md`, after writing the paths and counts in place of its placeholders; the first step prints the counts. `<bugs file>` is `bugs.json` and `<clean file>` is `clean.json`, both in the packets' folder. Have each verdicts file written outside that folder.
3. **Check and count.** The program checks both verdicts files and prints the tally only when they have no fault. A verdicts file may be left out when its packets file holds no packet.

   ```sh
   bun harness/processes/vinaya-strict/evals/suites/missed-bugs-judging.ts tally --packets <dir>/judge/packets --map <other dir>/map.json --bug-verdicts <file> --clean-verdicts <file>
   ```

4. **Read what the judges were unsure of.** Each instruction asks the judge to report it.

Both modes exit `0` when done and `2` on a refusal or a wrong command.

**The packets.** The model is read from each trial's `config.json` (`agent.model_name`), the case from its `result.json` (`task_name`), and the review from the agent record in its `agent` folder. A trial with no record, or with no completed review in it, is unfinished. A finding of severity `BLOCKER` or `MAJOR` is blocking. `bugs.json` holds one packet for each finished review of a case with a defect: `packet`, `case`, `head`, `known_bug`, `known_file`, `known_line` and `findings`, each with `n`, `blocking`, `severity`, `file`, `line` and `description`. `clean.json` holds one packet for each review of a clean case with a blocking finding: `packet`, `case`, `head`, `promise` and the blocking findings alone. A packet is built from these fields only, so the program adds no model, account, token, job name or trial path to it; a finding's text and file are the reviewer's, copied as written. Packet ids follow a shuffle from the seed, and each file is ordered by case; the same jobs and seed give the same files. The map file records every review, with its case, pass, model, whether it finished and its packet. The program refuses a job with a trial that has no `result.json`, a case that is not of the set, two reviews of one case by one model in one pass, a packets folder that is not empty, a map file that is already there and a map file inside the packets' folder.

**The verdicts.** There is one bug verdict for each packet of `bugs.json`. It names its finding by `n`, or null for `partial` and `not_named`:

| Verdict | Meaning |
| -- | -- |
| `named_blocking` | A blocking finding describes the known defect |
| `named_minor` | Only a finding that does not block describes it |
| `partial` | A finding touches it, with a wrong or clearly incomplete cause |
| `not_named` | No finding describes it |

A clean verdict is one item for each finding of each packet of `clean.json`: `real_introduced`, `real_preexisting`, `real_but_minor`, `by_design`, `false` or `unproven`, each as the instructions define it. The check refuses, naming each fault: a packet or a finding with no verdict or with two; a verdict that is not listed; a packet that does not exist, or a verdict naming another case than its packet's; a finding the packet does not hold; `named_blocking` on a finding that does not block; `named_minor` on one that does; and a map file that does not belong to the packets.

**The tally** is one entry for each model and pass. `bug` counts `namedBlocking`, `namedMinor`, `partial`, `notNamed` and `unfinished`. `clean` counts `blockedWithRealDefect` (a review with any verdict `real_introduced` or `real_preexisting`), `blockedWithoutRealDefect` (any other review that blocked), `notBlocked` and `unfinished`. An unfinished review is never counted as a missed defect.

The judge is itself a model, of the same family as the models judged so far, so its verdicts are not an independent measure. The time and tokens judging takes were not measured.

`harness/processes/vinaya-strict/evals/suites/missed-bugs-judging.test.ts` proves the packets and what they leave out, the same files from the same seed, each refusal of a verdicts file and the counts, over invented trial folders and an invented defect.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/evals/suites/missed-bugs-judging.ts contains:export function verdictFaults( -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/evals/suites/missed-bugs-judging.ts contains:export function writePackets(options: PacketsOptions): PacketsWritten { -->

### Reading a later model's score

The set, answers included, became public on 27 December 2026. A model trained after that date may have seen the cases and answers, so its score can no longer show that it finds bugs of this kind. Report it with that date, beside the model's score on changes newer than its training, and do not rank it against a model trained before the date.

### Measured cost

In the first three passes, 162 reviews, the averages per review were:

| Model | Seconds | Output tokens (about) |
| -- | -- | -- |
| Claude Sonnet 5.6 | 110 | 14,300 |
| Claude Opus 5.6 | 105 | 10,800 |
| Claude Sonnet 5.5 | 26 | 2,800 |
| Claude Opus 5.5 | 66 | 6,000 |

The three passes together moved a weekly subscription plan from 73 to 79 percent used, with everything else on that account included.

### Limits

- **How the cases were chosen.** 18 of the 19 bugs were chosen because this repository's own reviewers had approved the change. The set says how a model does on bugs that slipped past review, not on ordinary changes.
- **One reviewer.** One reviewer reads alone, not the whole loop.
- **Effort.** No effort level was recorded.
- **The reward is too kind.** The reward Harbor prints counts a blocking finding on the right file, and the finding may describe something else. Compare each finding with the case's answer, by [judging the run](#judging-a-run-by-hand).
- **The suite name.** A job of this set carries the code-reviewer suite's name, so the results reader's figures on it are not a result of that suite.
- **What a reviewer could know.** An image holds the repository's history only up to the change under review, but the fixes were already public in the repository before the set was. The copy of Vinaya in an image is newer than the cases and holds the fixed code; no trial of the measured runs read it, so check a new run for that.
- **When the bugs were written.** Seven of the 19 bugs were written after 1 November 2026.
- **Public date.** The set, answers included, is public from the date of the commit that added the data file, which this prints:

  ```sh
  git log --diff-filter=A --format=%cs -- harness/kernel/evals/suites/review/missed-bugs-cases.json
  ```

`harness/processes/vinaya-strict/evals/suites/missed-bugs.test.ts`, with no Docker and no model, proves the case counts and the three later defects; that a changed byte, a case with no answer and an answer with no case are each refused; that every case whose head git holds has the recorded digest and changed files, at most one head being absent; and that the converter writes the 27 tasks and only them, with the recorded base, head and digest and nothing of their answers, in the folders or in the archive, and refuses a held-out approval.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/evals/suites/missed-bugs.ts contains:export const MISSED_BUGS_DATASET = 'missed-bugs' -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/evals/suites/missed-bugs.ts contains:export function parseMissedBugs(input: unknown): MissedBugs { -->
