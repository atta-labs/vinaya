# @attalabs/vinaya-log-sdk

Record workflow events as OpenTelemetry traces and logs, keep a local copy, and read or send that copy from your own application or shell. The SDK and its command run without a Vinaya installation. The full description of the package (its model, every function, the local copy, sending and the rules a handle keeps) is in the [Log SDK spec](./specs/log-sdk.md).

## Install and record

Use Node.js 22.13 or later.

```sh
npm install @attalabs/vinaya-log-sdk
```

```js
import { connect } from '@attalabs/vinaya-log-sdk'

const log = connect({
  runId: 'deploy-42',
  repository: 'acme/widget',
  runtimeDir: '/var/tmp/widget-runtime',
  onError: console.error
})

try {
  log.run.started()
  log.run.ended()
} finally {
  await log.shutdown()
}
```

Pass `identity` to `connect` to say what ran the run: any of `runnerName`, `runnerVersion`, `cliVersion`, `flowId`, `flowVersion`, `processDigest` and `settingsDigest`. Each part given is written once, as a resource attribute on every record (`vinaya.runner.name`, `vinaya.runner.version`, `vinaya.cli.version`, `vinaya.flow.id`, `vinaya.flow.version`, `vinaya.process.digest`, `vinaya.settings.digest`); a part not given is not written. The SDK fills `os.type` (OpenTelemetry's value for the machine's operating system, such as `darwin`, `linux` or `windows`) and `vinaya.ci` (`true` when the `CI` environment variable is set to anything but empty or `false`; `identity.ci` overrides it) itself. `log.agent.sent` takes an optional `effort` text, written as `vinaya.agent.effort` on the agent's started event and span.

Every text value the SDK writes is at most 500 characters after redaction; a longer one is cut so that it ends with `…`, which counts within the 500. The texts of `finding.judged`, `proposal.stored` and `proposal.decided` are redacted and kept whole; a record too large for the Log server is not written and reaches `onError`. A declared custom event's text field over 500 characters is still refused.

Reuse the handle for the life of a run. Call `flush()` to flush processors during the run and `shutdown()` when finished.

## Settings

`connect()` reads `log.config.json` in `repoRoot` (the current working directory by default). If that file is absent, it reads the `logs` and `runtimeDir` keys from `vinaya.config.json` when present. Pass `destination` and `runtimeDir` directly to override those settings.

```json
{
  "runtimeDir": "/var/tmp/widget-runtime",
  "logs": {
    "folder": "/var/tmp/workflow-logs",
    "otlp": {
      "url": "https://collector.example.com",
      "headers": {}
    },
    "events": {
      "acme.deploy": { "fields": { "count": "number" } }
    }
  }
}
```

- `logs.folder` is an absolute base folder outside the repository. The SDK uses `<runtimeDir>/logs` if no eligible folder is configured. The runtime directory defaults to `~/.vinaya/runtime/<owner>-<repo>` and can be set to an absolute path.
- `logs.otlp.url` is the HTTP(S) OpenTelemetry collector base address. `logs.otlp.headers` holds collector headers. Pass these settings to `sendLocalCopy()` when delivering the local copy. The handle writes locally during recording.
- `logs.events` declares custom event names and their fields. Supply declarations inline under `destination.events` or in the config file.
- Set `"logs": false` or pass `destination: false` to turn recording off. The handle still exposes the same methods.

### Read the settings yourself

The same settings reader `connect()` and the command line use is on the public entry, so a loop that sends or follows the Log reads settings the way the SDK does:

- `LOG_SETTINGS`, from `@attalabs/vinaya-log-sdk/settings-catalogue`, declares each Log setting: its name, help, valid values and default.
- `resolveSettings({ repoRoot, repository?, vinayaHome?, passed? })` reads `log.config.json` or `vinaya.config.json` under `repoRoot`, applies the settings passed in, and returns `{ ok: true, settings, declarations }` or `{ ok: false, error }`.
- `repoSegment(repository)` returns the `<owner>-<repo>` folder name the Log folder and the local copy key by, or `unresolved` when the repository is unknown or unsafe as a folder name.
- `defaultRuntimeDir(repository, vinayaHome?)` returns the runtime directory used when none is set: `<vinayaHome>/runtime/<owner>-<repo>`, with `vinayaHome` defaulting to `~/.vinaya`.

The types `PassedSettings`, `ResolvedSettings` and `SettingsResult` describe their arguments and results.

### Read the fields of an emit command

`readFields(args, readStdin)` reads the event name and the JSON object of a `vinaya-log emit`-style command from its arguments (`<event> --json '<object>'`) or, when `--json` is absent, from standard input, and returns `{ ok: true, name, fields }` or `{ ok: false }` with a `message` when the JSON was unreadable or not an object. `EMIT_USAGE` is the usage text such a command prints when the event is missing.

### The version records carry

Every record a handle writes carries the `version` field of this package's own `package.json`, as `vinaya.sdk.version` on its resource and as its instrumentation scope's version. The version is read from the package's manifest next to the module, so it is the same from the source and from the built package, and never a constant written into the code. The command-line package `@attalabs/vinaya` depends on this package at the same version.

