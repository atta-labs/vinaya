# Log SDK — recording, keeping, sending and reading a workflow's events

Status: draft

Everything below ships.

`@attalabs/vinaya-log-sdk` records the events of a workflow run as OpenTelemetry traces and logs, keeps a local copy of what it wrote, sends that copy to an OTLP/HTTP collector, and reads and narrates it back. It runs without a Vinaya installation: any application or shell script can use it, through the `connect` function or the `vinaya-log` command.

Its users are the Vinaya command line, which records every run through it and depends on this package at the same version; the Log server and any other OTLP/HTTP collector, which receive what it sends; and adopters who record their own workflows and declare their own events.

It is telemetry, never authority. Nothing in a run waits on the Log to decide, and a failure in it never stops the run.

## 1. The OpenTelemetry model

- **A run is a trace.** The trace id derives from the run id alone, so every process that writes for the run lands in the same trace.
- **Spans nest.** The run is the root span `invoke_workflow {process}`; a round `vinaya.round {n}` nests under it; an agent `invoke_agent {seat}` under its round; and a step `execute_tool {tool}` under its agent. Pauses (`vinaya.pause`), people asked (`vinaya.person {kind}`), checks (`vinaya.checks {where}`) and phases (`vinaya.phase {phase}`) are spans under the run or round they belong to.
- **Events are log records** named `vinaya.<subject>.<what>`, linked to the span they happened in. A declared custom event has its own `<namespace>.<name>`.
- **Every span start writes a started event** of its own (`vinaya.run.started`, `vinaya.round.started`, `vinaya.agent.started`, `vinaya.pause.started`, `vinaya.person.asked` and the like), so a reader sees a span that never ended. A call that ends a span the process did not start writes the span whole, from that started event.
- **Names come from the catalogue.** Standard names are the OpenTelemetry and GenAI ones (`gen_ai.agent.name`, `gen_ai.provider.name`, `gen_ai.request.model`, `gen_ai.response.model`, `gen_ai.tool.name`, `gen_ai.tool.call.id`, `gen_ai.usage.input_tokens`, `gen_ai.usage.output_tokens`, `gen_ai.usage.cache_read.input_tokens`, `error.type`); every other name is `vinaya.*`.
- **The resource is set once per run:** the repository, the SDK's own version as `vinaya.sdk.version`, `os.type`, `vinaya.ci`, and each part of the identity the caller gave (`vinaya.runner.name`, `vinaya.runner.version`, `vinaya.cli.version`, `vinaya.flow.id`, `vinaya.flow.version`, `vinaya.process.digest`, `vinaya.settings.digest`). A part not given is not written.

The GenAI conventions version the SDK stamps on its records is:

<!-- VINAYA:CLAIM: packages/log-sdk/src/contract/catalogue.ts contains:export const GENAI_CONVENTIONS_VERSION = 'semantic-conventions-genai@main-2026-11-18' -->

## 2. The functions

`connect(options)` returns the handle. Every other function is a method of the handle, named `log.<subject>.<method>`. The table is the whole surface: each function has a row, and each row a function.

The work block of `log.run.started` names the task the run is for: `ref`, `title`, `change` and `commit`, and five optional fields: `tracker` (the tracker's name, such as `github`), `url` (the task's address in its tracker), `group` (the batch the task belongs to), `milestone` (the larger goal it serves) and `sources` (the document paths the task was planned from). Each is written on every record of the run once the start names it, and is absent when no start names it; a run carried on in a later process keeps the ones its own start recorded. The work fields record the task as it was when the run started; no reader treats them as the task's current state.

