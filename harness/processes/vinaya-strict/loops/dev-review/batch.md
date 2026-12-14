# Batch controller

Status: draft

<!-- VINAYA:CLAIM: apps/cli/src/commands/batch.ts contains:const record = await runBatch(input) -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-start.ts contains:return recordBatch(deps.runtimeDir, identity, planned) -->
Run `vinaya batch run <tranche> --agent <claude|codex>` to validate a published
tranche and record a batch on this host. The command returns the record as JSON
and starts no task. Pass `--model` and `--effort` to record those choices.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-start.ts contains:export const DEFAULT_BATCH_CAPACITY = 1 -->
<!-- VINAYA:CLAIM: apps/cli/src/lib/batch.ts contains:maxCapacity: loaded.config?.batch?.maxCapacity -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-start.ts contains:if (capacity > maxCapacity) -->
`--capacity` defaults to one. `batch.maxCapacity` in `vinaya.config.json` also
defaults to one. A new batch request above that maximum is refused with the
configured value.

## Plan validation

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/tools/sources/forge-adapter.ts contains:return readTrancheSnapshot(config.owner, config.repo, slug) -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-start.ts contains:for (const { from, to, kind } of graph.unknownEdges) -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-start.ts contains:...cycleFindings( -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-start.ts contains:for (const check of [checkIssueRationale, checkEdgeIdsWholeNumbers, checkEdgesInBackticks]) -->
The forge source supplies the tranche's task Issues and their edges. The batch
holds the open tasks. Closed siblings still count as tranche members when an
open task refers to them. The command refuses an empty batch and reports all
dependency cycles, unknown edge targets, and Issue rationale findings before
writing a record.

## Record and identity

<!-- VINAYA:CLAIM: harness/kernel/run-paths.ts contains:return join(runtimeDir, 'batches', scope.batch) -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-record.ts contains:return runPath(runtimeDir, { batch: tranche }, { area: 'task', file: 'batch.json' }) -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-record.ts contains:const claim = exclusiveCreateFile(path, -->
The record lives at `<runtimeDir>/batches/<tranche>/batch.json`. It holds a
schema version, batch ID, creation time, the start options, and each open task's
tranche ID, Issue number and edges. The record is published atomically so
concurrent starts agree on which batch owns the tranche.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-start.ts contains:if (existing) return existing -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/batch-record.ts contains:already has live batch -->
A recorded batch holds the tranche's live slot. A repeat with the same tranche,
agent, model, effort and effective capacity returns that record unchanged.
Different options are refused with the live batch ID.