## Record by subject

| Subject | Methods |
| --- | --- |
| Run | `started`, `ended`, `alive`, `stageChanged`, `paused`, `resumed`, `cancelled`, `retried`, `stopRuleMet`, `exited` |
| Round and phase | `round.started`, `round.ended`, `phase.ended` |
| Agent and usage | `agent.sent`, `agent.stepStarted`, `agent.stepEnded`, `agent.returned`, `agent.failed`, `agent.confidenceStated`, `usage.recorded` |
| Review and checks | `review.verdicts`, `review.findingsCompared`, `checks.ran`, `checks.notPassed`, `checks.read`, `checks.judged`, `checks.local`, `checks.ci`, `checks.rerun` |
| Change | `saved`, `pushed`, `opened`, `conflicted`, `recovered`, `merged`, `reverted`, `incident`, `closed` |
| Person | `asked`, `answered` |
| Forge, action and command | `forge.validated`, `forge.refused`, `forge.written`, `action.verified`, `command.completed` |
| Findings | `finding.judged`, `proposal.stored`, `proposal.decided`; each returns the event id of the record it wrote |
| Advisor | `advice.asked`, `advice.notAsked`, `advice.answered`, `advice.checked`, `advice.decided`: each use of the Advisor and the decision on its advice, never the words |
| Custom | `custom.recorded(name, fields)` |

### A run across processes

A run's records link to it whichever process writes them. When `run.started` finds that another process already wrote the run's `vinaya.run.started` to the run's local copy, the handle writes no second start: it carries on that run. Its records nest under the same run span, it takes up the open round and the last stage from the copy, and it sends `run.alive` after two minutes with no record until `run.ended` or `shutdown`. `run.ended`, `round.ended`, `run.resumed` and `person.answered` called in a process that did not start the span write it once, whole, from the start time you give or else from the span's started event in the copy (`vinaya.run.started`, `vinaya.round.started`, `vinaya.pause.started`, `vinaya.person.asked`), with that event's start attributes. With neither, the call reports through `onError` and writes nothing. `vinaya-log` follows the same lookup rule for its span-end subcommands.

`change.merged`, `change.reverted`, `change.incident` and `change.closed` (a change closed without merging) link to the handle's own run unless you pass a `runId`. `person.asked` takes an optional `howToAnswer` short text, such as the command to run; it is redacted, cut to 500 characters and written as `vinaya.person.how_to_answer` on the asked event and on the whole person span.

Use the package's TypeScript declarations for each method's payload. Call `log.writeSpan()` when you already have a span's start and end times. The package also exports the event catalogue, schema, custom-event validation, ID, redaction, stored-line and earlier-event conversion helpers.

## Local copy and delivery

The SDK writes under `<base folder>/<owner>-<repo>`, using `unresolved` when it has no usable repository name. Each run and writer has numbered segments named `<run>~<writer>~<index>.traces.jsonl` or `<run>~<writer>~<index>.logs.jsonl`. Each line contains an OTLP JSON document.

```js
import { sendLocalCopy } from '@attalabs/vinaya-log-sdk'

const report = await sendLocalCopy({
  folder: '/var/tmp/widget-runtime/logs',
  repository: 'acme/widget',
  url: 'https://collector.example.com'
})
console.log(report.sent, report.setAside, report.failures)
```

Supply the base folder and the same repository name used for recording. The sender posts to the collector's `/v1/traces` and `/v1/logs` endpoints and uses `.otlp-delivery` in the repository's local Log folder to track delivery. Call it again to pick up new data or retry delivery failures. Pass `headers` to authenticate to the collector. A line holding a record that fails the Log's contract (a `vinaya.*` span name, event name or attribute name outside the catalogue) is never posted: it is set aside with a rejected receipt naming the first failing name, listed in `report.setAside`, and not posted by a later send. A line that is valid JSON but holds no OTLP record is posted as before.

## Read, follow and narrate

```js
import { createFolderSource, createReader, narrate } from '@attalabs/vinaya-log-sdk'

const reader = createReader(createFolderSource({
  folder: '/var/tmp/widget-runtime/logs/acme-widget',
  runId: 'deploy-42'
}))
const { records, gaps } = await reader.readAll()
for (const record of records) {
  const line = narrate(record)
  if (line) console.log(line.text)
}
if (gaps.length) console.warn(gaps)
```

A folder source takes the repository's Log folder. To read from another system, use `createOtlpSource({ name, supply })`, where `supply(cursor)` returns OTLP JSON documents and the next cursor. Readers expose `pull()` for incremental reads, `readAll()` for a snapshot, and `follow({ signal })` as an async iterator. Save the returned `position` to resume later, and abort the signal to stop following. `narrate(record, seatNames, earlierRecords)` produces one human-readable narration line (a kind and a sentence) when it recognizes the record, and `null` otherwise; it never throws. It narrates every record type the SDK writes: the span ends (`invoke_workflow`, `vinaya.round`, `vinaya.phase`, `invoke_agent`, `execute_tool`, `vinaya.checks`, `vinaya.person`, `vinaya.pause`, with or without their filled-in part), every catalogue event, and a declared custom event. A step's agent is read from the `vinaya.agent.started` record among `earlierRecords` that has the step's parent span id; without one the step reads as "a role". A why, decision, stop rule, exit kind or result the wording does not know reads as its code. Content attributes are never narrated. A record that fails the Log's contract (see `checkRecordContract`) is never handed: it is reported in `gaps` as kind `contract`, with its place, its writer and the first failing name, and the records around it are still handed.

