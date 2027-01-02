# @attalabs/vinaya-log-sdk

## 0.55.0

### Minor Changes

- 10f5520: The Log can hold each use of the Advisor and the decision on its advice, without the words.

### Patch Changes

- 0ca030b: The Log SDK publishes `@attalabs/vinaya-log-sdk/settings-catalogue`: each Log setting with its help, valid values and default. Settings files are read as before.
- 4f37f42: Only comments changed: comments state the reason itself instead of citing a batch name, an Issue or task number or a review round.
- 1643928: A task that waits for a person says why in plain words.

## 0.54.0

### Patch Changes

- fcf9599: Records that reach the Log server late no longer show finished tasks as presumed dead.

## 0.53.2

## 0.53.1

## 0.53.0

## 0.52.0

## 0.51.0

### Minor Changes

- 5f44a4f: A call the command guard of a launched agent refuses now says what was refused and a permitted way to do the same work. The Log holds, for every agent launch of an Engine run, how many calls the guard judged and how many it refused for each reason, for each tool, with no command or path, so `vinaya findings` lists a repeated refusal with its rate. What the guard allows and refuses is unchanged.
- 49f6418: The Log can record a person's judgement of a finding, a stored proposal and a decision on it, each with its texts whole: `log.finding.judged`, `log.proposal.stored` and `log.proposal.decided`. Collecting keeps each of these records once in the statistics store, apart from every run. No command writes them yet. A Log server takes them once it runs with this version's event names.
- ab477c8: A pause now names its real cause, and a task reads as waiting on a person only when a person is asked. The Log SDK exports `pauseWords`, the words of a pause's reason without the sentence around them.
- 87d14d5: The Log records why a round was sent back: one record for each send-back, with the round and one cause from a closed list, and for a red test of the round the failing test files with how they ran alone. The findings split the rounds sent back after both approvals by that cause.
- 670bbf4: A vibe change is now followed until it is merged or closed. A vibe review hands its pull request over, so the Log gets its opening, checks, merge or close and a later revert under the task's Issue, also when no session recorded the branch.

### Patch Changes

- 7b2defa: Comments and texts name the app Vinaya Brain.
- 2ce330e: Command-line fixes for a first install: `--help` works on every command and `--version` and `-v` print the version; an unknown option is refused instead of ignored; `vinaya studio` points at `vinaya brain`. The `new` scaffolds refuse to write outside a repository. A batch that cannot start because `gh` is signed out says so instead of retrying forever. Refusals about the Principal list name the sign-in when GitHub cannot be read. Running from the home folder no longer reports a recorder failure, Node 22 no longer prints a SQLite warning, `eject` removes the folders it empties, and the published package no longer contains the build computer's folder path.
- ec62dcb: Every pause and every ruling of a run is counted. Each pause of a round now has its own id, so a second one keeps its own start, end and ruling. Runs already recorded count each pause start, with a lost end read as not recorded. A pause the run raised again is counted once in the findings, and a missing pause cause reads `unrecorded`, apart from `unknown`. Stored summaries are read again.
- de7d9fc: A coding session that shipped a vibe Issue is no longer recorded as working on it after the Issue's pull request is merged or closed. The Log sync, which a marked session now also starts from its tool calls at most once in five minutes, takes the mark off when it sees the pull request ended, wherever it was merged. Later records of the session carry no work reference until it ships another Issue.
- fca01af: A run refused for GitHub's hourly GraphQL limit now takes the reset time from the headers of a GraphQL answer that has no request left, and its pause line says that GitHub's request limit is used up and that the run goes on by itself. Mission Control shows such a task as running.
- 8e56193: A Log writer whose local-copy file has been deleted saves the record in a new file and carries on. A link, a replaced file or a resized file at its path is still refused for that one record, and the next record goes to a new file. A home directory made only of slashes no longer makes redaction shorten paths or change web addresses.
- 8a5e6d7: Following a run while it is being written no longer reports a record as lost when the record was saved in a file the read had already passed or had not listed. Each read of the local copy takes a second look for the lower-numbered records its first pass missed and hands them in the same read. A record that is in no file is still reported as a gap.
- 291536c: A log file that another command already removed is no longer reported as an error when old local-copy files are cleaned up.
- 57468db: A command's records reach the Log server again when the local copy has grown large: a send takes the newest records first. A new setting, `logs.keepUnsentDays` (30 when absent), keeps a file with an undelivered record longer than `logs.keepDays` when it is the larger of the two; with both at their defaults the local copy is still kept 90 days. Other new settings: `logs.sendSeconds`, `missionControl.quietMinutes` and `missionControl.presumedDeadMinutes`.
- 413b6af: You can now set `logs.readHeaders` with `logs.otlp` alone, without the older `logs.url`. The read credential is only ever sent to an address that the same configuration names.
  
  `vinaya findings` now lists a run as severe when the security reviewer raised a blocking finding in any of its rounds.

