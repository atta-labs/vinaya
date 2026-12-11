# Statistics — the run summary

`summarizeRun(records)` in `harness/kernel/telemetry/statistics/summary.ts` turns one run's OpenTelemetry records, as the Log SDK's reader returns them (`OtelRecord`), into one `RunSummary`. It is a pure function: no I/O, no clock. It reads a folder or a server nowhere, keeps nothing, and answers no question; each of those is another module's work. A run is one trace, never keyed by its work reference, so two runs of one task are two summaries.

Every name below is read through the Log SDK catalogue (`packages/log-sdk/src/contract/catalogue.ts`: `SPAN_NAMES`, `EVENT_NAMES`, `ATTRIBUTE_NAMES`), so a renamed attribute fails the typecheck instead of reading unknown. The summary holds counts, check names, seats, models and versions only: no prompt, reply, finding text or finding place.

## The unknown rule

A figure the records do not hold is `{ known: false, reason }` with a short reason, never zero. A figure the records hold is `{ known: true, value }`. A sum is known when at least one record contributed to it; the count of records that did not is stated beside it (a seat's `unknownUsageSpans`, `usageLimitedSpans` and `unknownCostSpans`). Counts of events (pauses, reverts, incidents) are plain numbers: zero means none were recorded. `waitedMs` is the one sum that reads known zero: a run with no pause waited no time on a person. Each check total (`ran`, `passed`, `skipped`, `failed`) is its own figure and reads unknown when no counted check span carries it. Keys read from records (seat, severity, phase and check place names) are held in objects with no prototype.

A run whose records hold no run start, neither the `vinaya.run.started` event nor the `invoke_workflow` run span, returns `null`. A run whose run span has not ended (no span, or an unset end time) is `finished: false`; its ended figures (end time, outcome, rounds, total time, time to green) read unknown with the reason `run span not ended`.

## The run

| Field | Read from |
| --- | --- |
| `runId`, `workRef` | `vinaya.run.id`, `vinaya.work.ref` on the run span, else the run's started event |
| `traceId` | the run record's trace id |
| `startedAt`, `endedAt` | the run span's start and end; the started event's time when there is no span |
| `outcome`, `rounds`, `timeToGreenMs` | `vinaya.run.outcome`, `vinaya.run.rounds`, `vinaya.run.time_to_green_ms` on the run span, except `rounds`: it is the highest round number any record names (`vinaya.round.number` or `vinaya.round`), never a recorded figure above it, since a runner that counted every round ending recorded one more round each time a ready push sent the developer back; `vinaya.run.rounds` stands in only when no record names a round. A run carried on by more than one process (more than one `vinaya.run.exited` event) is read over the whole run instead: `rounds` is the larger of that highest round number and the rounds its round starts name, where a later process that restarted its numbers at 1 adds its rounds and a start re-opening a round the run still holds open (a resumed process starting the round it paused in) is that same round; `timeToGreenMs` runs from the run's start to the latest `approved` stop rule its own processes wrote, never one the forge sync wrote (a writer that wrote only pull request, CI and stop-rule facts), since the sync stamps its record with the time it ran |
| `totalMs` | `vinaya.run.total_ms`; else the run span's own end minus start. A carried run always takes the run span's own end minus start, since its last process records only its own length |
| `stopRule` | `vinaya.rule` on the latest `vinaya.run.stop_rule_met` event |
| `pauses` | distinct `vinaya.pause` spans and `vinaya.pause.started` events |
| `waitedMs` | the `vinaya.pause` spans' lengths summed; unknown while a started pause has no ended span |
| `processName`, `processVersion` | `vinaya.process.name`, `vinaya.process.version` |
| `workflow` | the `vinaya.workflow.name` any record of the run carries (`ATTRIBUTE_NAMES.workflowName`; the latest when two differ, so a session marked after it began reads the marked name); else, for a run the Vinaya harness recorded (a `governed` record), the `vinaya.flow.id` its records carry, else `vinaya-loop`; else `session`. Never read from the process name, which a hooked run gives its host. A summary stored before the field existed has none and is counted under `unrecorded` |
| `flowVersion`, `processDigest` | `vinaya.flow.version`, `vinaya.process.digest`, on the resource |
| `pullRequestNumber` | the digits of `vinaya.change.id` on the latest `vinaya.change.opened` event |
| `pullRequestState` | `merged` or `closed` from the latest `vinaya.change.merged` or `vinaya.change.closed` event; `open` when only an opened event exists |
| `reverts`, `incidents` | the count of `vinaya.change.reverted` and `vinaya.change.incident` events |
| `sweptBecause` | present only on a run the sweep closed (`vinaya.actor` `sweep` on the run span): its `vinaya.reason`, the rule it closed the run by |

## Seats

One entry per seat the run start listed (`vinaya.run.seats`, `vinaya.run.seat_models`) or an agent span named (`gen_ai.agent.name`). Seat names are data read from the records.

| Field | Read from |
| --- | --- |
| `models` | per seat, the agent spans' `gen_ai.response.model`, else their `gen_ai.request.model`, else the run start's `seat=model` entry, distinct; a value equal to a `vinaya.agent.coding_agent` the run's agent spans record is a coding agent, not a model, and is left out |
| `agentTimeMs`, `intervals` | the seat's `invoke_agent` spans: lengths summed, and each ended span's start and end in epoch milliseconds |
| `unfinishedSpans` | `vinaya.agent.started` events with no ended span |
| `inputTokens`, `outputTokens`, `cacheReadTokens` | `gen_ai.usage.input_tokens`, `gen_ai.usage.output_tokens`, `gen_ai.usage.cache_read.input_tokens`, summed over the seat's agent spans; a `vinaya.usage.recorded` event for the span fills what the span lacks |
| `cost`, `costKinds` | `vinaya.usage.cost` summed; `vinaya.usage.cost_kind` distinct |
| `unknownUsageSpans`, `unknownCostSpans`, `unknownReasons` | spans with no token figure, except those a usage limit cut off; spans with no cost; and each distinct `vinaya.usage.unknown_reason` or `vinaya.usage.cost_unknown_reason` (a cut-off span's usage reason is not among them; its cost reason is) |
| `usageLimitedSpans` | spans with no token figure whose `error.type` is `usage_limit`: turns the coding agent's usage limit cut off before it reported usage, whichever coding agent ran them. Their tokens were never reported and are never read as zero; a seat whose only spans were cut off reads its tokens unknown, saying so. Their missing cost counts in `unknownCostSpans` as before. Optional: a summary built before the count was kept has none, read as zero |

`agentClockMs` is the clock time while any seat's agent span was open, overlap counted once; the seats' `agentTimeMs` added together count overlap each time.

## Rounds

One entry per round number seen on a `vinaya.round` span or a `vinaya.round.started` event, in order. Events belong to the round their span, or their round stamp, names.

| Field | Read from |
| --- | --- |
| `outcome`, `filesChanged`, `linesAdded`, `linesRemoved` | `vinaya.round.outcome`, `vinaya.round.files_changed`, `vinaya.round.lines_added`, `vinaya.round.lines_removed` on the round span |
| `timeMs` | the round span's length |
| `verdicts` | `vinaya.review.seats` paired with `vinaya.review.verdicts` on the round's `vinaya.review.verdicts` events, each seat's latest verdict counting: seats that report in separate events each keep theirs, and an event whose seats all gave a later verdict is replaced |
| `findings` | the `finding_severities`, `finding_blocking` and `finding_seats` of those events not replaced, leaving out a finding whose seat gave a later verdict in the round, counted by severity, by blocking, and per seat (a finding with no seat is under `unrecorded`) |
| `confidence`, `extraTurnSpent` | the latest `vinaya.confidence` and whether any `vinaya.confidence.after_extra_turn` is true, on `vinaya.agent.confidence_stated` events |
| `comparison` | `vinaya.review.open`, `resolved`, `new` and `recurring` ids on the latest `vinaya.review.findings_compared` event |

## Checks and phases

| Field | Read from |
| --- | --- |
| `checks` | `vinaya.checks.ran`, `passed`, `skipped`, `failed` summed over the `vinaya.checks` spans that carry them |
| `failedNames` | `vinaya.checks.failed_names` on check spans and the names on `vinaya.checks.not_passed` events, distinct |
| `notPassed` | each `vinaya.checks.not_passed` event: name, version, result and round |
| `checkTimeMs` | the `vinaya.checks` spans' lengths, per `vinaya.checks.where` |
| `phaseTimeMs` | the `vinaya.phase` spans' lengths, per `vinaya.phase.name` |

## Collecting and the store

`collectSummaries` in `harness/kernel/telemetry/statistics/collect.ts` fills the store in `harness/kernel/telemetry/statistics/store.ts` from two sources. The folder, the records route, the resolved read headers, the names of the credential variables and `fetch` all arrive as arguments: nothing in these files reads config or the environment, so a fake `fetch` proves every behaviour with no network.

**The store** keeps one summary per run, keyed by trace id, in `<runtime folder>/statistics` (`statisticsStoreDir`), never inside the Log's local-copy folder, whose cleaning deletes files older than `logs.keepDays`. Nothing deletes a summary: they stay until a person removes the folder. An unfinished summary is replaced when the run is read again. A finished summary is replaced only when its run is read again from changed records and the new summary is finished too: merges, reverts, incidents and stop rules are written after the run span ends, so a run stored finished can still gain records. A summary already stored, finished or not, is never replaced by one read from records that lack the run's `vinaya.run.started` event: such records are part of the run at most (the sweep writes a run's end, its run span, into the local copy with no start), and a summary built from them alone loses every agent span. A run read from both sources is stored once. Each summary is stored with the version of the summary it was built with (`summaryVersion`, from `SUMMARY_VERSION` beside `summarizeRun` in `summary.ts`, raised whenever the same records would summarize differently); a summary stored before versions were kept has none and counts as older than every version. Beside each finished summary read from the local copy the store keeps that run's folder print: the names, sizes and modification times of its files when it was last read. The store also keeps the Log server position, `{ route, after, pending }`, with `unavailable` when it holds any run; a position saved for another route is not used.

**The local copy.** Run ids are listed from the folder's file names (`<run id>~<writer id>~<twelve digits>.logs.jsonl` or `.traces.jsonl`). Each run is read through the Log SDK's `createFolderSource` and `createReader`, summarized with `summarizeRun` and stored, except a run stored finished whose folder print is unchanged, which is not read again. A run stored finished some of whose files went away (the folder's cleaning removed them) is not read again either, even when new files arrived beside them, and neither is a run stored finished before its print was kept, whose print is kept from then on: its summary was read from the files whole, and a read of what is left would lose part of it. A fact written after the cleaning removed a run's files, such as a revert when `logs.keepDays` is shorter than the thirty days a revert is looked for, is not read. A run stored finished whose summary has no `workflow` (stored before the field existed) is read again even when its folder print is unchanged, unless some of its files went away, in which case the summary stays and is counted under `unrecorded`. A run whose files lack its started event (only the sweep's end of it remains, or arrived) is read and counted, but its stored summary stays: with a server, the server read rebuilds it whole; with none, the folder is the only source and a run it never held whole keeps what was stored. A run with no stored summary is summarized from its folder as it stands. A summary of an older version is never read again from the folder for its version. A run with no run start stores nothing and is counted. A run id whose records are all `vinaya.command.completed` events (a `vinaya` command's own record, written under a run id of its own) is not a run: it is neither read nor counted, and its print is kept so it is not opened again until its files change.

**The Log server.** The records route is paged forward from the saved position (`limit` 1000). Each run whose run start arrived, by the `vinaya.run.id` it carries, is read whole through the route's `run` filter, paging within it, and summarized: a run is never summarized from one page of the unfiltered route. A run whose run span has not arrived is kept as pending and read again on each collect until it finishes. A run stored finished is read again when the new pages hold a record of it other than its run start or run span. A stored summary, finished or not, whose version is older than `SUMMARY_VERSION` and whose run id is known is read again whole through the `run` filter on every collect until a read replaces it: the new summary is stored with the current version and counted as read, never as added. A read that cannot replace it (the server holds none of the run, or not its started event, or not its run span when the stored one is finished) leaves it as stored. A read that failed is asked for again on the next collect. A run the server answered for without a whole replacement is kept in the position's `unavailable` list with the version it was asked at, and is not asked for again until a record of it arrives on the pages or `SUMMARY_VERSION` is raised: the server keeps every record, so asking again would gain nothing. Only stored summaries of an older version are read again for their version, and only from the server. A trace whose records on the pages are all `vinaya.command.completed` events is not counted. The position moves only after every summary of the stretch is stored. A newest position (`vinaya-log-last-seq`) behind the saved one means the server was emptied, and it is read from the start. A second collect with nothing new asks only for records after the saved position.

**Failures.** A server that cannot be reached, answers an error or refuses the read credential leaves the store and the position as they were; the folder is still collected. A summary of an older version stays as stored, never lost or replaced by part of its run, and the next collect reads it again. The report names the failure, and for a refused credential the variable to set, never its value.

**The report** counts `runsRead`, `summariesAdded`, `unfinished` (runs read whose run span has not ended) and `noRunStart` (runs read, or traces seen on the server, with no run start; a run id holding only command records is in neither count), and states the server outcome: `not-asked`, `read` with the position reached, or `failed` with its kind and message.

## The questions

`STATISTICS_QUESTIONS` in `harness/kernel/telemetry/statistics/questions.ts` maps each question to its number, its title and a pure function over a list of `RunSummary`: no I/O, no clock. Numbers and titles are read from the earlier map (`harness/kernel/telemetry/questions/index.ts`), so the two maps keep one wording. The five answers of the first table are in `harness/kernel/telemetry/statistics/answers-recorded.ts`, the six of the second in `harness/kernel/telemetry/statistics/answers-partial.ts`; the earlier questions stay untouched. The map holds all eleven entries.

Every answer states its coverage: `runsRead`, `runsUsed`, `unfinishedLeftOut` (the run span has not ended), `noWorkRefLeftOut` (finished, no work reference) and `unknowns`, each figure it could not compute with its reason. A run left out is counted there and in no figure, so `runsRead` is `runsUsed` plus the two left-out counts. Every figure names the run ids it was built from (`runIds`: the run id, or the trace id when the run recorded none), so a reader can open the runs behind it. An unknown is never zero: a sum is known only when every run behind it recorded it.

| Question | Answer |
| --- | --- |
| 1, "How often do runs reach green, by model?" | Per model value as a seat recorded it: runs started, green (stop rule `approved`), paused, escalated (stop rule `escalated`), the round each green run went green in counted, and the times to green ascending. A run counts under every model its seats name. |
| 3, "What does a unit of work cost?" | Per work reference and per seat: input, output and cache-read tokens, and cost. Tokens are known only where every agent span of every run behind them reported them, except spans a usage limit cut off: those are left out of the sum, and `usageLimitedSpans` beside it states how many turns were cut off with their tokens never reported. A span missing its usage for any other reason makes the tokens unknown. Cost is known only where every agent span reported one, a cut-off span included; otherwise the figure is unknown, with `unknownCostSpans` (agent spans) and each unknown reason counted in runs' seats, not in spans. |
| 4, "Where does the time go?" | Per run: agent time per seat, `agentClockMs` (overlap counted once), check time (summed, and per place), each phase's time, `waitedMs` and `totalMs`. |
| 10, "What change size converges?" | Green runs banded by the green round's files changed: "at most 3", "4 to 10" and "11 or more", always all three. A band of fewer than five runs states its count as an insufficient sample; a band of five or more states its runs' lines added and lines removed, rounds to green and times to green. |
| the confidence comparison (`confidence`, no number) | Per run and round from round two on: the confidence stated, whether the extra turn was spent, and whether every seat approved the round, each unknown when the round did not record it. |

### The questions the Log records only in part

Each answers with what the summaries hold and reads every other figure unknown with its reason, never zero and never estimated. No answer takes labels: a figure that needs one reads unknown with the reason `no labels recorded`.

| Question | Answer |
| --- | --- |
| 2, "How often do reviewers ask for changes?" | Per seat: verdicts read, approvals, changes requested, any other verdict counted as recorded, and the seat's findings (total and blocking) under the verdict it gave in the same round. Findings that name no seat are counted apart under an unknown seat and never shared out. Findings by severity are answered for the whole round; per seat they read unknown: the run summary records severity per round, not per seat. |
| 5, "Does the product catch anything?" | Check failures counted by not-passed result; findings resolved, the entries the findings comparisons list. A finding's identity in those lists is its key, `<reviewer role>:<file>:<fingerprint>`, the same identity the repeat-finding stop uses, never the id a reviewer numbers from F1 again each round: a finding of the previous reviewed round with no match in this round is resolved. Escapes, the revert and incident events the runs recorded. With no resolved entry in any comparison, findings resolved reads unknown: no round after the first dropped a finding of the round before, or the run was recorded before keys were carried between rounds. With no revert or incident event, escapes read unknown: nothing in the harness records one yet. |
| 6, "Which checks fail most often?" | Failures per check name (descending), and the ran, passed and skipped totals over the runs that recorded them. Correction time reads unknown: a check's pass is not recorded. False rejections read unknown: no labels are recorded. |
| 7, "Are checks deterministic?" | Failures per check name, with the versions recorded. Determinism reads unknown: no input fingerprint is recorded, and the recorded check version is one constant. |
| 8, "Which findings recur?" | Each recurring finding the findings comparisons list, by run and round, as its key of Question 5: a finding of this round that an earlier round had and the previous reviewed round did not. A finding repeated in two consecutive rounds is open, not recurring. Its severity reads unknown, as the summary holds finding counts by severity and no keys. With no recurring entry listed it reads unknown, for the reason Question 5 gives. It also counts the runs that stopped on the `same_finding` stop rule. |
| 9, "Is the instruction version the problem?" | Per process version as recorded: the flow versions seen, runs, escalated (stop rule `escalated`), and the round each green run went green in, counted. Unmet objectives read unknown: verdicts record no objectives. A run with no process version is an unknown and sits under none. |

A green run's green round is its round count: the highest round number its records name. Model values are reported as recorded and never merged: `sonnet` and `claude-sonnet-5-5` stay two values. A coding agent's name is not a model, so a run whose seats name no model sits under the unknown reason. A run with no agent span keeps its run-start values as recorded, since the run start records no coding agent to tell them apart.

## The sweep

A run stays open when its process stopped before writing the end: it paused and exited, was killed, or was replaced by a later run of the same task. `sweepOpenRuns` in `harness/kernel/telemetry/statistics/sweep.ts` closes those runs. It takes the store's unfinished summaries as the open runs, reads each one's records whole (`readRunRecords`: the local copy and, when given, the server's `run` filter), and decides by `decideSweep`, first match wins:

1. its pull request merged — from its own records, else from the forge when its records say open — ends it `ready`;
2. its pull request closed unmerged ends it `stopped`;
3. a later run of the same work reference and process started ends it `stopped`, continued as that run; only a work reference naming one task (an Issue number) ties two runs, since a Superpowers `Task 3` or a GSD `Phase 2` is shared by every plan;
4. its Issue closed ends it `stopped`;
5. paused, a pause with no end: left open, waiting for a ruling;
6. exited and quiet seven days (`QUIET_MS`) ends it `stopped`.

A run with a record in the last hour (`ACTIVE_MS`) is left open whatever else holds, except at a task's start, where the run starting now replaces it. The end is written by the Log handle's `swept`, from the records read: every pause and round still open ends at the run's last record (the pause by `run`, the round `stopped`), then the run span whole with its outcome, `vinaya.actor` `sweep` and the rule as `vinaya.reason`. Records holding no open run start write nothing, so a run a runner ended is never written over, and a run swept once is not swept again. The forge is read with `gh` (`ghSweepForge`): a pull request's or an Issue's state; a read that fails is `null` and never closes a run. The forge, the Log handle and the clock arrive as arguments.

Two callers run it, both through `harness/kernel/telemetry/statistics-live.ts`, which resolves this repository's folders and server (`resolveStatsPlace`) and wires the live forge and Log. The live forge runs `gh` without blocking (`asyncGh`, killed after 15 seconds, a failed read leaving the run open), so the Engine runner's sweep beside its own task never holds the runner while the task's children run. The Log handle writes the ends to the local copy only, so once any run is closed it sends the local copy to the Log server by the address rule every run's copy is sent by (`processLocalCopyPlace`, `resolveProcessOtlpAddress`, `sendLocalCopy`) and reports what it sent. The callers: `vinaya stats --sweep`, and the Engine runner at a task's start, in the background beside its folder sweep (`sweepAtTaskStart`): it collects, closes the task's earlier open runs as continued by the run starting now, then every other open run the rules settle except the run starting now (`spare`), one driver-log line per run closed or failed.

## The command

`vinaya stats` (`apps/cli/src/commands/stats.ts`) collects and prints. It resolves this repository's local-copy folder by the Log SDK's rule (the `logs.folder` setting when it lies outside the working tree, else `<runtime folder>/logs`, under the repository's segment); the store is `<runtime folder>/statistics`. When the configuration names `logs.otlp.url`, the records route is that address followed by `/records`, read with `logs.readHeaders` filled from the environment by `resolveLogsHeaderValues`; no value is ever printed. Unless given `--local`, it first runs the Log SDK's forge sync (`syncForge`) over that folder: it reads with `gh`, with the person's own sign-in, what GitHub says of each run's pull request, and writes those facts (`vinaya.change.*`, `vinaya.checks.*` and the stop rule) into the run's Log, the same records the hooks' own sync writes; a forge that cannot be read prints one line on standard error and the collect goes on. The header then says how many pull request facts were brought from the forge. It then calls `collectSummaries`, runs every entry of `STATISTICS_QUESTIONS` over all summaries the store holds, and prints each answer as plain text: each figure, or the word unknown with its reason, then the answer's coverage. After the all-runs answers it prints one block per workflow present in the store (`groupByWorkflow` in `questions.ts`, in name order; a summary with no `workflow` is under `unrecorded`): a `== Workflow <name> (<n> runs) ==` line, then every answer over that workflow's runs, each titled `[<name>]` and with its own coverage.

`--sweep` runs the sweep after collecting, prints one line per run closed (with its rule), left open (with why) or failed, then collects again so the answers count the closed runs as finished; with `--json` those lines go to standard error. `--dry-run`, only with `--sweep`, prints what would close and writes nothing.

`--json` prints the same answers as one JSON object keyed by question (`q1` to `q10` and `confidence`, over all runs) and one added key, `byWorkflow`, holding the same eleven answers per workflow name. `--local` collects the local copy only and makes no request. A server that cannot be reached or refuses the read credential prints one line on standard error naming the failure (for a refusal, the variable to set), and the command answers from the store and exits 0; a store that cannot be written exits 1 naming its folder.