## Command line

Run these from the repository or directory containing your Log config. The command discovers the Git root and repository from the checkout when available. Set `VINAYA_REPO=acme/widget` to supply the repository name explicitly.

```sh
npx vinaya-log run started --run deploy-42 --json '{}'
npx vinaya-log emit acme.deploy --run deploy-42 --json '{"count":1}'
npx vinaya-log run ended --run deploy-42 --json '{}'
npx vinaya-log follow --run deploy-42
```

Built-in recording commands use a subject and a kebab-case method, such as `agent step-started`. Pass fields through `--json` or pipe a JSON object to standard input. `emit` records a declared custom event, such as `acme.deploy` in the config above. Use `follow --task <ref>` to follow a work reference, or `follow` on its own to follow the whole local folder. Press Ctrl+C to stop.

Run `vinaya-log install claude-code` in a project to add `vinaya-log hook claude-code` to its `.claude/settings.json` for every event below, keeping every other setting and hook; run `vinaya-log install codex` to add `vinaya-log hook codex` to the project's `.codex/hooks.json` the same way. Codex runs project hooks only in a trusted project once you trust the hooks (accept the trust prompt when starting `codex` there, then `/hooks`); the command prints this and changes no Codex setting. Each command says what it wrote, running it again changes nothing, and it refuses a settings file it cannot read as JSON, naming the file.

To register by hand instead, register `vinaya-log hook claude-code` as a Claude Code command hook for `SessionStart`, `SessionEnd`, `SubagentStart`, `SubagentStop`, `PreToolUse`, `PostToolUse`, `PostToolUseFailure`, and `Stop`. It reads one hook payload from standard input and joins the session's run automatically. The run contains the main conversation, subagents and their tool steps, with token usage from each agent's transcript. The command exits successfully without printing to standard output. More configuration and retention details are in the [Log SDK spec](https://github.com/atta-labs/vinaya/blob/main/packages/log-sdk/specs/log-sdk.md#8-claude-code-command-hooks).

Each turn's end records the branch checked out once the session has committed work of its own. `vinaya-log forge sync` (started by the hook in the background, and by `vinaya stats`) then reads with `gh` the pull request of that branch, or, when the branch was pushed under another name, the pull request GitHub associates with one of the run's recorded commits (from this repository, never a fork), and writes its facts into the run, stamped with the task's Issue (`owner/repo#N`) when the run is a vibe task (from its mark or its `task/issue-<n>` branch; an ambiguous one writes nothing) and with the pull request otherwise, the pull request staying the change: opened, CI green or red with the failing checks, conflicts, merge (the run's approval) or close, and a later revert of the merge. A vibe change is followed until it is merged or closed: `vinaya vibe review` hands its pull request over (`followPullRequest`), so its merge or close is written under the task's Issue also when no session recorded the branch and the review's own records are gone. Both hooks also recognise Superpowers plan tasks and GSD phases and record each as a run of its own with rounds and verdicts, every record carrying `superpowers` or `gsd` as `vinaya.workflow.name`. See the [Log SDK spec](https://github.com/atta-labs/vinaya/blob/main/packages/log-sdk/specs/log-sdk.md#10-the-pull-request-a-run-worked-in).

Register `vinaya-log hook codex` as a Codex command hook for `SessionStart`, `UserPromptSubmit`, `SubagentStart`, `SubagentStop`, `PreToolUse`, `PostToolUse`, `PostModelRequest`, and `Stop`. The run contains the main thread, the agents Codex spawns and their tool steps, with each agent's token usage summed over its model requests and recorded when it ends. The command exits successfully without printing to standard output. See the [Log SDK spec](https://github.com/atta-labs/vinaya/blob/main/packages/log-sdk/specs/log-sdk.md#9-codex-command-hooks).

To tie a session to the work it is for, run `vinaya-log mark --work <ref> --workflow <name>` inside the Claude Code or Codex session, as one of its shell commands (for example `vinaya-log mark --work acme/widget#12 --workflow vibe`). It marks the session's current run, with no run id: the Claude Code session `CLAUDE_CODE_SESSION_ID` names, or else the one session run the hooks hold as live in this checkout (a Codex session sets no session id variable). Every record the hooks write after the mark carries the work reference as `vinaya.work.ref` and the workflow as `vinaya.workflow.name`, until the session is marked with other work; a `vibe` mark on an Issue of this repository also ends once that Issue's pull request is merged or closed. When no session run is live in the checkout, or more than one is, the command refuses and says why. See the [Log SDK spec](https://github.com/atta-labs/vinaya/blob/main/packages/log-sdk/specs/log-sdk.md#8-claude-code-command-hooks).