## 0.50.0

### Minor Changes

- d4f0fe9: Add the batch writer to the Log handle, with named records for batch and task transitions, per-task outcomes and ruling counts, and batch wall time.
- 97d7065: `log.run.paused` takes an optional `cause` and `log.run.resumed` an optional `rulingKind`, each written only when it is one of the Log's closed lists (`vinaya.pause.cause` on the pause start record and the ended span, including a pause a later process ends; `vinaya.ruling.kind` on the ended span). Findings given to `log.review.verdicts` take an optional `category`, written as `vinaya.review.finding_categories` in finding order with `unknown` for a finding that names none. The new `log.checks.judged` writes one `vinaya.tool.judged` event with the round, the tool, the checks that judged the call and, for a refused call, the refusing check and its reason.
- c8113b7: Add the vocabulary module of closed lists (pause causes, ruling kinds, review finding categories and refusal reasons per check), the verified-pause and judged-tool events with their attributes, the ruling kind and finding categories attributes and the names of the checks a check run ran. Earlier-format `paused`, `resumed` and `verdicts_read` events may carry a cause, ruling kind and finding categories, and a new `tool_judged` event converts to `vinaya.tool.judged`.
- 28f3725: Add the `pauseVerified` writer to the run subject of the Log handle, which records a verified pause cause as its own record beside the reported one, and write the names of every check a check run ran (`ranNames`) on the checks span.
- efc4e83: The Log SDK declares a public entry, `@attalabs/vinaya-log-sdk/custom`, that exports the custom-event declaration contract alone: the declaration schema, its limits and patterns, and the check of an event against its declaration. Every runtime name it exports is also exported by the root entry.
- a04cf18: The Log SDK declares seven more public entries, one for each part: `@attalabs/vinaya-log-sdk/ids`, `/writer`, `/reader`, `/narration`, `/hooks`, `/sender` and `/forge`. Each exports the names and types of its own part, and every runtime name an entry exports is also exported by the root entry, which exports the same names as before.

### Patch Changes

- 5dcac89: A batch merges past a failing commit status the code host does not require, and names that status as a warning in the line it writes for the merge step.
- 0d61624: Record every infrastructure pause and name its cause: a pause decided by the ready push or the CI read now writes its `paused` event at the run's end, and the Log's list of pause causes gains `forge-unreadable`, `ci-not-finished`, `ci-setup-failed`, `evidence-not-written` and `run-setup-failed`.
- 821bd8f: A check not-passed event can carry where the run that judged it happened, and a check run can record the forge write path as `write`. Findings count a refused pull request write apart from a failed gate.
- a3adf36: A vibe task's review run and its forge change records now carry the same qualified Issue reference (`owner/repo#N`) while the pull request stays the change, so Mission Control shows one task. The review records its title, reviewer models, start, end and exit, including a refused or failed review. Mission Control reads a qualified Issue reference for the repository stamped on the record, keeps reading bare numbers, and keeps a merged or closed task for one hour. The lockfile resolves the CLI's Log SDK dependency at the version its manifest names.

## 0.49.0

### Minor Changes

