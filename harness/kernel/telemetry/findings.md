# Findings — what the run summaries show repeating

`computeFindings(summaries, filter, thresholds)` in `harness/kernel/telemetry/findings/findings.ts` reads `RunSummary` values (`harness/kernel/telemetry/statistics/summary.ts`, described in `harness/kernel/telemetry/statistics.md`) and returns findings. It is a pure function: no I/O, no clock. It reads no folder and no server, so it does not depend on where the records were read; a run reaches it once, by its trace id, as the statistics layer stores it. Collecting the summaries is the work of `readFindings` in `harness/kernel/telemetry/findings-live.ts`, which returns the result, the thresholds, the coverage, the summaries it judged and, when one could be read, the Log server access; printing the findings is `vinaya findings`' work. The module names a read credential's variables and never its value.

<!-- VINAYA:CLAIM: harness/kernel/telemetry/findings-live.ts contains:clean = clean.split(value).join(`$${name}`) -->

<!-- VINAYA:CLAIM: harness/kernel/telemetry/findings-live.ts contains:export async function readFindings(options: FindingsLiveOptions): Promise<FindingsLive> { -->
<!-- VINAYA:CLAIM: harness/kernel/telemetry/findings-live.ts contains:readonly server?: CollectServer -->

Three reasons keep a Log server from being read, each named in the coverage: `logs.readHeaders` is not set, a variable it references is not set, or the read failed.

A finding is observed, never a cause or a fix. It states what the summaries hold: a count, the population the count is judged against when that population is known, and the runs behind it. It never says that anything improved or got worse; a count that falls while its rate rises states both numbers and no verdict.

## The input

The filter keeps a run when each field it sets matches: `project`, `processVersion`, `model` (any seat of the run names it), `host`, `tranche` (the run's work group) and a time window (`from`, `to`, inclusive, against the run's start). A run whose figure is unknown does not match a filter that sets it. Two process versions are never merged: the version filter keeps one.

<!-- VINAYA:CLAIM: harness/kernel/telemetry/findings/findings.ts contains:readonly processVersion?: string -->

The thresholds are `minRuns` and one count threshold per kind (`refusals`, `pauses`, `rulings` with `rulingTasks`, `notPassed` for gate runs only, `writeRefusals` for the write path, `categoryFindings`, `taskRounds` and `taskMinutes`). `DEFAULT_THRESHOLDS` holds the defaults.

<!-- VINAYA:CLAIM: harness/kernel/telemetry/findings/findings.ts contains:export const DEFAULT_THRESHOLDS: FindingsThresholds = { -->

## The kinds

| Kind | Key | Count | Denominator, when known |
| --- | --- | --- | --- |
| `check-refusal` | check and refusal reason | tool calls the check refused for that reason | tool calls the check judged |
| `pause` | pause why and reported cause | pauses with that why and cause, a pause and the times it was raised again counted once | rounds |
| `ruling` | ruling kind and pause cause | rulings of that kind on pauses of that cause, over at least `rulingTasks` tasks | pauses of that cause with a recorded end |
| `check-not-passing` | check name | gate runs where it did not pass; check runs of the pull request write path are not counted | gate runs of the check |
| `write-refusal` | check name | times the pull request write path refused a body because the check did not pass | write-path runs of the check |
| `finding-category` | review finding category | rounds listing the category, in runs where two or more rounds list it (open across rounds) | rounds that recorded finding categories |
| `task-over-threshold` | work reference | rounds of the task's runs | the task itself (rounds per task) |
| `severe-run` | run id | reverts, incidents and, per round, blocking findings of the security reviewer | none |

A task is over its threshold when one of its runs reached more rounds than `taskRounds`, or its runs together ran longer than `taskMinutes`; tasks are counted by work reference, so two runs of one task are one task. A run with no work reference is left out of this kind and counted in coverage.

A pause raised again (`raisedAgain` on its entry) is part of the chain its first pause began. A `pause` finding counts each chain once, states the times its pauses were raised again (`raisedAgain`, and in its detail), and takes each chain's verified cause from the latest of its pauses that has one.

A `ruling` is read from the ruling each pause entry carries, so a pause whose ruling is not recorded hides no other pause's. A pause whose end was not recorded is in neither the count nor the denominator. A summary stored before pause entries carried their ruling gives no ruling count.

<!-- VINAYA:CLAIM: harness/kernel/telemetry/findings/findings.ts contains:function chainsOf( -->
<!-- VINAYA:CLAIM: harness/kernel/telemetry/findings/findings.ts contains:const ruling = figureValue(e.ruling) -->

A finding of a pause or a ruling also carries the reported cause and the verified causes, with how many pauses had none: the verified cause sits beside the reported one and never replaces it.

<!-- VINAYA:CLAIM: harness/kernel/telemetry/findings/findings.ts contains:readonly unverified: number -->

## What each finding carries

Its kind, key, count, denominator and `per`, rate, the runs and tasks it affects, its cost, the first and last time seen (the earliest and latest run start behind it), the reported and verified causes where relevant, the threshold it was judged against, a one-line detail and the run ids behind it. The cost states rounds, stops (runs behind the finding that ended on a stop rule other than `approved`) and minutes, each known only when every run behind the finding recorded it, else unknown with a reason.

<!-- VINAYA:CLAIM: harness/kernel/telemetry/findings/findings.ts contains:export type FindingCost = { -->

## The honesty rules

- **A rate needs the exposed population.** The rate is the count inside the runs that also hold the denominator, over that denominator; runs behind the count that lack the denominator are counted in `runsOutsideRate`. Where no run holds the denominator, the finding carries its count alone: the denominator reads unknown with a reason and the rate is `null`. Nothing divides by all tool calls or all runs.
- **Unknown is never inferred.** A figure the summaries do not hold is unknown, never zero.
- **A pause with no recorded cause is listed, not dropped.** A pause whose record names no cause is listed as `unrecorded` under its why, and counted toward the `pauses` threshold like any other cause; a cause recorded as `unknown` is listed as `unknown`, a finding of its own. The cause is never filled in from the verified one. A pause whose why is unknown gives no pause finding, and neither cause gives a ruling finding.

<!-- VINAYA:CLAIM: harness/kernel/telemetry/findings/findings.ts contains:.filter((e) => e.why !== UNKNOWN) -->

- **Not enough data.** A filter that keeps fewer runs than `minRuns` returns `not-enough-data`, with the kept count and the coverage, instead of findings.

<!-- VINAYA:CLAIM: harness/kernel/telemetry/findings/findings.ts contains:status: 'not-enough-data' -->

- **One severe event is enough.** A run with a revert, an incident or a blocking finding from the security reviewer is a `severe-run` finding, whatever the count thresholds say. The `minRuns` limit still applies: a filter that keeps fewer runs lists no severe run. The security figure is the sum, over the run's rounds, of the blocking findings the `security` seat raised. A finding that stays open is counted once in each round, so the figure is not a number of different findings. The category of a finding plays no part. A round whose findings are unknown, or that has no finding from that seat, adds nothing to the sum.

<!-- VINAYA:CLAIM: harness/kernel/telemetry/findings/findings.ts contains:kind: 'severe-run', -->
<!-- VINAYA:CLAIM: harness/kernel/telemetry/findings/findings.ts contains:bySeat.security?.blocking -->

- **Deterministic.** The same summaries, filter and thresholds return the same findings in the same order: kind, then count descending, then key; severe runs, whose count mixes reverts, incidents and blocking security findings, order by key alone, and the verified causes of a finding are listed by name.

## Coverage

The result states `runsRead`, `runsKept`, the earliest and latest start of the kept runs and, per evidence field, how many kept runs lack it (`unknown`). A field counts as lacking when the summary's figure is unknown or the optional field is absent; it is never filled in from another field.

<!-- VINAYA:CLAIM: harness/kernel/telemetry/findings/findings.ts contains:export type FindingsCoverage = { -->

## The newest decision

`vinaya findings` also shows, beside a finding that has stored council proposals (`harness/processes/vinaya-strict/tools/council/council.md`), the id and the decision of the newest of them, in its text and in the `newestProposal` field of its `--json` document. A decision never changes a finding and never hides one: a finding whose proposal was dismissed is listed like any other, and `computeFindings` never reads a proposal.

<!-- VINAYA:CLAIM: apps/cli/src/commands/findings.ts contains:newestProposal -->
<!-- VINAYA:CLAIM: harness/kernel/telemetry/findings/findings.ts contains:export function computeFindings( -->