| Function | OpenTelemetry | Records |
| -- | -- | -- |
| `connect` | — | Opens the Log: destination, credential, declared events |
| `log.run.started` | span `invoke_workflow {process}` starts (the trace's root) | Work reference, title, tracker, address, group, milestone and source documents, process and its version, round limit, seats, model per seat |
| `log.run.ended` | that span ends | Rounds, total time, time to green, files changed, ready or stopped; first ends every pause and round still open, whichever process began it (the pause by `run`, the round `stopped`) |
| `log.run.alive` | event `vinaya.run.alive` | Sent automatically when an open run has written nothing for two minutes: round, phase |
| `log.run.stageChanged` | event `vinaya.run.stage_changed` | Develop, local checks, review, ready push, focused checks, change opened, waiting on CI, waiting for merge, paused for a person |
| `log.run.paused` | span `vinaya.pause` starts | Round, why |
| `log.run.resumed` | that span ends | By a person or by the run |
| `log.run.cancelled` | event `vinaya.run.cancelled` | Round, by a person |
| `log.run.retried` | event `vinaya.run.retried` | What failed, tries, recovered or not |
| `log.run.stopRuleMet` | event `vinaya.run.stop_rule_met` | Approved, round limit, no progress, escalated, person stop, confidence, a fixed finding came back, same finding, same failure, time budget |
| `log.run.exited` | event `vinaya.run.exited` | Finished, paused, restarted, error, signal; exit code; error kind |
| `log.round.started` | span `vinaya.round {n}` starts | Round, starting commit |
| `log.round.ended` | that span ends | Files changed, lines added and removed, outcome |
| `log.phase.ended` | span `vinaya.phase {phase}` | Developer, local checks, review, push, CI, other; step |
| `log.agent.sent` | span `invoke_agent {seat}` starts | `gen_ai.agent.name` (the seat), `gen_ai.provider.name`, `gen_ai.request.model`, the coding agent and its version, the effort the turn was given (`vinaya.agent.effort`), round |
| `log.agent.stepStarted` | span `execute_tool {tool}` starts, under the agent | `gen_ai.tool.name`, `gen_ai.tool.call.id`; kind (reading, searching, editing, creating, removing, running tests, type-checking, git, GitHub, tool request, skill, fetching, delegating, reporting, running, writing, checking, publishing); file or command; for an edit or create step, `vinaya.step.lines_added` and `vinaya.step.lines_removed` (whole lines, written only when given) |
| `log.agent.stepEnded` | that span ends | Worked or failed (`error.type`), first error line, and the exit code the agent reported for a command (`vinaya.step.exit_code`, a whole number, written only when given) |
| `log.agent.returned` | the agent span ends | What came out (change opened, round pushed, verdict, escalation, plan, done), attempt, `gen_ai.response.model` |
| `log.agent.failed` | the agent span ends with `error.type` | Timeout, crash, refused, wrote outside its place, usage limit with reset time |
| `log.agent.confidenceStated` | event `vinaya.agent.confidence_stated` | Confidence 0–100 or not given, its reason, after an extra turn |
| `log.usage.recorded` | on the agent span | `gen_ai.usage.input_tokens`, `gen_ai.usage.output_tokens`, `gen_ai.usage.cache_read.input_tokens`; cost when known, exact or estimated; or why unknown. The one place for tokens. With tokens and no cost, `vinaya.usage.cost_unknown_reason` says why the cost is unknown; a cost never rides with it, and the reason for unknown usage (`vinaya.usage.unknown_reason`) still drops every figure |
| `log.review.verdicts` | event `vinaya.review.verdicts` | Each seat's verdict, blocking count, each finding (identity, severity, place, blocking or not, the seat that raised it) |
| `log.review.findingsCompared` | event `vinaya.review.findings_compared` | Findings open, resolved, new, recurring |
| `log.checks.ran` | span `vinaya.checks {where}` | Where (hook, local, push, CI); ran, passed, failed, skipped, which failed |
| `log.checks.notPassed` | event `vinaya.checks.not_passed` | One check, its version, its result, the reason |
| `log.checks.read` | event `vinaya.checks.read` | Round, checks green or not |
| `log.checks.local` | span `vinaya.checks local` | Passed or not |
| `log.checks.ci` | span `vinaya.checks ci` | Green, red, pending or skipped; failing checks; wait time |
| `log.checks.rerun` | span `vinaya.checks rerun` | Failed tests run again: failed, affected, total |
| `log.change.saved` | event `vinaya.change.saved` | Branch, commit |
| `log.change.pushed` | event `vinaya.change.pushed` | Passed or refused, tests picked, failed, time |
| `log.change.pushProgress` | event `vinaya.change.push_progress` | Selected push tests started, a file failed, progress, or tests ended. Optional push ID, total, files done, files failing, failing path, test result, and elapsed time. Text uses the SDK's 500-character bound. The observer writes at most twenty-one records per push: start, up to ten updates at tenths of the selection, the first nine failing paths, and end with the full observed failure count and the command's result when available. |
| `log.change.opened` | event `vinaya.change.opened` | The change, its commit, its web address when known |
| `log.change.conflicted` | event `vinaya.change.conflicted` | Sent back after a conflict, which re-entry |
| `log.change.recovered` | event `vinaya.change.recovered` | Unsaved work picked up |
| `log.change.merged` | event `vinaya.change.merged` | When, by whom; linked to the run's trace |
| `log.change.closed` | event `vinaya.change.closed` | Closed without merging: when, by whom; linked to the run's trace |
| `log.change.reverted` | event `vinaya.change.reverted` | When, why |
| `log.change.incident` | event `vinaya.change.incident` | Severity, link |
| `log.person.asked` | span `vinaya.person {kind}` starts | Kind (authority, strategy, product), why, the decision asked for; how to answer, when the loop records it (short text, for example the command to run) |
| `log.person.answered` | that span ends | The answer, who gave it |
| `log.forge.validated` | event `vinaya.forge.validated` | A forge write checked before it is made |
| `log.forge.refused` | event `vinaya.forge.refused` | A forge write refused, and why |
| `log.forge.written` | event `vinaya.forge.written` | A forge write made |
| `log.action.verified` | event `vinaya.action.verified` | One outside action: success, failure, uncertain |
| `log.command.completed` | event `vinaya.command.completed` | A command: ok, error, refused, timeout, cancelled, unavailable |
| `log.custom.recorded` | event `<namespace>.<name>` | A declared event and its fields; the record is marked reported whatever the handle's provenance. A refused event writes no such record: it writes one `vinaya.command.completed` record, action `log.emit`, result `refused`, the refusal's reason as its error type, and the event's name as target only when it is shaped like a declared name |

<!-- VINAYA:CLAIM: packages/log-sdk/src/writer/agent.ts contains:[A.agentEffort]: options.effort, -->

The handle also has `flush()`, `shutdown()` and `writeSpan()` (a span whose start and end times the caller already has), which record nothing of their own. It also has `swept({ records, outcome, rule, endTime })`, which closes a run no runner ended from its records, read wherever the caller found them (the Log server or a local copy): each pause and round still open in them ends at `endTime` (the pause by `run`, the round `stopped`), then the run span is written whole from its start with the outcome, `vinaya.actor` `sweep` and the rule as `vinaya.reason`. It returns `false` and writes nothing when the records hold no open run start, so a run a runner ended is never written over.

An open run that has written nothing for two minutes writes `vinaya.run.alive` by itself, until `log.run.ended` or `shutdown`. The interval is:

<!-- VINAYA:CLAIM: packages/log-sdk/src/writer/run.ts contains:export const HEARTBEAT_MS = 2 * 60 * 1000 -->

When another process already wrote the run's started record to the run's local copy, `log.run.started` writes no second start: the handle carries that run on, nesting under the same run span. A pause the earlier process left open is taken up with it: when the carried-on handle moves to work again (`log.run.stageChanged` to a stage that is not a pause) or opens a pause of its own (`log.run.paused`), that pause ends at the moment the run was carried on, by `run`, and a later `log.run.resumed` naming it ends nothing twice. `log.run.ended` then closes whatever is still open: each pause and round open in the handle, and each one open in the run's local copy that an earlier process began, ended at the run's end time.

## 3. The local copy

Recording writes under `<base folder>/<owner>-<repo>`, with `unresolved` for the repository segment when no safe name is known. The base folder is `logs.folder` when set to an absolute path outside the repository, and `<runtimeDir>/logs` otherwise.

Each writer of a run has its own numbered segments, so two processes never write the same file. Each line is one OTLP JSON document, and a line once written is never changed. The names are `<run>~<writer>~<index>.traces.jsonl` and `<run>~<writer>~<index>.logs.jsonl`, the index padded to twelve digits:

<!-- VINAYA:CLAIM: packages/log-sdk/src/local-copy/file-exporters.ts contains:const INDEX_WIDTH = 12 -->
<!-- VINAYA:CLAIM: packages/log-sdk/src/local-copy/file-exporters.ts contains:~${writerId}~${'0'.repeat(INDEX_WIDTH)}.traces.jsonl -->

A run id that is not safe as a file-name part is written as `unresolved`.

A writer keeps at most one open file per signal: a run that alternates spans and events appends to the same traces file and the same logs file, and a signal moves to a new file only when its file would pass 8 MiB or after a failed write. Both signals share the writer's index counter, which advances only when a file is created, so a writer's files are numbered without a gap; record order is each record's sequence number, never file order. A copy written before this rule moved to the next index on every signal change too, and reads the same way.

<!-- VINAYA:CLAIM: packages/log-sdk/src/local-copy/file-exporters.ts contains:const active = new Map<Signal, Segment>() -->
<!-- VINAYA:CLAIM: packages/log-sdk/src/local-copy/file-exporters.ts contains:const MAX_BYTES = 8 * 1024 * 1024 -->

The local copy is cleaned after the keep window, `logs.keepDays` (§ 5). When an ordinary handle opens with recording on, it deletes from the repository's folder every traces and logs file last written longer ago than the window, together with that file's delivery state (§ 4); every newer file stays, the handle's own included. A hook-only installation does not enforce the keep window on its own. To enforce it, periodically open and shut down an enabled `connect()` handle using the same repository and settings. Age is the file's last write, never the run id or the name. It looks at nothing outside the folder and follows no symbolic link, runs at most once per process for one folder, and a failure goes to `onError` without stopping the handle. A send deletes a delivered line's `.pending` receipt once its `.sent` receipt is written, and a `.pending` found beside its `.sent` is deleted without being posted; the `.sent` receipt stays, so a delivered line is never posted again. A rejected line's `.pending` stays.

## 4. Sending

`sendLocalCopy({ folder, repository, url, headers?, home? })` posts each line of the local copy to the collector's `/v1/traces` or `/v1/logs`, as OTLP/HTTP with a JSON body (`Content-Type: application/json`, as the OTLP specification requires for JSON). It applies redaction again to every string value in a line's parsed JSON before posting, regardless of line size. The `home` option defaults to the process's home directory. The local copy and the original line bytes used for receipts stay intact. A `2xx` response marks the line sent, unless its JSON body reports a `partialSuccess` with a refused span or log record (`rejectedSpans` or `rejectedLogRecords` above zero, as a number or a decimal string): then the line is not marked sent, keeps its staged copy, is reported in `failures` with the server's `errorMessage` as its reason, and is posted again by the next call. A `2xx` body that is empty, not JSON, or holds a zero count or only an `errorMessage` marks the line sent. A response below `400`, at `500` or above, or one of `401`, `403`, `404`, `408` and `429`, or a failed connection or timeout, leaves the line to be tried again by the next call and is reported in `failures`. Any other `4xx` response sets the line aside (below).

Delivery state is kept in `.otlp-delivery` inside the repository's folder, with a receipt per line: a line sent once is not sent again, and a line set aside has a rejected receipt and is never posted by a later call. A segment missing from the middle of a writer's numbering is reported as lost. The report holds `sent`, `setAside` and `failures`.

A send does no work for what an earlier send finished. One summary in `.otlp-delivery`, `finished-files.json`, lists each local-copy file staged to its end with the size it had then; a send reads it once, takes each file's size and last write from a stat that opens nothing, and neither reads nor marks again a file the summary lists at its size on disk now. A record whose `.sent` or rejected receipt is in the folder's listing is not opened again. The summary is replaced whole after each send's staging; when it is missing or unreadable, the send judges each file from its own size markers and writes the summary back, and the `.sent` receipts in the listing keep a delivered record from being posted again. A removed file the summary lists is not reported as lost.

A send stages files newest first by last write and posts each record as soon as it is staged, then posts what earlier sends staged and left unsent; it never waits for the whole local copy to be staged. Up to eight requests are in flight at once, each still one record with its own receipt, so a refused record is set aside on its own and a resend is still stored once. A send stopped by its deadline or by the process ending keeps every receipt it wrote.

<!-- VINAYA:CLAIM: packages/log-sdk/src/sender/send.ts contains:export const FINISHED_FILES = 'finished-files.json' -->
<!-- VINAYA:CLAIM: packages/log-sdk/src/sender/send.ts contains:export const REQUESTS_IN_FLIGHT = 8 -->

<!-- VINAYA:CLAIM: packages/log-sdk/src/sender/send.ts contains:const state = join(directory, '.otlp-delivery') -->
<!-- VINAYA:CLAIM: packages/log-sdk/src/sender/send.ts contains:const retryableClientStatuses = new Set([401, 403, 404, 408, 429]) -->

A line is set aside, with a rejected receipt and an entry in `setAside` (not in `failures`), when it is not valid JSON, when its record fails the contract (a `vinaya.*` span, event or attribute name outside the catalogue; the entry names the first failing name), or when the collector answers with a `4xx` status that is not in the retried set above. Valid JSON with no `vinaya.*` names also goes through redaction before posting.

The contract check the sender runs on a line — `reservedNamesOf` to collect a document's `vinaya.*` names and `checkReservedNames` to find the first one outside the catalogue — is exported from the package, together with `traceIdFor`, the run's trace id. The stored-record contract module re-exports all three, so a receiver that loads only the contract modules, such as the Log server's Worker, checks a received record exactly as the sender checked it and selects one run's records by the same trace id.

The package declares two public entries. The root entry, `@attalabs/vinaya-log-sdk`, holds everything this document describes. The contract entry, `@attalabs/vinaya-log-sdk/contract`, holds the stored-event contract alone: what the custom-event, redaction, schema and store contract modules export, the store module's re-exported record check and trace id included, and nothing else. Every name it exports is also exported by the root entry. It loads no Node module a Worker runtime lacks: its one Node module is `node:crypto`, for the trace id, which a Worker has under `nodejs_compat`. Like the root entry, it names its source under the `source` and `bun` conditions and its built files under `types`, `import` and `default`; it also names its source under `workerd`, so a Worker's bundler reads it with no build of the package. The Log server's Worker reads it; the command line and the harness import the package by its root name only.

<!-- VINAYA:CLAIM: packages/log-sdk/src/contract-entry.ts contains:export * from './contract/store.js' -->

<!-- VINAYA:CLAIM: packages/log-sdk/src/contract/store.ts contains:export { checkReservedNames, type ReservedName, reservedNamesOf } from './check.js' -->

## 5. Settings

`connect()` reads `log.config.json` in `repoRoot` (the working directory by default) or, when that is absent, the `logs` and `runtimeDir` keys of `vinaya.config.json`; what the caller passes overrides both. The same reader is public as `resolveSettings`.

- `runtimeDir` — absolute path of the runtime directory; default `<vinayaHome>/runtime/<owner>-<repo>`, `vinayaHome` being `~/.vinaya`.
- `logs.folder` — the base folder of § 3.
- `logs.keepDays` — whole days the local copy is kept after each file's last write; at least 1, default 90, any other value refused when the settings load, naming the key. A caller may pass `keepDays` to `connect()`, which replaces the file's value, as a passed destination replaces the file's `logs`.
- `logs.otlp.url` and `logs.otlp.headers` — the collector, for the caller to give `sendLocalCopy`.
- `logs.events` — the declared custom events and their fields.
- `logs: false`, or `destination: false` — the handle records nothing and keeps every function.

A passed destination still replaces a file's `logs: false`, so a caller that passes one reads the off switch itself. The Vinaya harness does: with `logs: false` it opens no handle and passes no destination, also for a process handed its runtime directory and for an unattended process, which is also turned off by the default branch's settings.

## 6. Reading and narrating

`createReader` over `createFolderSource` (the local copy) or `createOtlpSource` (any system that supplies OTLP JSON) returns the records in order. `pull()` reads incrementally, `readAll()` takes a snapshot, and `follow({ signal })` is an async iterator; a saved `position` resumes a read. A read from a run's start expects each writer's first record to be numbered 1, the number every SDK writer gives its first record, so a writer read from its start reports no gap; `firstSequence` names another first number. A writer whose records start at 0, as an earlier copy converted to the contract can, has its record 0 handed as early, so it is still read in full with no gap. A record that fails the contract is not handed out: it is reported in `gaps` as kind `contract` with its place, writer and first failing name.

The folder source keeps, for each writer, a place in each signal's files, since both of a writer's open files can still grow: a follow that polls between a span written to one file and an event written to the other hands both, each once. A last line without its newline waits for the writer to finish it, and is reported as abandoned (kind `unreadable_line`) only once the same writer has a later file of the same signal. A position saved by the earlier source, one place per writer, is still read: as that place for both signals, so a follow resumed from it on a copy written in the earlier layout skips and repeats no record. The source saves its position in the new form.

<!-- VINAYA:CLAIM: packages/log-sdk/src/reader/folder-source.ts contains:if (place !== undefined) places.set(writer, { traces: place, logs: place }) -->
<!-- VINAYA:CLAIM: packages/log-sdk/src/reader/folder-source.ts contains:segment.index !== lastOf.get(segment.signal) -->

`narrate(record, seatNames, earlier)` returns one line, a kind and a sentence, for any record the SDK writes, and `null` for anything else. It never throws. `seatNames` maps a seat to the reading's name for it; a step's agent is read from the agent's started record among `earlier`. A value the wording does not know reads as its code. The signature is:

<!-- VINAYA:CLAIM: packages/log-sdk/src/narration/narrate.ts contains:export function narrate( -->
<!-- VINAYA:CLAIM: packages/log-sdk/src/narration/narrate.ts contains:seatNames?: SeatNames, -->
<!-- VINAYA:CLAIM: packages/log-sdk/src/narration/narrate.ts contains:earlier: readonly unknown[] = [] -->

An `other` phase span whose `vinaya.phase.step` is a bounded code token names that step when it ends, as in `prepare-sources ended.` or `prepare-sources failed (boom).`. Other phase ends use the phase as the subject, as in `The review phase ended.` or `The other phase failed (boom).`.

## 7. The rules every handle keeps

- **It never throws.** A failure goes to `onError`; a handle that could not open records nothing and still has every function. A refused custom event is recorded as a refusal record and also reaches `onError`; recording the refusal never throws.
- **Provenance is the handle's, except for a team's own event.** Every record a handle writes carries the handle's provenance; a declared custom event is always reported.
- **Absent is absent.** A field not given is not written, never an empty value or a default.
- **No content is recorded.** Prompts, replies and file contents are not attributes; only names, counts, results and short reasons are.
- **Free text is capped at 500 characters** after redaction; a longer value is cut so that it ends with `…`, which counts within the 500. A declared custom event's text field over the cap is refused.

<!-- VINAYA:CLAIM: packages/log-sdk/src/contract/custom.ts contains:export const CUSTOM_TEXT_MAX_LENGTH = 500 -->

- **Every record is checked again** against the contract before it is sent and when it is read (§ 4, § 6).
- **Redaction runs before writing, sending and reading.** It replaces recognized secrets and shortens a whole home directory to `~` at the start of a string or after whitespace, a quote, `=`, `:` or `(`. It ignores trailing separators in the configured home and recognizes colon-separated path lists. With home `/home/al`, `file=/home/al/work` becomes `file=~/work` and `PATH=/home/al:/usr/bin` becomes `PATH=~:/usr/bin`. A path that only shares a prefix with the home directory stays intact: `/home/alice/work` and `/home/al-backup` are not changed. Inside quotes, whitespace belongs to the name, so `file="/home/al ice/work"` stays intact; an unquoted `/home/al ice` is shortened to `~ ice`, because whitespace ends a bare path.

<!-- VINAYA:CLAIM: packages/log-sdk/src/contract/redact.ts contains:out = out.replace(new RegExp(bare + '|' + quoted, 'g'), '$1$2~') -->

- **One version is shared with the CLI.** Records carry the version of this package's own manifest, as `vinaya.sdk.version` and as the instrumentation scope's version; the command-line package depends on this package at that same version.

<!-- VINAYA:CLAIM: packages/log-sdk/src/contract/version.ts contains:export const SDK_VERSION: string = manifest.version -->

- **Narration uses the reading's seat names** (§ 6).

## 8. Claude Code command hooks

`vinaya-log hook claude-code` reads one Claude Code command-hook JSON object from standard input. Register the command for `SessionStart`, `SessionEnd`, `SubagentStart`, `SubagentStop`, `PreToolUse`, `PostToolUse`, `PostToolUseFailure` and `Stop`. It also accepts `PermissionDenied` to end a denied tool call, `PostToolBatch` to discard unmatched starts for calls in a completed batch, and `StopFailure` to discard unmatched starts at a failed turn's end. Run all hooks for the session with the same project configuration. The command uses `CLAUDE_PROJECT_DIR` when available and the working directory otherwise. Git discovery falls back after a short timeout, and hook input above 8 MiB is ignored.

The session is the run, identified by `claude-code-` followed by the first sixteen bytes of the SHA-256 of `session_id` in hex. The main conversation and subagents are children of the run. A tool call is a step under the agent that issued it, using the hook's `agent_id` when present. Repeated starts for an open session or agent keep its original start. `SessionEnd` closes the active recording. An explicit `SessionStart` with `source: "resume"` opens a new main-agent span under the same run. The root span is written once and its end time reflects the first close.

Step starts keep the tool name, call id and kind. Completion uses the effective tool input for kind, target and edit counts. A successful file call can record a redacted absolute path with spaces or Unicode. Paths over 400 characters or containing control characters are omitted. Failed and denied calls omit file paths. A shell completion can record an executable and a recognized `test` subcommand. Tool completion records failure when reported and an exit code when available. Shell arguments, prompts, replies, file contents, tool output and description text stay out of the records.

The main agent reads its `transcript_path` at `SessionEnd`, and a subagent reads its own `agent_transcript_path` at `SubagentStop`. A hook with a current agent transcript can checkpoint its byte position, message identities and usage counters before the agent ends. Each read streams complete lines within a time budget and a 512 KiB line limit. Missing, unreadable, usage-free or unfinished reads report a short unknown reason. On an append-only resumed main transcript, the reader starts at the last consumed byte. The checkpoint also keeps the model the last assistant message names, so the agent's span carries `gen_ai.request.model` even when that message was read by an earlier hook; a placeholder model Claude Code gives a message it made up itself (`<synthetic>`) names none.

The adapter keeps the run and main agent under `.hook-state` in the repository's Log folder. Subagents have separate state files, so a hook accesses only the agent it addresses. A stop can finish its subagent after the main session closes. Turn and batch hooks clear unmatched starts, and the adapter retains the 256 newest pending starts per agent. A completion without its pending start reconstructs the span time from the reported duration when available. An exclusive filesystem lock guards atomic state replacement, and transcript reads run outside that lock. The hook reads no prior Log segments. See § 3 for retention in hook-only installations. The command exits successfully with no standard output, including on unknown inputs, unreadable state or lock contention that outlasts its wait. When it records nothing because of an error, it writes one line to standard error naming why (`vinaya-log hook: not recorded: …`); input that is not JSON is named as such and never quoted.

`vinaya-log install claude-code` installs these hooks into the project (the Git root, or the working directory outside Git). It reads `.claude/settings.json`, adds a command hook running `vinaya-log hook claude-code` under each event named above that does not already carry it, and writes the file back with every other key and hook as it was; a second run writes nothing. A missing file is created. A file that is not a JSON object, or whose `hooks` or an event's entry has the wrong shape, is refused with the file named and left untouched. The command writes nothing else and prints each file it wrote or left unchanged.

## 9. Codex command hooks

`vinaya-log hook codex` reads one Codex command-hook JSON object from standard input and follows the same run rules as § 8. Register it for `SessionStart`, `UserPromptSubmit`, `SubagentStart`, `SubagentStop`, `PreToolUse`, `PostToolUse`, `PostModelRequest` and `Stop`. The run is identified by `codex-` followed by the first sixteen bytes of the SHA-256 of `session_id` in hex, and the command uses its working directory for the repository. The main thread and each agent Codex spawns are children of the run. A tool call is a step under the agent named by the hook's `agent_id`, or under the main thread when it has none.

`SubagentStart` opens the agent's span with its `agent_type` and `model`. Every Codex hook names the model, so an agent resumed after its `SubagentStop` opens a second span for that working stretch that still names its model. Newer Codex releases name the multi-agent tools under a `collaboration` prefix (`collaborationspawn_agent`, `collaborationfollowup_task`); both spellings are the same tool. The `spawn_agent` and `followup_task` calls are delegating steps of the caller and record no message or task text. A `followup_task` never starts an agent: an open agent keeps its span, and a repeated start keeps its original start. `SubagentStop` closes the agent's span. `Stop` closes the main thread and the run, and `SessionStart` or `UserPromptSubmit` opens a new main-agent span under the same run.

Edits arrive as `apply_patch`. The step records the patch's added and removed line counts, never its file paths or text. A shell call records its executable as in § 8, and a nonzero exit code or `isError` marks a step failed.

Each `PostModelRequest` adds its `token_usage` input, cached-input and output counts to its agent in the state file. The agent's span carries the sums once, when it ends. A request Codex reports as `failed` or `cancelled` carries no usage and is not counted. A completed request without usage, or an agent that made no request, leaves that agent's usage unknown with a short reason and records no figures. The command keeps every § 8 rule: it exits successfully with no standard output, records no prompts, replies, messages or file content, and keeps one state file per session rather than reading prior Log segments.

`vinaya-log install codex` installs these hooks into the project's `.codex/hooks.json` (the Git root, or the working directory outside Git), with the same merge rules as `install claude-code`: a command hook running `vinaya-log hook codex` is added under each event above that does not already carry it, every other key and hook stays as it was, a second run writes nothing, and a file that is not a JSON object or has the wrong shape is refused with the file named and left untouched. Codex reads the file only in a project the person trusts and runs the hooks only once the person trusts them; both are the person's choice, so the command prints how (accept the trust prompt when starting `codex` in the project, then trust the hooks with `/hooks`) and changes no Codex setting itself. A project file keeps the recording to that project; a Codex plugin would be installed for every session on the machine. The command writes nothing outside `.codex/hooks.json` and runs without Vinaya installed.

Both installers merge through one function the package exports, `mergeCommandHooks(text, hooks, label)`: given a settings file's text (or `undefined` for a missing file) and the command hooks to register — each a command, its events and an optional timeout — it returns the merged text, `undefined` when every hook is already there exactly, or a refusal naming `label`. Every other key and hook is kept. A Vinaya Log hook command is recognized by its `vinaya-log hook claude-code` or `vinaya-log hook codex` tail, whatever launches the program before it (`logHookHost`), so a hook for the same host in another version or launch shape — a pinned `npx -p @attalabs/vinaya-log-sdk@<version> vinaya-log`, or the source file run by `bun` — is replaced where it stands instead of being joined by a second one, which would record every event twice; extra copies are removed. `inspectCommandHook(text, hook, label)` reads the same file without writing and reports each event as `current`, `other` (with the command found) or `missing`. The package also exports the event lists, the commands, the Codex hooks file path and `CODEX_TRUST_STEPS`, the trust steps `install codex` prints. The Vinaya command line's `init`, `upgrade` and `doctor` use these exports to install and check the same hooks.

### Superpowers' subagent-driven development

Both hook commands recognise a session that runs Superpowers' subagent-driven development, and record each plan task as a run of its own beside the session's run. The session's run id followed by `-task-` and the task's number is the task run's id, and the task's number and name are its work reference (`Task N`) and title; the name is the only text taken from a dispatch. Everything else in the session, including the final whole-branch review, stays in the session's run.

A dispatch is read where the hosts carry it: on Claude Code, the `Agent` call's short description (`Implement Task N: name`, `Review Task N (spec + quality)`, `Re-review Task N fix round R`), and on Codex, the start of the `spawn_agent` message (`You are implementing Task N: name`, `You are reviewing one task's implementation`, `You are re-reviewing one task's fix round`). The first implementer dispatch of a plan task opens its run and its round 1. The dispatch waits for its agent; the agent that starts while exactly one dispatch waits takes its seat — `implementer`, `task-reviewer` or `re-reviewer` — and the task's run, so its span, its steps and its tokens are written into the task run's trace under the open round. When two or more dispatches wait at once, or the dispatch is not one of these, the agent keeps the host's agent type in the session's run. A Codex review names no task and belongs to the one task open; with more than one open, nothing is guessed. An agent resumed by a follow-up keeps its seat and joins the task's current round, and a follow-up never opens a round.

Codex 0.174 and later encrypt the `spawn_agent` message, in the hook and in the agent's own transcript, so on such a host no dispatch is readable. Superpowers gives every agent of a plan task the same file to read first, the task brief `.superpowers/sdd/<plan>/task-<N>-brief.md`; on either host, a subagent that no dispatch seated and whose tool call names a task brief is seated in that task — the task's run opens at that agent's start if it is the task's first, named by the plan's own `Task <N>: name` heading (the plan the folder's `progress.md` ledger names, else `docs/superpowers/plans/<plan>.md`, else the brief's own heading, each read only inside the project), since a brief the controller writes by hand may leave the heading out — and its seat is decided when it stops: a reply that reads as a task review is `task-reviewer`, one that reads as a re-review is `re-reviewer`, and any other is `implementer`. The steps it ended before the call that named the brief stay in the session's run. Each task run is named `superpowers` as its `vinaya.process.name` (its run span is `invoke_workflow superpowers`), whichever coding agent ran it: the agent stays on each seat. Each task run records the Superpowers version as its `vinaya.process.version`: on Codex, the version in the manifest (`.codex-plugin/plugin.json` or `.claude-plugin/plugin.json`, named `superpowers`) of the plugin folder whose `skills/<skill>/SKILL.md` a tool call read; on Claude Code, when the Skill tool loads a `superpowers:` skill, the version Claude Code's `plugins/installed_plugins.json` lists for this project, else for the user.

A task review's reply is read when its agent stops, or from a Claude Code `SubagentHandback` message, for its verdict and its findings' severities: `approve` or `changes_requested`, and each finding in the Critical, Important and Minor sections of a task review, or each severity-marked item under a re-review's new breakage, as a finding whose id is its ordinal in the reply and whose place is empty. Critical and Important findings block; Minor ones do not. A review that finds the spec unmet, needs fixes, or has a blocking finding asks for changes; a re-review asks for them when findings remain open. A reply that does not follow the review format records the verdict `unknown`, leaves the round open, and nothing of its text is kept. The verdicts event is written to the task run, under the round it was given in, though another hook process started that round; a verdict asking for changes ends the round with outcome `changes_requested` and opens the next round, and an approval writes the stop rule `approved` and ends the round with outcome `green` and the task's run with outcome `ready`, with its rounds counted and its time to green. The verdict line may separate its label from its word with a colon, an en or em dash, or emphasis alone (`**Task quality** — Approved`). Task runs and rounds end the way the hosts end spans, written whole from the start the state file kept.

### GSD phases

Both hook commands recognise GSD (get-shit-done), which keeps each phase in `.planning/phases/<NN>-<slug>/`, and record each phase as a run of its own beside the session's run: the session's run id followed by `-phase-` and the phase's number is its id, `Phase N` its work reference, the folder's slug its title, and the GSD version in `.claude/get-shit-done/VERSION` or `.codex/get-shit-done/VERSION` its `vinaya.process.version`; it is named `gsd` as its `vinaya.process.name` (its run span is `invoke_workflow gsd`), whichever coding agent ran it. The first tool call of any agent that writes in the phase's folder (a file tool's file, a patch's file, or a shell redirect, `tee`, `mkdir`, `cp` or `mv` target) opens the phase's run and its round 1; a call that only reads a phase that is not open, as an agent reading an earlier phase for context does, opens nothing. A subagent whose `agent_type` starts with `gsd-` and whose tool call names exactly one open phase is seated in it, so its span, later steps and tokens are written into the phase's trace under the open round.

A phase's verdicts are read from its files, never from replies, the same on both hosts. Once a tool call that names the phase's folder is done, when a subagent stops, and when a turn ends, the hook reads the phase's `<NN>-REVIEW.md` and `<NN>-VERIFICATION.md` again, and acts on a file only when its content changed; what the files held when the phase's run opened is not the run's. A review's frontmatter `status: clean` or `issues_found` is a `gsd-code-reviewer` verdict, `approve` or `changes_requested`, with one finding per `findings.critical` (Critical), `findings.warning` (Important) and `findings.info` (Minor); it ends no round. A verification's `status` ends the round as a `gsd-verifier` verdict: `passed` ends it `green`, writes the stop rule `approved` and ends the phase's run `ready` with its rounds and time to green; `gaps_found` ends it `changes_requested` and opens the next round; `human_needed` ends it `escalated` and writes the stop rule `escalated`. Each verdict is written under the round it was given in. Only the status words and finding counts are taken from the files.

## 10. The pull request a run worked in

Each turn's end (`Stop` on both hosts, and Claude Code's `SessionEnd`) records the branch and commit checked out, as `vinaya.change.saved`, once each time they change, when the commit is the session's own work: made by the repository's git user (`user.email`) since the run began, past the commit the session started on (read at Claude Code's `SessionStart` and at Codex's first prompt), on a branch other than the default one the remote's head names. A pull, or a checkout of someone else's pull request, moves the head but saves nothing and records nothing. A detached head records none. A turn that ended on a recorded branch starts `vinaya-log forge sync --run <run id>` detached, so the hook returns at once; `VINAYA_LOG_FORGE_SYNC=off` turns that off.

`vinaya-log forge sync [--run <id>]`, run in the project, reads with `gh` what GitHub says of each run's pull request and writes it into that run, each fact once. A run is linked to the newest pull request opened from this repository (never from a fork) whose head is one of the branches the run recorded (latest first), that had not ended before the run began, and whose commits hold one of the commits the run recorded. Its records carry the pull request as their work reference (`owner/repo#N`): `vinaya.change.opened` with the number, head commit and link; for each head commit whose check runs (every page) and commit statuses have all finished, a `vinaya.checks ci` span with the counts and failing names, a `vinaya.checks.ci` event `green` or `red`, and one `vinaya.checks.not_passed` per failing check, written again while the pull request is open when a re-run turns the same head's result the other way; `vinaya.change.conflicted` when GitHub reports a conflict for a head commit and `vinaya.change.recovered` when it is mergeable again; `vinaya.change.merged` at its merge time with who merged it, and with it the stop rule `approved`; or `vinaya.change.closed` when it was closed unmerged. For thirty days after a merge, reading the base branch's commits page by page and, on later syncs, only those newer than the last it read, a commit on the base branch whose message says `This reverts commit <merge commit>`, or a merged pull request whose body says `Reverts owner/repo#N`, writes `vinaya.change.reverted` at its time. Two syncs of one run never run at once: each holds the run's lock in the `.forge-sync` folder, waits up to thirty seconds for another, and takes over a lock left for two minutes by a sync that died (a live sync marks its lock at each forge read), one waiter at a time, and removes only its own lock when it finishes. A `--run` id must have a run file's shape (letters, digits, `.`, `_` and `-`, no `..`); one shaped like a path is refused. What was written is kept in the Log folder's `.forge-sync` state, moved only when the records were written; a read that fails writes nothing and the next sync tries again. A write that fails leaves the state as it was, so the next sync writes that sync's facts again: a fact can then be written twice, never lost. A repository not shaped `owner/repo` is never read. A closed or reverted run, or a merge older than thirty days, is not read again. `vinaya stats` runs the same sync before it collects, unless given `--local`.