- 88d40a4: A Claude agent's input tokens now count every input token, as OpenTelemetry defines `gen_ai.usage.input_tokens`: the uncached input, the cache read and the cache creation added together, with the cache read still recorded alone beside it. Before, the Claude Code hook left the cached input out, so a Claude session's input read far smaller than a Codex session's for the same work. Codex's figures are unchanged: its input already counted its cached input. Every run a Claude Code or Codex hook writes now carries the folder its session ran in, relative to the repository root (`.` at the root), as `vinaya.work.folder`, and a run start can name the projects its task names, carried on every record as `vinaya.work.projects`.

## 0.48.0

### Minor Changes

- 6e52e9b: Add `vinaya-log hook claude-code` to record a session as one run with agent and tool spans. Agent spans include token usage from their own transcripts when available.
- 68c8ccc: Add `vinaya-log hook codex` to record a Codex session as one run with its spawned agents and their tool steps. Each agent's token usage is summed over its model requests and recorded once, when it ends.
- 30f75fa: Each finding in a round's verdicts record names the reviewer seat that raised it. `log.review.verdicts` accepts an optional `seat` per finding and writes the seats as `vinaya.review.finding_seats`, a list parallel to the finding ids with an empty string where the seat is unknown. The `verdicts_read` loop event's findings take an optional `seat`, and the round assessment fills it from the verdict's role.
- 294f992: Any coding workflow on Claude Code or Codex now reaches the Statistics answers through the hooks alone. `vinaya-log install codex` writes the project's `.codex/hooks.json` instead of a Codex plugin whose hooks Codex never loaded, and says how to trust the project and its hooks. The Codex adapter accepts the `collaboration`-prefixed multi-agent tool names, keeps an agent's model when it is resumed, and no longer loses an agent's whole token total to a failed or cancelled request; Claude Code agents carry their model, read from the transcript. Each turn's end records the branch checked out once the session has a new commit of its own, by the person's Git email, on a branch other than the default one, and the new `vinaya-log forge sync` — started by the hook in the background and by `vinaya stats` — writes the run's pull request facts from GitHub: opened, CI result and failing checks, conflicts, merge as the run's approval or close, and a later revert of the merge. Superpowers plan tasks are recognised on hosts that encrypt the dispatch text, from the task brief each agent reads, and are named from the plan's own task heading; each task run records the Superpowers version, an approved task writes the stop rule `approved`, and a verdict line written with a dash reads the same. Review verdicts written by the hooks sit under the round they were given in, so Statistics reads them per round. Two forge syncs of one run never write the same fact twice; the sync reads every page of check runs and the commit statuses, records a re-run that turns an open pull request's result the other way, refuses a run id shaped like a path, links a run only to a pull request opened from this repository that holds one of its commits, and finds a revert past the first page of the merged branch's commits. GSD phases, decimal phases included, are recorded as runs of their own, opened by the first write in the phase's folder, with rounds and verdicts read from each phase's verification and review files and the GSD version. The command line takes date strings for time fields. `vinaya stats` reads every seat's latest verdict and its findings in a round, not only the last verdicts event, and reads a finished run again when records arrive after its end and no longer counts its own command records as runs. A hook that records nothing because of an error says why on standard error, and the built `vinaya-log` binary is executable. The hooks read project, brief and manifest files only when they are regular files, without waiting.
- e5c1bd9: `vinaya init` registers the Vinaya Log hooks for Claude Code in `.claude/settings.json` and for Codex in `.codex/hooks.json`, merged beside every setting and hook already there, pinned to the Log SDK version this release depends on. `vinaya upgrade` replaces an earlier version's Log hook instead of adding a second, `vinaya doctor` warns about a missing or different Log hook by file and event, and `vinaya eject` leaves the hooks and names the files. An existing `.claude/settings.json` now gets the transcript `Stop` hook merged in rather than being left without it. The Log SDK exports the merge it uses (`mergeCommandHooks`), its read-only check (`inspectCommandHook`) and `logHookHost`, and `vinaya-log install` now replaces an earlier version of its own hook.
- 9a8f987: Add `vinaya-log install claude-code` and `vinaya-log install codex`. The first merges the hook command into the project's Claude Code settings; the second writes a local Codex plugin and registers it with Codex's plugin commands, or prints them when `codex` is not on the path. Both keep what is already there and change nothing when run again.
- 07d8faa: A pull request's opened record carries its web address. `log.change.opened` accepts an optional `link` and writes it as `vinaya.change.link` on `vinaya.change.opened`; a call with no `link` writes the event as before. The dev-review loop's `pr_opened` event takes an optional `url`, which converts to `vinaya.change.link`, and the loop passes the address `gh pr create` printed when it opened the pull request.
- e176174: The Log SDK's work block carries five more optional fields beside `ref`, `title`, `change` and `commit`: `tracker`, `url`, `group`, `milestone` and `sources`. Each is written on every record of a run once its start names it, as `work.ref` is, and is absent when no start names it; a run carried on in a later process keeps them. The earlier-format `loop_started` event accepts the same five fields, each optional, and a review-loop run fills them from the one Issue read it makes at its fresh start.
- d3341bf: Runs no longer stay open after their process stops. A halted run whose pull request is merged ends `ready`, closed ends `stopped`, and the runner reads the pull request again before sending a red or conflicting one back to the Developer. A run's end closes the pause and round it left open, a later process that carries a run on ends the pause it moved on from, and a ready end is written only by the publication. Superpowers task runs and GSD phase runs record `superpowers` and `gsd` as their process. The new `swept` handle function closes a run no runner ended from its records, marked as the sweep's with its rule; `vinaya stats --sweep [--dry-run]` and the Engine runner's task start use it to close runs whose pull request merged or closed, that a later run of the same task replaced, whose Issue closed, or that exited and stayed quiet seven days. Statistics measures a run carried over several processes over the whole run and shows which runs the sweep ended. `latestOpenStart` is exported. A span and its started event now carry one start time, so a round already ended is never read as open and ended a second time.
- 2da1350: A failed step records its exit code when the agent reports one. `log.agent.stepEnded` accepts `exitCode` and writes it as `vinaya.step.exit_code`; a step given none writes none. A run's recorder passes the exit code a Codex command reports (Claude Code's stream reports none, so its steps record none), and the terminal line's detail reads `exit 1 · <error line>`, or `exit 1` alone.
- 461828b: An edit or create step records how many lines it added and removed. `log.agent.stepStarted` accepts `linesAdded` and `linesRemoved` and writes them as `vinaya.step.lines_added` and `vinaya.step.lines_removed`; a step given neither writes neither. A run's recorder passes the counts the agent's own tool input gives, and the terminal line reads `Editing <file> +31 −9` or `Creating <file> +48`.
- 0ce8133: The Claude Code and Codex hooks recognise Superpowers' subagent-driven development and record each plan task as a run of its own, with its agents seated as implementer, task reviewer or re-reviewer, its fix rounds, and each review's verdict with findings counted by severity.
- f4af114: A vibe session's run is linked to its work and pull request and carries its workflow. The new `vinaya-log mark --work <ref> --workflow <name>` command, run inside a Claude Code or Codex session, marks the session's current run with no run id: the Claude Code session `CLAUDE_CODE_SESSION_ID` names, or the one session run the hooks hold as live in the checkout. It refuses, saying why, when none or more than one is live. Every record written after the mark carries the work reference and the new `vinaya.workflow.name` attribute (`workflowName` in the catalogue, `workflow` in `connect`'s options). Superpowers task runs carry `superpowers` in it, GSD phase runs carry `gsd`, and the forge records `vinaya-log forge sync` writes into a marked run carry its workflow too. `vinaya-log forge sync` now also links a run to the pull request holding one of its recorded commits, also when the branch was pushed under another name. A session whose start read no commit, then started again after its own commit (a resume, a compaction, a prompt sent mid-turn), now records that commit as `vinaya.change.saved`.

### Patch Changes

- d02b320: A delivered line's staged copy is removed once its delivery receipt is written, and a staged copy left beside its receipt is removed without being posted again.
- d995505: Export the span name list as `@attalabs/vinaya-log-sdk/catalogue`, so browser code can read it without loading Node modules.
- 2ea8637: Name setup steps in phase-end narration when an `other` phase records a valid step code. For example, `prepare-sources ended.` identifies the step that finished.
- 2737353: The Log records the start, tenth-of-selection milestones, the first nine failing files and the end while a native push runs its selected tests. The task follow view shows those events and uses the driver log until it discovers the records.
- 7dcc1ee: A record the Log server refuses inside a `2xx` answer is no longer marked sent: the send reports it with the server's message and posts it again on the next send.

## 0.47.1

## 0.47.0

### Minor Changes

- 15d3609: The command line depends on the Log SDK as a real package: the published `@attalabs/vinaya` lists `@attalabs/vinaya-log-sdk` at its own version, imports it by name and bundles none of its source. Every record a Log handle writes now names the package's own version, read from its `package.json`, as `vinaya.sdk.version` and as its instrumentation scope's version, where it named `0.0.0` before. The settings reader (`resolveSettings`, `repoSegment`, `defaultRuntimeDir`) and the emit argument reader (`readFields`, `EMIT_USAGE`) are now on the public entry.
  
  The `SDK_VERSION` constant is no longer exported; the version is read from the package manifest and recorded on each record. A caller that imported `SDK_VERSION` reads the same value from the `version` field of `@attalabs/vinaya-log-sdk/package.json`, which the package exports.
- 3432004: A run's local copy is now cleaned after a keep window. The Log settings accept `logs.keepDays`, a whole number of days of at least 1 (90 when absent); any other value is refused when the settings load, naming the key. When a Log handle opens with recording on, it deletes from its repository's local-copy folder every traces and logs file last written longer ago than the window, with that file's delivery state; newer files stay. `connect()` takes an optional `keepDays`, and `DEFAULT_KEEP_DAYS` and `ResolvedSettings.keepDays` are on the public entry. An unattended run keeps the default window.
- 6210af1: The Log SDK declares a second public entry, `@attalabs/vinaya-log-sdk/contract`: the stored-event contract alone — what the custom-event, redaction, schema and store contract modules export, the record check on `vinaya.*` names and the run's trace id included. Every name it exports is also exported by the root entry. It loads no Node module a Worker runtime lacks (its one Node module is `node:crypto`, which a Worker has under `nodejs_compat`), and its `workerd` condition names its source, so a Worker's bundler reads it with no build of the package. The Log server's Worker now reads the contract through this entry instead of through a path into the package's source folder.
- 00bed3b: The Log SDK checks every record against the contract again before sending it and when reading it. `checkRecordContract` is exported: a `vinaya.*` span name, event name or attribute name outside the catalogue (and not under `vinaya.earlier.`) fails. The sender sets such a line aside with a rejected receipt naming the name, and the reader reports the record as a gap of kind `contract` without handing it.
- b43cdae: A usage record keeps its tokens and says why its cost is unknown: `log.usage.recorded` takes `costUnknownReason`, a short code written as `vinaya.usage.cost_unknown_reason` beside every token figure given. A cost wins over the reason, and the existing `unknownReason` still means no figure is known and drops them all. `vinaya-log usage recorded` takes the field, and the usage line reads the tokens with the reason, or the cost and whether it is exact or estimated.

### Patch Changes

- 5abef8d: A declared custom event written through a Log handle is marked reported, whatever provenance the handle was opened with; every other record keeps the handle's provenance. A custom event the handle refuses now writes one `vinaya.command.completed` record (action `log.emit`, result `refused`, the reason as its error type, the name as target only when shaped like a declared name, never a field value) and still reaches `onError`. `vinaya-log emit` with a refused event writes that record to the run's local copy and still exits non-zero.
- 1362cbb: A Log writer now keeps at most one open local-copy file per signal: a run that alternates spans and events appends to one traces file and one logs file instead of starting a new file on every switch, and a file still rolls over at 8 MiB. The folder source follows both of a writer's growing files, so a follow polled between a span and an event hands both, each once, with no gap; a half-written last line is reported as abandoned only once the writer has a later file of the same signal. A position saved by the earlier folder source, and a local copy written in the earlier layout, still read with no record skipped or repeated.
- cefb5be: Three Log fixes. With `logs: false` in the settings, a harness process now writes no local copy at all, also when it was handed its runtime directory or runs unattended; an unattended process reads the switch from the default branch's settings, as it does its OpenTelemetry address. A Log SDK reader started at a run's beginning now expects each writer's first record to be numbered 1, the number every SDK writer gives it, so a run read from its start reports no gap; a writer whose records start at 0 is still read in full. An agent turn dispatched with review inputs records the brief, objectives, ruling and policy versions of those inputs on its records (`vinaya.input.*`), on the standalone dispatch and on the Engine runner, while the run's other records and a turn with none carry no versions.
- 86bd515: The Log SDK schema's comment on the driver's own mid-round resume event now states what the event records without naming the review that asked for it. No schema, type or behaviour changes.
- 494e719: Redact every string value again before posting a local-copy record, including large records. Shorten whole home paths within strings as well as at the start.
- ec1a558: The package README links to the Log SDK's repository spec for the full description.
- 98d6dc1: The stored-record contract module also exports the record check on `vinaya.*` names (`reservedNamesOf`, `checkReservedNames` and the `ReservedName` type) and `traceIdFor`, so the package entry exports them and a reader that loads only the contract modules — the Log server's Worker — reaches them through the same module as the store.
- abdcc4e: Sending the local copy skips what an earlier send finished at a fixed cost: one summary in the delivery folder lists the files staged to their end with their sizes, so a file at that size is neither read nor marked again, and a record whose sent receipt is listed is not opened. A missing or unreadable summary is rebuilt from the size markers. A send now stages the newest file first and posts each record as soon as it is staged, with up to eight requests in flight, before the records earlier sends left unsent.

## 0.46.0

### Minor Changes

- 7f5d028: A run's records link to it whichever process writes them: a later process carries on a started run, writes its run, round, pause and person spans whole from the start in the local copy and sends the alive event, and merged, reverted and incident link to the handle's run by default. The handle gains `change.closed` for a change closed without merging, and `person.asked` takes an optional how-to-answer text.
- 38ca5e3: Every record says what ran its run, and each agent turn its effort: `connect` takes an optional `identity` (runner, CLI, flow, process digest and settings digest) written as resource attributes, fills `os.type` and `vinaya.ci` itself, and `agent.sent` takes an optional `effort`.
- b2ccbc0: The Log SDK and the command-line package release on one version. A handle given no service version writes no `service.version` resource attribute instead of the SDK's version in its place.
- bfb01b1: `narrate` gives one plain line for every record the Log SDK writes: every span end, every catalogue event and a declared custom event. A failed agent turn now reads as a failed line, a step reads with its agent taken from the agent's started record among the records read before, and a code the wording does not know reads as its code.

### Patch Changes

- a4e75b2: `vinaya task status --follow` shows the narrative again on every runner: a run that records no steps of its own (the Engine runner today) shows each agent step from the driver log, an agent turn converted from an earlier role attempt is narrated with its seat ("The developer finished its turn." instead of "A role finished its turn."), and a run read from its local copy no longer reports a false "sequence 0 never arrived" gap, because a Log SDK writer numbers its records from 1.
- 3cd8d2c: Every text value the writer stores, including each text in a list, is at most 500 characters after redaction; a longer one is cut so that it ends with `…`. A custom event's text field over 500 characters is still refused.

## 0.1.0

### Minor Changes

- d2f4075: Release the Vinaya Log SDK for standalone use. Record workflow events with the SDK or the `vinaya-log` command, keep a local OpenTelemetry copy, send it to a collector, and read or narrate recorded activity.
