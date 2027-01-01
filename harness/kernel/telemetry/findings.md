# Findings — what the run summaries show repeating

`computeFindings(summaries, filter, thresholds)` in `harness/kernel/telemetry/findings/findings.ts` reads `RunSummary` values (`harness/kernel/telemetry/statistics/summary.ts`, described in `harness/kernel/telemetry/statistics.md`) and returns findings. It is a pure function: no I/O, no clock. It reads no folder and no server, so it does not depend on where the records were read; a run reaches it once, by its trace id, as the statistics layer stores it. Collecting the summaries is the work of `readFindings` in `harness/kernel/telemetry/findings-live.ts`, which returns the result, the thresholds, the coverage, the summaries it judged and, when one could be read, the Log server access; printing the findings is `vinaya findings`' work. The module names a read credential's variables and never its value.

<!-- VINAYA:CLAIM: harness/kernel/telemetry/findings-live.ts contains:clean = clean.split(value).join(`$${name}`) -->

<!-- VINAYA:CLAIM: harness/kernel/telemetry/findings-live.ts contains:export async function readFindings(options: FindingsLiveOptions): Promise<FindingsLive> { -->
<!-- VINAYA:CLAIM: harness/kernel/telemetry/findings-live.ts contains:readonly server?: CollectServer -->

Three reasons keep a Log server from being read, each named in the coverage: `logs.readHeaders` is not set, a variable it references is not set, or the read failed.

A finding is observed, never a cause or a fix. It states what the summaries hold: a count, the population the count is judged against when that population is known, and the runs behind it. It never says that anything improved or got worse; a count that falls while its rate rises states both numbers and no verdict.

## The input

The filter keeps a run when each field it sets matches: `project`, `processVersion`, `model` (any seat of the run names it), `host`, `tranche` (the run's work group) and a time window (`from`, `to`, inclusive, against the run's start). A run whose figure is unknown does not match a filter that sets it. Two process versions are never merged: the version filter keeps one.

Without dates, the command takes the seven days ending at the newest recorded run start among the runs that match the other filters. `--since` and `--until` set inclusive bounds, with either end left open when omitted. `--all` disables the default window and keeps explicit date filters. A date window excludes and counts runs with no recorded start. Council and development-set scoring use the filters they supply and have no default window.

<!-- VINAYA:CLAIM: harness/kernel/telemetry/findings/findings.ts contains:readonly processVersion?: string -->

The thresholds are `minRuns`, one count threshold per kind (`refusals`, `pauses`, `rulings` with `rulingTasks`, `notPassed` for gate runs only, `writeRefusals` for the write path, `categoryFindings`, `advice` with `adviceTasks` for the four [kinds about the Advisor](#when-the-advisor-does-not-help), `taskRounds` and `taskMinutes`) and `expectedRuns`, the affected runs a silence must have been long enough to expect before it says anything ([the state](#the-state)); no configuration key changes it. `DEFAULT_THRESHOLDS` holds the defaults.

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
| `severe-run` | run id | reverts, incidents and blocking security remarks outstanding at merge | none |
| `review-send-back` | `review-send-back:blocking-remarks` | reviews with blocking remarks followed by another review of the task | none |
| `approved-send-back` | `approved-send-back:<cause>`, `approved-send-back:false-alarm`, or `approved-send-back:cause-unrecorded` | reviews followed by another review of the task, where both seats approved and nothing blocked, or where the round was sent back for a red test of its own | none |
| `stop-time` | `stop-time:<cause>` | stops with this cause, counting each chain once | none |
| `merge-wait` | `merge-wait:after-publication` | approved changes that merged more than five minutes after publication ended, plus eligible merges missing a time | none |
| `stood-still` | `stood-still:together`, `stood-still:alone` | moments in which runs of different tasks on one host stood still at once; stretches of a run that stood still alone | none |
| `stops-at-once` | `stops-at-once:infrastructure` | moments in which infrastructure stops began in different tasks on one host | none |
| `slow-publication` | `slow-publication:approval-to-publication` | approved changes whose publication took more than thirty minutes | none |
| `refused-start` | `refused-start:<kind>` | starts refused with that kind before a run existed | none |
| `stopped-build` | `stopped-build:<kind>` | builds stopped with that kind before their batch started | none |
| `advice-held-back` | check outcome: `wrong`, `not_proven` or `unchecked` | checked answers with that outcome, over at least `adviceTasks` tasks | answers that were checked |
| `advice-not-followed` | decision: `posted_changed`, `other_ruling` or `dismissed` | ready answers with that newest decision, over at least `adviceTasks` tasks | ready answers with a recorded decision |
| `advice-not-asked` | reason the Advisor was not asked | questions not asked for that reason, over at least `adviceTasks` tasks | questions |
| `advice-no-answer` | the session that gave none: `advisor` or `checker` | sessions of that kind that gave no answer, over at least `adviceTasks` tasks | sessions of that kind that were started |

## When the Advisor does not help

Four kinds are read from each summary's `advice`, one entry for each question of a pause ([statistics.md](statistics.md#records-of-the-advisor)). Each needs `advice` cases (3) in at least `adviceTasks` tasks (2); the configured `count` sets `advice`. Their minutes read unknown, since no time is measured: a pause is never charged to the Advisor. None of them names a cause.

- **Held back.** A question with a check record is a checked answer, and every outcome but `holds` held it back. This is the check doing its work: the finding says what repeated and never calls it a fault.
- **Not followed.** A ready answer is a ruling whose check says it holds. Its newest decision counts: `posted_changed`, `other_ruling` and `dismissed` did not follow it, `posted` and `accepted` did. A ready answer without a recorded decision is in neither the count nor the denominator.
- **Not asked.** A reason that is the project's own choice (`switched_off`, `daily_limit`), the Advisor not being set (`not_set`) and a question only a person may decide (`person_only`) give no finding. A record with no reason is in no count, since the reason is never inferred. All these questions stay in the denominator.
- **No answer.** `advisor` counts the questions asked whose answer reads `no_answer`, over every question asked. `checker` counts the checks that read `unchecked`, over every check recorded, so one such check is also an answer held back. An answer or a check with no record is counted as neither.

A summary with no `advice`, such as one of an older version, is left out of the count and the denominator and is never read as no questions.

<!-- VINAYA:CLAIM: harness/kernel/telemetry/findings/findings.ts contains:const ADVICE_KINDS: readonly AdviceKind[] = [ -->
<!-- VINAYA:CLAIM: harness/kernel/telemetry/findings/findings.ts contains:const CHOSEN_NOT_TO_ASK: ReadonlySet<string> = new Set(['switched_off', 'not_set', 'daily_limit', 'person_only']) -->
<!-- VINAYA:CLAIM: harness/kernel/telemetry/findings-live.ts contains:advice: count -->

## How time is measured

- **Sent back for review.** Time runs from the verdicts of one review to the verdicts of the next review of the task. Both seats' verdicts make up one review, even when they are written separately or the same round number is reviewed again. Runs of the same task contribute to one timeline. Each run without a work reference is treated as its own task. Stop intervals are clipped to the review gap and their overlap is subtracted once. The reviewer send-back also counts the blocking remarks by their recorded kinds.
- **Sent back after both approvals.** The same gap is measured when both seats approved and nothing blocked, and split by the cause the Log recorded. A record of a round sent back belongs to the newest review of the task before it, and the first one before the next review is the cause; later ones belong to the repair. A round number sent back twice has a review and a cause each time, so each is its own loss. A record whose cause is a red test of the round places the gap here even when the recorded verdicts carry a blocking finding, since the test's failure is folded into them. Such a red test is named a false alarm (`approved-send-back:false-alarm`) only when the record names every file that blocked, and each was not changed by the task, ran alone at least once and passed every time. A recorded cause outside the Log's closed list reads `unknown`. A gap with no record keeps `approved-send-back:cause-unrecorded`. Repairs that keep their approvals and have no new review leave no such gap.

<!-- VINAYA:CLAIM: harness/kernel/telemetry/findings/findings.ts contains:function sendBackBetween( -->
<!-- VINAYA:CLAIM: harness/kernel/telemetry/findings/findings.ts contains:function isFalseAlarm(record: SendBackSummary): boolean { -->
- **Stopped.** Time runs from the first pause's start to the end of its last repeat. The key uses the latest verified cause in the chain, or the reported cause when none was verified. Overlapping chains of the same cause within a task share the overlapping minutes. A chain with no recorded start or final end counts with unknown time.
- **Waiting for a merge.** Time runs from the end of `publish-ready-for-merge` to the merge. A change still waiting has no occurrence. A change counts as approved when its publication ended, its last review before the merge approved with nothing blocking, or an approval was recorded by then. The same merge observed across a task's runs counts once.

- **Stood still.** Read from each run's stretches without a record ([statistics.md](statistics.md#stretches-without-a-record)); a run whose stretches are unknown gives nothing. The part of a stretch inside a stop of the same task is taken away, and a stretch with less than ten minutes left is nothing. A stretch that may lie in a stop with a missing start or end is a missing time under `stood-still:alone`. Stretches belong to one moment when their runs are on one recorded host, are of different tasks and overlap by five minutes or more; a chain of such overlaps is one moment. The minutes of a moment are its clock time, once, not the sum over its runs. The minutes of one task's runs alone that overlap are counted once too.
- **Stops at once.** A stop for infrastructure is one whose recorded `why` is `infrastructure`, whatever its cause. Such stops of different tasks on one recorded host that began within five minutes of the first make one moment. Its minutes are the clock time from its first stop to its last end, shared minutes of two moments on a host counted once; a stop with no end makes the moment a missing time. The finding names the tasks and the causes. The `stop-time` findings on each cause are unchanged.
- **Slow publication.** Time runs from the last approval the run's own process recorded to the end of `publish-ready-for-merge`, over the runs of one change. The task's stops and the stretches without a record are taken away, and the finding begins above thirty minutes of what is left (the usual publication takes about eleven, because the tests run in it). Where stretches are unknown none is taken away. The finding's minutes are all of what is left.

A stood-still finding says that runs stood still, a stops-at-once finding that stops began together, and a slow publication that it was slow. None of the three names a cause.

<!-- VINAYA:CLAIM: harness/kernel/telemetry/findings/findings.ts contains:function stillLosses( -->
<!-- VINAYA:CLAIM: harness/kernel/telemetry/findings/findings.ts contains:function outageLosses( -->
<!-- VINAYA:CLAIM: harness/kernel/telemetry/findings/findings.ts contains:function publicationLosses( -->

- **Refused start.** Read from the kept records of a start ([statistics.md](statistics.md)), not from run summaries. One finding covers one kind of refusal. Time runs from a task's first refusal of that kind to the next record that its start went on; more refusals in between add nothing to the time, though each is counted. Records are one task when they share the Issue, or the tranche and number. A task that has not started yet is a missing time, never zero, and so is a refused batch, which names no task and is named in the detail. `loss.missingTimes` counts each refusal still waiting for its start, so it is never more than the finding's count.

<!-- VINAYA:CLAIM: harness/kernel/telemetry/findings/findings.ts contains:function startAndBuildFindings( -->

One refusal is enough to list a refused start, and it always carries `loss`, so it is on the short list. A record of a start names no project, process version, model, host or tranche of a run, so a filter that sets one of those leaves these findings out. In the default window only the window's start applies to a refusal, so one newer than the last run still shows; `--since` and `--until` bound refusals on both sides. The start that ends a wait is read whatever the window. Its runs are zero and it has no run ids.

- **Stopped build.** One finding per stop kind lists the affected plan names and counts their stop records. For each plan and kind, the wait runs from the first stop in the window to the next record that its build started the batch, even when that success is outside the window. Repeated stops during that wait count toward the finding and share the measured time. Each stop still waiting adds one missing time. A batch start or refusal with the same name has its own records and cannot close a build's wait. The window, run filters and short-list eligibility follow the refused-start rules above. The JSON finding carries plan names in `tasks` and has no run ids.

A loss with ten or more measured minutes is listed. A group with missing times is also listed since its total is unknown. The JSON document keeps the exact measured subtotal and the number of missing occurrences in `loss`, and `cost.minutes` is unknown when that count is positive. A gap that might overlap a pause with incomplete endpoints is unknown. A pause the summary counts but holds no entry for is a stop with cause `unrecorded` and unknown time. A summary stored before reviews were listed gives one review for each round with two verdicts, with its time unknown, and one stored before the approval time was kept counts as approved when its run ended on the `approved` stop rule. The other findings have no measured loss. Minutes from different findings are never added together, since, for example, the same stop can lie within a merge wait.

A task is over its threshold when one of its runs reached more rounds than `taskRounds`, or its runs together ran longer than `taskMinutes`; tasks are counted by work reference, so two runs of one task are one task. A run with no work reference is left out of this kind and counted in coverage.

A pause raised again (`raisedAgain` on its entry) is part of the chain its first pause began. A `pause` finding counts each chain once, states the times its pauses were raised again (`raisedAgain`, and in its detail), and takes each chain's verified cause from the latest of its pauses that has one.

A `ruling` is read from the ruling each pause entry carries, so a pause whose ruling is not recorded hides no other pause's. A pause whose end was not recorded is in neither the count nor the denominator. A summary stored before pause entries carried their ruling gives no ruling count.

<!-- VINAYA:CLAIM: harness/kernel/telemetry/findings/findings.ts contains:function chainsOf( -->
<!-- VINAYA:CLAIM: harness/kernel/telemetry/findings/findings.ts contains:const ruling = figureValue(e.ruling) -->

A finding of a pause or a ruling also carries the reported cause and the verified causes, with how many pauses had none: the verified cause sits beside the reported one and never replaces it.

<!-- VINAYA:CLAIM: harness/kernel/telemetry/findings/findings.ts contains:readonly unverified: number -->

## One trouble, one name

Before anything is counted, two forms of a recorded check name are joined, and only these two:

- `vinaya check <name>` is the check `<name>`. When one run records both, that is one result: the larger of the run's two numbers counts, not their sum, for the failures and for the runs of the check alike.
- The shards of one test job are that job: `Test (suite, shard 3)` is `Test (suite)`. Each shard is a result of its own, so a run's numbers for its shards add.

A job that runs other checks, such as `vinaya check --all`, keeps its own name. A finding whose check was recorded under another name, or under several, lists every recorded name in `names`. A name recorded only when it fails can outnumber the runs of its check in a run: that run stands outside the rate of a joined finding, so a rate never passes one.

<!-- VINAYA:CLAIM: harness/kernel/telemetry/findings/findings.ts contains:const byCheck = merged(entries, checkOf, larger) -->

## What each finding carries

Each finding carries its kind, key, count, denominator and `per`, rate, the runs and tasks it affects, the number of tasks kept (`keptTasks`), since when it is quiet (`quiet`), its cost, the first and last time seen, the threshold it was judged against, a one-line detail and the run ids behind it. Reported and verified causes are included where relevant. Times seen come from the originating verdicts, initial pause starts or merges for lost-time findings, and from run starts for other findings. The cost states rounds and stops from the runs behind a finding, each unknown when a run lacks the figure. Minutes state measured lost time.

<!-- VINAYA:CLAIM: harness/kernel/telemetry/findings/findings.ts contains:export type FindingCost = { -->

## Quiet

`quiet` states the start of the finding's newest run (`since`) and how many kept runs that could have shown it started after that (`laterRuns`). A run could have shown a finding when it holds the figure the finding is counted from and its denominator is not zero; every run could have shown a severe run. For a lost-time finding `since` is the last time it was seen, and a run could have shown it when it holds a review (for a send-back), has its pauses listed or had none (for a stop), merged (for a merge wait), has known stretches (for standing still), records its host and has its pauses listed or had none (for stops at once), or holds its approval and publication times (for a slow publication). Quiet is a date and a number, not a verdict: a finding can be quiet and not fixed, and the text says so.

<!-- VINAYA:CLAIM: harness/kernel/telemetry/findings/findings.ts contains:return c.count !== null && c.denominator !== 0 -->

## The honesty rules

- **A rate needs the exposed population.** The rate is the count inside the runs that also hold the denominator, over that denominator; runs behind the count that lack the denominator are counted in `runsOutsideRate`. Where no run holds the denominator, the finding carries its count alone: the denominator reads unknown with a reason and the rate is `null`. Nothing divides by all tool calls or all runs.
- **Unknown is never inferred.** A figure the summaries do not hold is unknown, never zero.
- **A pause with no recorded cause is listed, not dropped.** A pause whose record names no cause is listed as `unrecorded` under its why, and counted toward the `pauses` threshold like any other cause; a cause recorded as `unknown` is listed as `unknown`, a finding of its own. The cause is never filled in from the verified one. A pause whose why is unknown gives no pause finding, and neither cause gives a ruling finding.

<!-- VINAYA:CLAIM: harness/kernel/telemetry/findings/findings.ts contains:.filter((e) => e.why !== UNKNOWN) -->

- **Not enough data.** A filter that keeps fewer runs than `minRuns` suppresses findings based on the recurring-count thresholds. Damage and measured losses use their own thresholds. With no finding and too few kept runs, the result is `not-enough-data`.

<!-- VINAYA:CLAIM: harness/kernel/telemetry/findings/findings.ts contains:status: 'not-enough-data' -->

- **One severe event is enough.** A revert, an incident or a merge with blocking remarks in the last security verdict makes a `severe-run` finding. Only verdicts of runs on the same pull request count, or of the run itself when it names none. When the merge time is known, subsequent verdicts do not affect that finding. A verdict with no recorded time counts unless its run started after the merge. A seat that returned no verdict (`not_reviewed`) gives none. Security blockers that prevented a merge are work done by the security reviewer and appear in the security summary.

<!-- VINAYA:CLAIM: harness/kernel/telemetry/findings/findings.ts contains:kind: 'severe-run', -->
<!-- VINAYA:CLAIM: harness/kernel/telemetry/findings/findings.ts contains:bySeat.security?.blocking -->

- **Deterministic.** The same summaries, filter and thresholds return the same findings in the same order, and the verified causes of a finding are listed by name.

## The order

Severe runs come first, by key. Lost-time findings follow, ordered by measured minutes descending, then by kind and key. The other findings that hit a task follow in order of the share of kept tasks they hit, then by kind and key. Findings with no task share follow those, with single slow tasks last.

<!-- VINAYA:CLAIM: harness/kernel/telemetry/findings/findings.ts contains:if (tierOf(a) === WITH_TASKS && a.tasks.length !== b.tasks.length) return b.tasks.length - a.tasks.length -->

## The short list

`vinaya findings` starts with the damage after merge or says none was recorded. It states the period and prints up to five problem lines in order. A problem is a lost-time finding: a finding with no measured loss is never among them, however few losses there are, and is counted among the remaining ones. With no loss the text says so. Each line includes its stable key, whole minutes or how many times are missing, its count, affected tasks and the last day it was seen. The security line counts tasks that received blocking security remarks and how many of those tasks' latest security verdicts approved. The immediate-refusal line counts recorded tool refusals and affected tasks, including refusals below the individual finding threshold. The remaining count includes every finding left for the full list. The full list includes the individual refusal, pause frequency and slow-task findings. `--json` holds the period, both summary counts and every finding within the period. The text shows a control or formatting character of a recorded value as an escape and doubles a backslash, so a recorded value never starts a line of its own.

<!-- VINAYA:CLAIM: apps/cli/src/commands/findings.ts contains:const SHORT_LIST = 5 -->

## Coverage

The result states `runsRead`, `runsKept`, the earliest and latest start of the kept runs and, per evidence field, how many kept runs lack it (`unknown`). A field counts as lacking when the summary's figure is unknown or the optional field is absent; it is never filled in from another field.

<!-- VINAYA:CLAIM: harness/kernel/telemetry/findings/findings.ts contains:export type FindingsCoverage = { -->

## The status

Every finding has one status, from its newest proposal. Proposals and their ids come from the proposal files and the statistics store, joined by id (`harness/processes/vinaya-strict/tools/council/council.md`). `findingStatus` in `harness/kernel/telemetry/findings/status.ts` picks it:

| Status | Newest proposal |
| --- | --- |
| `new` | none |
| `cause not found` | established no cause, and nobody decided |
| `proposal waiting` | established a cause, and nobody decided |
| `accepted` or `dismissed` | what the last decision says |

`statusWords` gives the words shown: the status itself, so a finding with no proposal in either source reads `new`, whether or not a Log server was read. When the proposals could not be read, as when the proposals folder or the store's folder of records exists and cannot be listed, every finding reads `unknown`. `vinaya findings` prints the status of every finding, in the short list and with `--all`, and gives it as `status` on each finding of `--json`. The module reads no file and no clock and imports nothing from Node, so a browser page can use it.

<!-- VINAYA:CLAIM: harness/kernel/telemetry/findings/status.ts contains:export function findingStatus( -->
<!-- VINAYA:CLAIM: harness/kernel/telemetry/findings/status.ts contains:return status ?? 'unknown' -->
<!-- VINAYA:CLAIM: apps/cli/src/commands/findings.ts contains:statusWords(proposals === null ? null : findingStatus(proposalOf(finding))) -->

## The cause

Every finding also has one cause line, from its newest proposal. `findingCause` in `harness/kernel/telemetry/findings/status.ts` picks it:

| State | Newest proposal | Line |
| --- | --- | --- |
| `found` | established a cause | the cause's recorded text |
| `not found` | established no cause | `Cause not found`, with the missing evidence when the proposal names it |
| `never looked` | none, and every proposal was read | `Never looked` |
| `unknown` | none readable, and the proposals, or one of them, could not be read | `Cause not known: the stored proposals could not be read` |

A decision does not change the line. `vinaya findings` prints it under each finding's first line, in the short list and with `--all`, and gives `state` and `line` as `cause` on each finding of `--json`.

<!-- VINAYA:CLAIM: harness/kernel/telemetry/findings/status.ts contains:export function findingCause( -->
<!-- VINAYA:CLAIM: apps/cli/src/commands/findings.ts contains:findingCause(proposalOf(finding), proposals?.unreadable === 0) -->

## The newest decision

`vinaya findings` also shows, beside a finding that has council proposals (`harness/processes/vinaya-strict/tools/council/council.md`), the id and the decision of the newest of them, in its text and in the `newestProposal` field of its `--json` document. A decision never changes a finding and never hides one: a finding whose proposal was dismissed is listed like any other, and `computeFindings` never reads a proposal.

<!-- VINAYA:CLAIM: apps/cli/src/commands/findings.ts contains:newestProposal -->
<!-- VINAYA:CLAIM: harness/kernel/telemetry/findings/findings.ts contains:export function computeFindings( -->

## A person's judgements

Four subcommands record what a person says about one finding (`harness/processes/vinaya-strict/integration/findings-judge-command.ts`):

| Command | Judges | Value |
| --- | --- | --- |
| `vinaya findings judge <key> --real\|--noise --reason <text>` | `valid` | `real` or `noise` |
| `vinaya findings plan <key> --task <issue number> [--proposal <id>]` | `state` | `planned`, with the Issue number |
| `vinaya findings dismiss <key> --reason <text>` | `state` | `dismissed` |
| `vinaya findings reopen <key> --reason <text>` | `state` | `reopened` |

Each writes one `vinaya.finding.judged` record to the Log and keeps it in the statistics store at once, under the same event id, so it is read back with recording off or no Log server and collecting adds it once. When the Log takes no record the command makes the id itself, marks the kept record as not written to the Log and says that the judgement is on this machine only. When the store cannot be written it says so and exits 1. `plan` takes no reason, so its record's reason is `task #<n> linked`.

The key has to name a finding over all recorded runs, with no filter and no seven-day window; the configured thresholds apply. A proposal id has to name a stored proposal of that finding. The name stored is the Git user name, and without one the command is refused. The commands read and write no Issue, change no code and start no run.

`judgementsOf(records, finding)` in `harness/kernel/telemetry/findings/judgements.ts` reads the records of one finding. The newest record counts by time, then event id, separately for `valid` and for `state`, and the finding is dismissed when its newest `state` record is `dismissed`. Every task planned since the last reopen is linked, each pair of Issue number and proposal once; only the Issue number is stored, never a pull request. A reopen ends the links made before it and leaves the `valid` mark. These records never change which findings `vinaya findings` lists, their order, their figures or their status; they give each listed finding its valid mark, its linked tasks and part of [its state](#the-state).

<!-- VINAYA:CLAIM: harness/kernel/telemetry/findings/judgements.ts contains:export function judgementsOf( -->
<!-- VINAYA:CLAIM: harness/kernel/telemetry/findings/judgements.ts contains:if (record.value === 'reopened') links.clear() -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/integration/findings-judge-command.ts contains:export async function runFindingsJudge( -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/integration/findings-judge-command.ts contains:reason: `task #${issue} linked` -->

## The state

`findingStates` in `harness/kernel/telemetry/findings/state.ts` gives each finding its state. It is a pure function of the run summaries, the kept start records, the judgement records and the investigations. It computes the findings again over every recorded run, with no filter, period or `minRuns`, so the state is the same whatever period is shown. Nothing it computes is stored. The first state that applies, in this order:

| State | When |
| --- | --- |
| `dismissed` | the newest `state` judgement is a dismissal |
| `planned` | at least one task is linked, and not every linked task is merged |
| `came back` | every linked task is merged, and a run that started after the last of those merges shows the finding |
| `fixed` | every linked task is merged, the finding was not seen since, and enough work ran since |
| `merged, too early to tell` | every linked task is merged, the finding was not seen since, and too little work ran since |
| `quiet` | no task is linked, and the finding was not seen while enough work ran |
| `open` | none of these |

**Merged.** A linked task is merged when a run of it records a merge time (`mergedAt`, see [statistics.md](statistics.md)); a run is the task's when its work reference is the Issue number, alone or as `owner/repo#<number>`. A linked task with no recorded merge time counts as not merged, and the state reads `planned: the merge of task #<number> is not recorded`.

**Seen.** The runs that show a finding are the runs behind it, except for two lost-time findings: a send-back is shown by the run of the review that was sent back, not by the run of the next review, and a wait for a merge by the run that published, when one is recorded, not by the run that records the merge. A counted finding with no such run after the last merge, but last seen after it (a wait that ended later, say), reads `open`: it did not come back, and it cannot be said not to have been seen.

**Enough work.** Silence alone is never called fixed or quiet. The silence is counted from the last merge for a linked finding, and for one with no task from the last time it was seen (the later of its `lastSeen` and the newest start of a run that shows it). The runs that could have shown a finding are those [quiet](#quiet) counts. The old rate is the runs that show the finding among them, over all of them, before that moment. The work is enough when that rate times the later runs that could have shown it is at least `expectedRuns`, 5. A run that did not record what the finding is counted from, or records no start, is on neither side. For a merge, a run that started before it and is recorded as ending after it is on neither side too.

**Findings that are not counted.** A `task-over-threshold` or `severe-run` finding is about one task or run, and a `refused-start` or `stopped-build` finding has no run to count. None of them ever reads `quiet`, `fixed` or `came back`. With every linked task merged, such a finding reads `merged, too early to tell` while it was not seen since, and `open` once it was. They keep their valid mark, linked tasks and history.

A merged state's words say `not seen since the task was merged`, with the date and, for a counted finding, the number of later runs that could have shown it. They say what was seen and when, never that the task caused the change. The `quiet` state is not the [`quiet` figure](#quiet), which is a date and a number for every finding.

**History**, oldest first: when the finding was first seen, each stored investigation of it, each judgement with its name and reason, the recorded merge of each task ever linked to it and, when a later run showed it after the last merge of a counted finding, that return.

`vinaya findings` prints `valid` (`real`, `noise` or `not judged`) and the state of every finding it lists, in the short list and with `--all`. Each finding of `--json` carries `valid` (`null` when not judged), `state`, `linkedTasks`, `history` and `investigationsRead`, which is `false` when a stored proposal could not be read, so the history may lack an investigation. When the stored judgements cannot be read, `valid` and `state` read `unknown`.

<!-- VINAYA:CLAIM: harness/kernel/telemetry/findings/state.ts contains:export function findingStates( -->
<!-- VINAYA:CLAIM: harness/kernel/telemetry/findings/state.ts contains:affected * later >= expected * old -->
<!-- VINAYA:CLAIM: apps/cli/src/commands/findings.ts contains:judged = findingStates({ -->

## The development set

A development set says whether a change makes findings notice more. It is real run records and an answer key of known problems, frozen once, then scored again after each change. `harness/kernel/telemetry/findings/exam-run.ts` reads and writes the files, over the pure functions of `harness/kernel/telemetry/findings/exam.ts`. It calls no model, no server and no code host, and it is not a `vinaya` command.

### The input

- A folder with one `.json` file for each run: a list of records in the shape the Log SDK reader returns.
- A key file: `{ "problems": [ … ] }`. Each problem has an `id`, a start time `from` (a wall-clock time such as `2026-01-05 03:00`), the `timezone` it is read in (such as `Europe/Madrid`), the `tasks` it happened in (work references) and `candidateFindings`, the keys of the findings that would notice it. It may hold `causeFindings`, the keys of the findings that name its cause. A person writes that list; the code only compares keys and never judges a cause. Every other field is ignored and is not copied into the set.

### Freeze and score

```
bun harness/kernel/telemetry/findings/exam-run.ts freeze --records <folder> --key <file> --out <set folder>
bun harness/kernel/telemetry/findings/exam-run.ts score --set <set folder> --out <score file>
```

`freeze` writes the records, the key and `manifest.json`: each file with its SHA-256 digest, and one fingerprint over that list. The same input gives the same fingerprint on any machine.

`score` replays the findings over the set as they would have been at each past moment, one every six hours (00:00, 06:00, 12:00 and 18:00 UTC): only records whose `time` is at or before the moment count, summarized by `summarizeRun` and judged by `computeFindings` with `DEFAULT_THRESHOLDS`, whatever the machine's configuration says. Records of single tool calls and of step starts feed no finding by themselves and are left out of the replay, not out of the set, and out of the choice of its moments. They do show a run at work, so the stretches without a record are read from all records written by the moment. It prints the score and saves it to a new file. The score names the set's fingerprint, the commit of the code that ran and whether that code had uncommitted changes.

<!-- VINAYA:CLAIM: harness/kernel/telemetry/findings/exam.ts contains:export const MOMENT_HOURS = 6 -->

A file that does not match its digest, a records file the list does not name, and a problem that names no task or no start time are each refused by name, and nothing is scored.

<!-- VINAYA:CLAIM: harness/kernel/telemetry/findings/exam-run.ts contains:does not match its digest -->

### The three results

A finding notices a problem at a moment when the problem's `candidateFindings` holds its key, it lists one of the problem's tasks, and the moment is not before the problem's start. A `task-over-threshold` finding never notices a problem.

- **`caught`** — a finding that names the exact check or refusal noticed it: `check-refusal`, `check-not-passing` or `write-refusal`.
- **`vague`** — only a wider finding noticed it: a pause, a ruling, a category, a severe run or a finding about the Advisor.
- **`missed`** — no finding noticed it.

<!-- VINAYA:CLAIM: harness/kernel/telemetry/findings/exam.ts contains:const EXACT: ReadonlySet<FindingKind> = new Set(['check-refusal', 'check-not-passing', 'write-refusal']) -->
<!-- VINAYA:CLAIM: harness/kernel/telemetry/findings/exam.ts contains:result: exact ? 'caught' : keys.length > 0 ? 'vague' : 'missed', -->
<!-- VINAYA:CLAIM: harness/kernel/telemetry/findings/exam.ts contains:finding.kind !== 'task-over-threshold' && -->

A noticed problem also reads **`cause named`** (`causeNamed`) when one of the findings that noticed it is in its `causeFindings`. Without that list its cause reads as not named. This says the key's author accepts that finding as naming the cause, not that the code checked it.

<!-- VINAYA:CLAIM: harness/kernel/telemetry/findings/exam.ts contains:causeNamed: keys.some((key) => problem.causeFindings?.includes(key) === true), -->

The score also gives each noticed problem's delay in hours, from its start to the first moment that noticed it, the findings seen at any moment that no problem expects, and the count of each result.

### Where a set may live

A set is private to the machine that made it: real records hold task titles, link addresses, host ids and an agent's own words. Neither command writes a set or a score inside a Git working tree. A held-out answer key never belongs in a repository, so that no one who changes the findings can read it. The repository holds only a small invented set, inside `harness/kernel/telemetry/findings/exam.test.ts`.

<!-- VINAYA:CLAIM: harness/kernel/telemetry/findings/exam-run.ts contains:is inside the Git working tree -->
