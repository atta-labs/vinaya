import { describe, expect, it } from 'bun:test'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

/**
 * The sink's callers, checked against the real source tree — a passing
 * assertion here is a fact about the tree, not a belief about it.
 *
 *  - No file other than `harness/kernel/log/log-sink.ts` appends to the outbox,
 *    and the few that touch the outbox root for another purpose are named in
 *    an allowlist with the category of write they perform: truncating what
 *    the webhook drain delivered (`OUTBOX_TRUNCATE_ALLOWLIST`), writing a held
 *    verdict or pause state beside the log file (`OUTBOX_HELD_VERDICT_ALLOWLIST`),
 *    appending a batch (`OUTBOX_APPEND_ALLOWLIST`), and the files that only
 *    mention the outbox in prose or write somewhere else
 *    (`OUTBOX_RESUME_RECORD_ALLOWLIST`, `OUTBOX_PROSE_MENTION_ALLOWLIST`).
 *  - No file outside `CALLER_ALLOWLIST` imports the sink. Callers that only
 *    read the outbox path, or resolve the destination, are on it too; being
 *    on it says a file may import the sink, not which events it may emit.
 *  - Every `kind`/`event` pair the schema declares has a producer boundary
 *    that really emits it (`PRODUCER_BOUNDARIES`), or is named in
 *    `LOG_COVERAGE_EXEMPTIONS`.
 *  - Each subject the harness writes through the run's Log handle has one row
 *    in `SUBJECT_OWNERS`: the file or few files that write it. A file that
 *    writes a subject outside its row fails, and so does a row naming a file
 *    that no longer writes it. `FAMILY_OWNERS` lists only the files that still
 *    build earlier-format events as data for the sink to route to the handle;
 *    the harness writes no earlier-format line for them
 *    (`harness/kernel/tests/architecture.test.ts` refuses a source that imports
 *    the earlier-format writer).
 */

const REPO_ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..', '..', '..', '..', '..', '..')
const SINK_PATH = 'harness/kernel/log/log-sink.ts'
const DISPATCH_PATH = 'harness/processes/vinaya-strict/loops/dev-review/dispatch/dispatch.ts'
const DEV_REVIEW_LOOP_CANCEL_PATH = 'harness/processes/vinaya-strict/loops/dev-review/driver/cancel.ts'
const DEV_REVIEW_LOOP_DRIVER_LIFECYCLE_PATH =
  'harness/processes/vinaya-strict/loops/dev-review/driver/driver-lifecycle.ts'
const DEV_REVIEW_LOOP_REVIEWER_DISPATCH_PATH =
  'harness/processes/vinaya-strict/loops/dev-review/driver/reviewer-dispatch.ts'
const DEV_REVIEW_LOOP_PUBLICATION_PATH = 'harness/processes/vinaya-strict/loops/dev-review/driver/publication.ts'
const DEV_REVIEW_BATCH_CONTROLLER_PATH =
  'harness/processes/vinaya-strict/loops/dev-review/run-control/batch-controller.ts'
const DEV_REVIEW_MERGE_WAIT_NOTICE_PATH =
  'harness/processes/vinaya-strict/loops/dev-review/run-control/merge-wait-notice.ts'
const DEV_REVIEW_LOOP_PAUSE_RESUME_PATH = 'harness/processes/vinaya-strict/loops/dev-review/driver/pause-resume.ts'
const DEV_REVIEW_LOOP_JOURNAL_HISTORY_PATH =
  'harness/processes/vinaya-strict/loops/dev-review/driver/journal-history.ts'
const LOG_SYNC_FOLDER_SOURCE_PATH = 'harness/kernel/log/client/log-sync-folder-source.ts'
const TASK_TOOLS_RESUME_PATH = 'harness/processes/vinaya-strict/loops/dev-review/run-control/resume.ts'
const TASK_TOOLS_CANCEL_PATH = 'harness/processes/vinaya-strict/loops/dev-review/run-control/cancel.ts'
const RUNNER_PATH = 'harness/kernel/gates/checks/runner.ts'
const START_REFUSAL_PATH = 'harness/processes/vinaya-strict/loops/dev-review/run-control/start-refusal.ts'
const VIBE_RECORD_PATH = 'harness/processes/vinaya-strict/loops/dev-review/run-control/vibe-record.ts'
const FLOW_V2_EVENTS_PATH = 'harness/processes/vinaya-strict/loops/dev-review/flow-v2-events.ts'
/**
 * The webhook destination is the sink's own delivery mechanism for a
 * `logs.url` server destination, not a second kind of caller: it reads the
 * same outbox, re-validates and re-redacts the same way, and truncates exactly
 * the lines the endpoint confirmed with a 2xx.
 */
const LOG_WEBHOOK_DRAIN_LIB_PATH = 'harness/kernel/log/client/log-webhook-drain.ts'
const EFFECTS_PATH = 'harness/kernel/effects/effects.ts'
const BROKER_PATH = 'harness/kernel/tools/host/broker.ts'
const SCHEMA_PATH = 'packages/log-sdk/src/contract/schema.ts'
const ASSESS_ROUND_PATH = 'harness/processes/vinaya-strict/tools/dev-review-policy/assess-round.ts'
const FUTURE_CALLER_ALLOWLIST = new Set<string>([])
/**
 * `vinaya doctor` reports whether the configured destination actually works
 * (`harness/kernel/log/log.md` § `vinaya doctor` reports whether the destination
 * works), which means resolving the destination the way the sink itself does
 * rather than reading `logs` a second time — including bounding the
 * trust-anchor read with the sink's own deadline, so the two degrade alike
 * instead of doctor reporting an anchored destination the sink abandoned.
 * What it imports is the PURE decision function, BOTH of the sink's deadlines
 * (the per-event one and the longer once-per-process destination-read one it
 * bounds the anchor read by), the pure `describeFolderFallback` renderer so its
 * `[logs]` finding names a folder fallback in the sink's own words, the pure
 * `logsCredentialMissing` check so it reads the server's schema digest only
 * when this host holds the read credential, and a type — never `log()`, and never a sink instance: doctor produces no event, it
 * only asks where one would go. That narrower claim is asserted below rather
 * than assumed, so this entry cannot quietly widen into a second producer.
 */
const DOCTOR_PATH = 'apps/cli/src/commands/doctor.ts'
/**
 * `vinaya log send` delivers a repository's locally-held events to the
 * configured server, once. Like `DOCTOR_PATH` it is NOT a producer — it calls
 * no `log()` and builds no sink — it imports the sink's pure destination
 * resolution and outbox-path helpers plus the drain, to move a folder's events
 * into the retry queue and deliver every queue the SAME way a live event does.
 * It performs no raw outbox write of its own: every write goes through the
 * sink's own `appendHardenedLine`, so it never appears on the outbox-write
 * check below.
 */
const LOG_SEND_PATH = 'harness/processes/vinaya-strict/integration/bin/log-send.ts'
/**
 * `vinaya log selftest` proves delivery end to end. Like `DOCTOR_PATH`
 * and `LOG_SEND_PATH` it is NOT a producer — it calls no `log()` and builds no
 * sink. It imports the sink's own unattended destination resolution
 * (`resolveUnattendedLogDestination`/`resolveUnattendedServerSetting`, so the
 * self-test resolves exactly as the loop does), the `logsCredentialMissing`
 * predicate, the `ResolvedLogDestination` type and `describeFolderFallback`,
 * and sends its one marked event through the server's ingest contract
 * directly. Same "imports the sink's pure helpers, never `log()`" shape.
 */
const LOG_SELFTEST_PATH = 'harness/processes/vinaya-strict/integration/bin/log-selftest.ts'
/**
 * The writer of a consumer's own declared events: it checks one event
 * against `logs.events` and writes through the run's Log handle — a
 * `log.custom.recorded` record, or the `log.command.completed` refusal
 * naming why none was written. It never touches the outbox path itself, so
 * it joins `CALLER_ALLOWLIST` alone.
 */
const LOG_CUSTOM_PATH = 'harness/kernel/log/client/log-custom.ts'
/**
 * `vinaya log emit <event>` is `LOG_CUSTOM_PATH`'s
 * `emitCustomEvent` for a caller that is not Vinaya code at all — a script, a
 * CI step, another agent runtime. Like `LOG_SEND_PATH` and `LOG_SELFTEST_PATH`
 * it is NOT a producer of its own: the one record any invocation writes
 * is written inside `emitCustomEvent`, already allowlisted above, and the run
 * recorder's drain sends the local copy. It separately resolves the destination it just recorded toward, the
 * SAME way a live event does, importing the sink's pure `resolveLogDestinationFrom`,
 * `withDeadline`, `LOG_DESTINATION_ANCHOR_DEADLINE_MS` and the
 * `ResolvedLogDestination` type, and drains through the run recorder to wait
 * for its own write to land before the process exits. Same "imports the sink's pure helpers,
 * never `log()` directly" shape as `LOG_SEND_PATH`/`LOG_SELFTEST_PATH`.
 */
const LOG_EMIT_PATH = 'harness/processes/vinaya-strict/integration/bin/log-emit.ts'
/**
 * The CLI's one `cli_command` event at process exit: the entry script registers
 * the handler (and hands it `logSync`), and `cli-operation-log.ts` builds the
 * event, importing only the sink's types. Neither touches the outbox path
 * itself, so both join `CALLER_ALLOWLIST` alone.
 */
const CLI_ENTRY_PATH = 'apps/cli/src/index.ts'
const CLI_OPERATION_LOG_PATH = 'harness/kernel/log/client/cli-operation-log.ts'
/**
 * `vinaya sync` fills the local cache from this
 * repository's configured destination. Like `DOCTOR_PATH`, `LOG_SEND_PATH`
 * and `LOG_SELFTEST_PATH` it is NOT a producer — it calls no `log()` and
 * builds no sink. It imports the sink's pure `resolveLogDestinationFrom`
 * (the SAME attended/unattended decision `LOG_SEND_PATH` uses, never
 * forced), `logsCredentialMissing`, `withDeadline` and its
 * `LOG_DESTINATION_ANCHOR_DEADLINE_MS` bound, and the `ResolvedLogDestination`
 * type, to resolve where to read from — never where to write to.
 */
const LOG_SYNC_PATH = 'harness/kernel/log/client/log-sync.ts'
/**
 * The process's sink factory builds every sink the product uses
 * (`createLogSink`, with the process's branch reader) and installs the
 * default one's factory; the branch reader beside it imports only the sink's
 * lookup deadline. Neither calls `log()` nor touches the outbox path.
 */
const LOG_SINK_FACTORY_PATH = 'harness/processes/vinaya-strict/integration/log/log-sink-factory.ts'
const LOG_BRANCH_ISSUE_PATH = 'harness/processes/vinaya-strict/integration/log/branch-issue.ts'
/**
 * The task tools server serves several tasks from the main checkout, so its
 * start imports the sink's `setBranchIssueFallback` and turns the
 * branch-derived Issue fallback off. It calls no `log()`, builds no sink and
 * never touches the outbox path.
 */
const TASK_TOOLS_SERVER_PATH = 'harness/processes/vinaya-strict/integration/server.ts'
// Batch events use the SDK writer. The sink only supplies the trusted destination.
const BATCH_RUN_PATH = 'harness/processes/vinaya-strict/loops/dev-review/run-control/batch-run.ts'
/** Exactly what `DOCTOR_PATH` is allowed to take from the sink module (sorted). */
const DOCTOR_SINK_IMPORTS = [
  'FolderFallbackRecord',
  'LOG_CONTEXT_LOOKUP_DEADLINE_MS',
  'LOG_DESTINATION_ANCHOR_DEADLINE_MS',
  'ResolvedLogDestination',
  'describeFolderFallback',
  'logsCredentialMissing',
  'readFolderFallbackState',
  'resolveLogDestinationFrom',
  'withDeadline'
]
const CALLER_ALLOWLIST = new Set([
  ...FUTURE_CALLER_ALLOWLIST,
  BATCH_RUN_PATH,
  LOG_WEBHOOK_DRAIN_LIB_PATH,
  DISPATCH_PATH,
  DEV_REVIEW_LOOP_CANCEL_PATH,
  DEV_REVIEW_LOOP_PAUSE_RESUME_PATH,
  DEV_REVIEW_LOOP_JOURNAL_HISTORY_PATH,
  LOG_SYNC_FOLDER_SOURCE_PATH,
  TASK_TOOLS_RESUME_PATH,
  TASK_TOOLS_CANCEL_PATH,
  RUNNER_PATH,
  EFFECTS_PATH,
  BROKER_PATH,
  DOCTOR_PATH,
  LOG_SEND_PATH,
  LOG_SELFTEST_PATH,
  LOG_CUSTOM_PATH,
  LOG_EMIT_PATH,
  CLI_ENTRY_PATH,
  'harness/processes/vinaya-strict/gates/ring2-audits/audit.ts',
  CLI_OPERATION_LOG_PATH,
  LOG_SYNC_PATH,
  LOG_SINK_FACTORY_PATH,
  LOG_BRANCH_ISSUE_PATH,
  TASK_TOOLS_SERVER_PATH
])
const OUTBOX_TRUNCATE_ALLOWLIST = new Set([LOG_WEBHOOK_DRAIN_LIB_PATH])
const OUTBOX_HELD_VERDICT_ALLOWLIST = new Set([
  DEV_REVIEW_LOOP_CANCEL_PATH,
  DEV_REVIEW_LOOP_REVIEWER_DISPATCH_PATH,
  DEV_REVIEW_LOOP_PUBLICATION_PATH,
  DEV_REVIEW_LOOP_PAUSE_RESUME_PATH
])
const OUTBOX_APPEND_ALLOWLIST = new Set<string>([])
/**
 * `dispatch.ts` durably records a run's vendor resume identifier under
 * `~/.vinaya/dispatch-resume/`, so an operator can answer a stopped agent with
 * `--resume <id>` instead of losing the session. That is a SIBLING of the
 * outbox under the same machine-local home, never the outbox itself — this
 * file names the outbox in prose because it polls it for its own log lines,
 * and the check below matches a file that merely mentions `outbox` and
 * separately calls a write. It cannot tell where the write points, so the
 * exemption is stated here rather than the check silently widened.
 *
 * `resume.ts` durably claims one request per escalation under
 * `~/.vinaya/task-resume/` — the identical sibling-of-the-outbox shape, named
 * in prose only because it reads the outbox root to derive the pause's own
 * control-store path, never to write there.
 */
const OUTBOX_RESUME_RECORD_ALLOWLIST = new Set([DISPATCH_PATH, TASK_TOOLS_RESUME_PATH])
const CONFIG_PATH = 'harness/processes/vinaya-strict/integration/config/compose.ts'
const WORKER_BOUNDARY_PATH = 'harness/kernel/isolation/worker-boundary.ts'
/**
 * `worker-boundary.ts` names `outboxPathFor`'s own file in prose (the exact
 * literal path `dispatch.ts` grants a confined dispatch — see
 * `writableFiles`'s own doc comment), and separately calls `writeFileSync` to
 * write its OWN generated Seatbelt profile to a scratch temp dir, never to
 * the outbox itself. Same shape as `OUTBOX_RESUME_RECORD_ALLOWLIST`, above.
 */
const RUN_PATHS_PATH = 'harness/kernel/run-paths.ts'
const LOOP_LOG_PATH = 'harness/kernel/log/client/loop-log.ts'
/**
 * Every run file lives in one configured directory; the telemetry outbox stays
 * where it was. Both files below name the outbox in prose precisely to record
 * that they do NOT write there:
 *
 *   - `run-paths.ts` writes nothing at all — it is a pure path module. Its
 *     only match on this check's own write-call list is the word
 *     `writeFileSync` inside a doc comment explaining why the repo resolver
 *     is synchronous.
 *   - `loop-log.ts` really does `openSync`, but onto the task's own
 *     `output/driver.log`; its single mention of the outbox is the sentence
 *     saying the driver log deliberately lives nowhere near it.
 *
 * `log-sync-folder-source.ts` also really does call `openSync`, but always
 * `O_RDONLY`, to read a stream's own live or rotated file — never to append or
 * truncate the outbox path itself.
 *
 * Same shape as `OUTBOX_RESUME_RECORD_ALLOWLIST` and the entries above: the
 * check cannot tell where a write points, so the exemption is stated here
 * rather than the check silently widened.
 */
const OUTBOX_PROSE_MENTION_ALLOWLIST = new Set([
  CONFIG_PATH,
  WORKER_BOUNDARY_PATH,
  RUN_PATHS_PATH,
  LOOP_LOG_PATH,
  LOG_SYNC_FOLDER_SOURCE_PATH,
  // Conformance test support that moved under the scanned process folders: each reads a run's outbox, never writes it.
  'harness/processes/vinaya-strict/integration/conformance/unit/adapter-contract.ts',
  'harness/processes/vinaya-strict/integration/conformance/live-matrix/live-smoke.ts'
])

function sourceFiles(dir: string, prefix: string): [string, string][] {
  const out: [string, string][] = []
  if (!existsSync(dir)) return out
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const rel = prefix === '' ? entry.name : `${prefix}/${entry.name}`
    const abs = join(dir, entry.name)
    if (entry.isSymbolicLink()) continue
    if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === '.turbo') continue
    if (entry.isDirectory()) {
      out.push(...sourceFiles(abs, rel))
      continue
    }
    if (!/\.tsx?$/.test(entry.name) || /\.test\.tsx?$/.test(entry.name)) continue
    out.push([rel, abs])
  }
  return out
}

/** The standalone driver's own source, moved out of `apps/cli/src` into the process. */
const STANDALONE_DRIVER_SRC = 'harness/processes/vinaya-strict/loops/dev-review/driver'

/** The run control, dispatch, task-contract, emitter and artifact source, moved out of `apps/cli/src` into the process. */
const MOVED_SRC_FOLDERS = [
  'tools',
  'artifacts',
  'integration',
  'executing/developer',
  'executing/code-reviewer',
  'retrospecting/archivist',
  'loops/dev-review/run-control',
  'loops/dev-review/dispatch',
  'loops/dev-review/actions'
].map((folder) => `harness/processes/vinaya-strict/${folder}`)
/** The verification library, moved out of `apps/cli/src/lib/` whole. */
const VERIFICATION_LIBRARY = 'packages/test-selection'
const MOVED_SRC_FILES = ['loops/dev-review/flow-v2-events.ts', 'loops/dev-review/review-gate-input.ts'].map(
  (file) => `harness/processes/vinaya-strict/${file}`
)

/** The source that moved out of `apps/cli/src` and the process package's source into the kernel, so these scans read it where it now lives. */
const MOVED_KERNEL_FILES = [
  'harness/kernel/adapters/agents/agent-stream.ts',
  'harness/kernel/adapters/agents/agent-vendors.ts',
  'harness/kernel/adapters/agents/claude-code/claude-code-transcript.ts',
  'harness/kernel/adapters/agents/claude-code/metering-io-guard.ts',
  'harness/kernel/adapters/agents/codex/loop-narration-codex.ts',
  'harness/kernel/adapters/code-host/github/forge-read.ts',
  'harness/kernel/adapters/code-host/github/forge-snapshot.ts',
  'harness/kernel/adapters/code-host/github/gh-path.ts',
  'harness/kernel/adapters/code-host/github/gh.ts',
  'harness/kernel/adapters/code-host/github/github-rate-limit.ts',
  'harness/kernel/adapters/code-host/github/github-token.ts',
  'harness/kernel/adapters/code-host/github/resolve-repo.ts',
  'harness/kernel/adapters/code-host/github/strip-code.ts',
  'harness/kernel/adapters/tracker/github-issues/issue-assignment.ts',
  'harness/kernel/config/loader/roles/contract.ts',
  'harness/kernel/config/loader/roles/resolver.ts',
  'harness/kernel/conformance/unit/process-registry.ts',
  'harness/kernel/conformance/unit/test-temp.ts',
  'harness/kernel/connectors/checkpoint/control-store/index.ts',
  'harness/kernel/connectors/checkpoint/control-store/local.ts',
  'harness/kernel/connectors/checkpoint/control-store/migration.ts',
  'harness/kernel/connectors/checkpoint/control-store/outcomes.ts',
  'harness/kernel/connectors/checkpoint/control-store/records.ts',
  'harness/kernel/connectors/git/detect.ts',
  'harness/kernel/connectors/git/diff-evidence.ts',
  'harness/kernel/connectors/git/numstat.ts',
  'harness/kernel/connectors/git/patch-id.ts',
  'harness/kernel/connectors/git/remote-base.ts',
  'harness/kernel/gates/checks/anchored-region.ts',
  'harness/kernel/gates/checks/contract.ts',
  'harness/kernel/gates/checks/entry-point.ts',
  'harness/kernel/gates/checks/env-lint.ts',
  'harness/kernel/gates/checks/github-crossing-files.ts',
  'harness/kernel/gates/checks/markdown-table.ts',
  'harness/kernel/gates/checks/resolver.ts',
  'harness/kernel/gates/checks/runner.ts',
  'harness/kernel/gates/checks/scan-context.ts',
  'harness/kernel/gates/checks/workspace-escape.ts',
  'harness/kernel/gates/enforcement-controls.ts',
  'harness/kernel/gates/local-gate-control.ts',
  'harness/kernel/gates/ops.ts',
  'harness/kernel/gates/ring0-hooks/init-hook-paths.ts',
  'harness/kernel/gates/ring0-hooks/pre-commit/main-branch-refusal.ts',
  'harness/kernel/gates/ring0-hooks/pre-push/cli-spawn-tests.ts',
  'harness/kernel/gates/ring0-hooks/pre-push/dead-branch-push-guard.ts',
  'harness/kernel/gates/ring0-hooks/pre-push/pre-push-changed-files.ts',
  'harness/kernel/gates/ring0-hooks/pre-push/pre-push-failed-tests.ts',
  'harness/kernel/gates/ring0-hooks/pre-push/pre-push-mode-logic.ts',
  'harness/kernel/gates/ring0-hooks/pre-push/pre-push-mode.ts',
  'harness/kernel/gates/ring0-hooks/pre-push/pre-push-record-tests.ts',
  'harness/kernel/gates/ring0-hooks/pre-push/pre-push-test-runner.ts',
  'harness/kernel/gates/ring1-ci/workflows/managed-workflow-paths.ts',
  'harness/kernel/gates/ring2-audits/dead-branch-push-audit.ts',
  'harness/kernel/gates/ring2-audits/direct-main-push.ts',
  'harness/kernel/gates/ring2-audits/ensure-label.ts',
  'harness/kernel/tools/catalog/task-tools.ts',
  'harness/kernel/tools/host/dev-tools.ts',
  'harness/processes/vinaya-strict/checks/registry.ts',
  'harness/processes/vinaya-strict/gates/ring2-audits/audit.ts',
  'harness/kernel/adapters/agents/agent-line.ts',
  'harness/kernel/adapters/agents/claude-code/loop-narration-claude.ts',
  'harness/kernel/adapters/agents/claude-code/sandbox.ts',
  'harness/kernel/adapters/agents/codex/sandbox.ts',
  'harness/kernel/adapters/agents/own-config-paths.ts',
  'harness/kernel/adapters/agents/sandbox-probe.ts',
  'harness/kernel/effects/effects.ts',
  'harness/kernel/effects/envelope.ts',
  'harness/kernel/isolation/worker-boundary.ts',
  'harness/kernel/log/client/cli-operation-log.ts',
  'harness/kernel/log/client/log-cache-sqlite.ts',
  'harness/kernel/log/client/log-custom.ts',
  'harness/kernel/log/client/log-schema-digest.ts',
  'harness/kernel/log/client/log-sync-folder-source.ts',
  'harness/kernel/log/client/log-sync-server-source.ts',
  'harness/kernel/log/client/log-sync.ts',
  'harness/kernel/log/client/log-webhook-drain.ts',
  'harness/kernel/log/client/loop-log.ts',
  'harness/kernel/log/client/narration.ts',
  'harness/kernel/log/client/schema-digest.ts',
  'harness/kernel/log/custom.ts',
  'harness/kernel/log/envelope.ts',
  'harness/kernel/log/fixtures/executions.ts',
  'harness/kernel/log/fixtures/fact-sheets.ts',
  'harness/kernel/log/fixtures/generator.ts',
  'harness/kernel/log/log-sink.ts',
  'harness/kernel/log/redact.ts',
  'harness/kernel/log/schema.ts',
  'harness/kernel/log/store.ts',
  'harness/kernel/log/sync/cache-contract.ts',
  'harness/kernel/log/sync/contracts.ts',
  'harness/kernel/log/sync/engine.ts',
  'harness/kernel/log/sync/measured.ts',
  'harness/kernel/log/sync/memory-cache.ts',
  'harness/kernel/log/sync/normalize.ts',
  'harness/kernel/log/sync/row.ts',
  'harness/kernel/run-paths.ts',
  'harness/kernel/source-manifest.ts',
  'harness/kernel/telemetry/questions/catches.ts',
  'harness/kernel/telemetry/questions/checks.ts',
  'harness/kernel/telemetry/questions/common.ts',
  'harness/kernel/telemetry/questions/completion.ts',
  'harness/kernel/telemetry/questions/convergence.ts',
  'harness/kernel/telemetry/questions/determinism.ts',
  'harness/kernel/telemetry/questions/index.ts',
  'harness/kernel/telemetry/questions/judgment.ts',
  'harness/kernel/telemetry/questions/labels.ts',
  'harness/kernel/telemetry/questions/time.ts',
  'harness/kernel/telemetry/questions/usage.ts',
  'harness/kernel/tools/dev-tools-names.ts',
  'harness/kernel/tools/dev-tools-registration.ts',
  'harness/kernel/tools/dev-tools-server.ts',
  'harness/kernel/tools/fetch-documentation.ts',
  'harness/kernel/tools/host/broker.ts',
  'harness/kernel/tools/host/dev-tools-bridge.ts',
  'harness/kernel/tools/host/dev-tools-host.ts',
  'harness/kernel/tools/host/router.ts',
  'harness/kernel/tools/mcp-protocol.ts',
  'harness/kernel/tools/read-source.ts',
  'harness/kernel/tools/role-grants.ts',
  'harness/kernel/tools/source-provider.ts',
  'harness/kernel/tools/tool-catalog.ts'
]

/** Every non-test `.ts`/`.tsx` file under `apps/cli/src`, the standalone driver, the moved source and each `packages/<name>/src`, repo-relative. */
function allSourceFiles(): [string, string][] {
  const out: [string, string][] = [
    ...sourceFiles(join(REPO_ROOT, 'apps/cli/src'), 'apps/cli/src'),
    ...sourceFiles(join(REPO_ROOT, STANDALONE_DRIVER_SRC), STANDALONE_DRIVER_SRC),
    ...MOVED_SRC_FOLDERS.flatMap((folder) => sourceFiles(join(REPO_ROOT, folder), folder)),
    ...sourceFiles(join(REPO_ROOT, VERIFICATION_LIBRARY), VERIFICATION_LIBRARY),
    ...MOVED_SRC_FILES.map((file): [string, string] => [file, join(REPO_ROOT, file)]),
    ...MOVED_KERNEL_FILES.map((file): [string, string] => [file, join(REPO_ROOT, file)])
  ]
  const packagesDir = join(REPO_ROOT, 'packages')
  for (const pkg of readdirSync(packagesDir, { withFileTypes: true })) {
    if (!pkg.isDirectory()) continue
    out.push(...sourceFiles(join(packagesDir, pkg.name, 'src'), `packages/${pkg.name}/src`))
  }
  return out
}

const OUTBOX_WRITE_CALLS = ['openSync', 'appendFileSync', 'writeFileSync']

describe('log-callers — the sink callers', () => {
  const files = allSourceFiles()
  expect(files.length).toBeGreaterThan(0)

  it('no file other than the sink (or the webhook drain, or a held-verdict writer) references the outbox alongside a write call', () => {
    const offenders = files
      .filter(
        ([rel]) =>
          rel !== SINK_PATH &&
          !OUTBOX_TRUNCATE_ALLOWLIST.has(rel) &&
          !OUTBOX_HELD_VERDICT_ALLOWLIST.has(rel) &&
          !OUTBOX_RESUME_RECORD_ALLOWLIST.has(rel) &&
          !OUTBOX_APPEND_ALLOWLIST.has(rel) &&
          !OUTBOX_PROSE_MENTION_ALLOWLIST.has(rel)
      )
      .filter(([, abs]) => {
        const content = readFileSync(abs, 'utf8')
        return content.includes('outbox') && OUTBOX_WRITE_CALLS.some((call) => content.includes(call))
      })
      .map(([rel]) => rel)
    expect(offenders).toEqual([])
  })

  it('the sink itself really does perform the outbox append — the negative check above is not vacuous', () => {
    const sinkAbs = files.find(([rel]) => rel === SINK_PATH)?.[1]
    expect(sinkAbs, `${SINK_PATH} not found by the scan — fix the walker, not this assertion`).toBeDefined()
    const content = readFileSync(sinkAbs as string, 'utf8')
    expect(content.includes('outbox')).toBe(true)
    expect(OUTBOX_WRITE_CALLS.some((call) => content.includes(call))).toBe(true)
  })

  it('log() from log-sink is imported by no file outside the allowlist', () => {
    const importPattern = /from\s+['"][^'"]*\/log-sink(?:\.js)?['"]/
    const offenders = files
      .filter(([rel]) => rel !== SINK_PATH)
      .filter(([, abs]) => importPattern.test(readFileSync(abs, 'utf8')))
      .map(([rel]) => rel)
      .filter((rel) => !CALLER_ALLOWLIST.has(rel))
    expect(offenders).toEqual([])
  })

  it('doctor takes the destination decision from the sink and nothing else — never a producer', () => {
    const abs = files.find(([rel]) => rel === DOCTOR_PATH)?.[1]
    expect(abs, `${DOCTOR_PATH} not found by the scan — fix the walker, not this assertion`).toBeDefined()
    const content = readFileSync(abs as string, 'utf8')
    const clause = /import\s*\{([^}]*)\}\s*from\s+['"][^'"]*\/log-sink(?:\.js)?['"]/.exec(content)
    expect(
      clause,
      `${DOCTOR_PATH} must import from the sink by name, so this assertion can read what it took`
    ).not.toBeNull()
    const imported = ((clause as RegExpExecArray)[1] as string)
      .split(',')
      .map((part) => part.replace(/^\s*type\s+/, '').trim())
      .filter((part) => part.length > 0)
      .sort()
    expect(imported).toEqual(DOCTOR_SINK_IMPORTS)
  })

  it('the still-future allowlist entries name no file that exists yet — those chokepoints land in a later task', () => {
    const existing = files.map(([rel]) => rel)
    for (const allowed of FUTURE_CALLER_ALLOWLIST) {
      expect(existing).not.toContain(allowed)
    }
  })

  it('the dispatch allowlist entry names a file that exists', () => {
    const existing = files.map(([rel]) => rel)
    expect(existing).toContain(DISPATCH_PATH)
  })

  it('the three dev-review-loop split-module allowlist entries name files that exist', () => {
    const existing = files.map(([rel]) => rel)
    expect(existing).toContain(DEV_REVIEW_LOOP_REVIEWER_DISPATCH_PATH)
    expect(existing).toContain(DEV_REVIEW_LOOP_PUBLICATION_PATH)
    expect(existing).toContain(DEV_REVIEW_LOOP_PAUSE_RESUME_PATH)
  })

  it('the tracker-posting and artifact sources are gone, not merely reduced', () => {
    const existing = new Set(files.map(([rel]) => rel))
    expect(existing.has('apps/cli/src/lib/log-flush.ts')).toBe(false)
    expect(existing.has('apps/cli/src/lib/log-artifact.ts')).toBe(false)
    expect(existing.has('apps/cli/src/commands/log.ts')).toBe(false)
    expect(existing.has('harness/kernel/log/artifact.ts')).toBe(false)
  })
})

/**
 * A command never calls another command through a child process, which
 * `apps/cli/specs/surface.md`'s "the rule" forbids as much as an in-process
 * call would. Not a whole-tree ban on ever spawning the CLI entry — `index.ts`'s
 * own author-repo self-defer and `pr-report.ts`'s isolated `check --all` run
 * are unrelated, legitimate uses of the same mechanism this scan does not
 * (and should not) flag — only a `log` subcommand run through the CLI entry,
 * and the `vinaya` binary itself.
 */
describe('log-callers — no command calls another through a child process', () => {
  const files = allSourceFiles()

  it('no source file under apps/cli/src spawns `vinaya` as a binary, or its own CLI entry to run a `log` subcommand, as a subprocess', () => {
    // Array-literal argv shape only — a real spawn call, never a doc
    // comment's prose description of the anti-pattern (`doctor.ts` names
    // it, in backticks, as exactly what it does NOT do: `an
    // execFileSync('vinaya', …) here would hang this diagnostic`).
    const spawnsVinayaBinary = /(?:execFileSync|spawnSync|spawn)\(\s*['"]vinaya['"]\s*,\s*\[/
    const spawnsLogFlushSubcommand = /['"]log['"]\s*,\s*['"]flush['"]/
    const offenders = files
      .filter(([rel]) => rel.startsWith('apps/cli/src/'))
      .filter(([, abs]) => {
        const content = readFileSync(abs, 'utf8')
        return spawnsVinayaBinary.test(content) || spawnsLogFlushSubcommand.test(content)
      })
      .map(([rel]) => rel)
    expect(offenders).toEqual([])
  })
})

/**
 * Every task entry / producer boundary `harness/kernel/log/log.md` ("The families
 * shipped so far") documents maps to the `LogEventSchema` kind/event pairs it
 * is required to emit on every supported exit — checked against the real
 * source tree in BOTH directions, never a hand-trusted table alone:
 *
 *  - each `PRODUCER_BOUNDARIES` entry's own `requires` list is checked
 *    against that boundary's own named file(s) — a kind/event pair claimed
 *    here but missing an `event: '<name>'` literal in the file it names is
 *    a real coverage gap, not a passing belief;
 *  - every kind/event pair `harness/kernel/log/schema.ts` itself
 *    declares (derived from that file's own text, never a second hand-typed
 *    copy of it — `familyEventsFromSchema` below) is checked against the
 *    UNION of every boundary's `requires` list — a schema addition with no
 *    boundary claiming it, and no `LOG_COVERAGE_EXEMPTIONS` entry naming the
 *    gap explicitly, fails this file rather than silently shipping an
 *    uninstrumented event.
 *
 * `forge_write`'s three events are the one family named in
 * `LOG_COVERAGE_EXEMPTIONS` explicitly rather than silently passing (a
 * hand-trusted table that forgot to require them) or silently failing (this
 * file demanding a producer no caller needs).
 */

type RequiredEvent = { kind: string; event: string }
type ProducerBoundary = {
  name: string
  files: string[]
  requires: RequiredEvent[]
}

const PRODUCER_BOUNDARIES: ProducerBoundary[] = [
  {
    name: "assessRound's pure round-decision layer",
    files: [ASSESS_ROUND_PATH],
    requires: [
      { kind: 'dev_review_loop', event: 'loop_started' },
      { kind: 'dev_review_loop', event: 'round_started' },
      { kind: 'dev_review_loop', event: 'gate_result_read' },
      { kind: 'dev_review_loop', event: 'verdicts_read' },
      { kind: 'dev_review_loop', event: 'findings_compared' },
      { kind: 'dev_review_loop', event: 'stop_condition_met' },
      { kind: 'dev_review_loop', event: 'paused' },
      { kind: 'dev_review_loop', event: 'round_ended' },
      { kind: 'dev_review_loop', event: 'journal_finalized' }
    ]
  },
  {
    name: 'cancelPausedTask and the Engine run — resume, cancel and unpushed-work resume',
    files: [
      DEV_REVIEW_LOOP_CANCEL_PATH,
      'harness/processes/vinaya-strict/executing/log-events.ts',
      'harness/processes/vinaya-strict/executing/actions.ts',
      'harness/processes/vinaya-strict/executing/handoff.ts'
    ],
    requires: [
      { kind: 'dev_review_loop', event: 'resumed' },
      { kind: 'dev_review_loop', event: 'unpushed_work_resume' },
      { kind: 'dev_review_loop', event: 'cancelled' },
      { kind: 'dev_review_loop', event: 'infrastructure_retry' },
      { kind: 'dev_review_loop', event: 'sent_back' }
    ]
  },
  {
    // Shared by the standalone loop and the Engine runner.
    name: 'driver-lifecycle — the single exit record and the conflict re-entry',
    files: [DEV_REVIEW_LOOP_DRIVER_LIFECYCLE_PATH],
    requires: [
      { kind: 'dev_review_loop', event: 'driver_exited' },
      { kind: 'dev_review_loop', event: 'conflict_reentry' }
    ]
  },
  {
    // Built here, written by the Engine runner's sink.
    name: 'flow-v2-events — review locally, push once: the version 2 flow events and the per-phase time both flows record',
    files: [FLOW_V2_EVENTS_PATH],
    requires: [
      { kind: 'dev_review_loop', event: 'storage_push' },
      { kind: 'dev_review_loop', event: 'local_checks_run' },
      { kind: 'dev_review_loop', event: 'ready_push' },
      { kind: 'dev_review_loop', event: 'failed_tests_rerun' },
      { kind: 'dev_review_loop', event: 'pr_opened' },
      { kind: 'dev_review_loop', event: 'ci_result_read' },
      { kind: 'dev_review_loop', event: 'phase_time' }
    ]
  }
]

/**
 * A kind/event pair no real caller emits — named explicitly so this file
 * neither silently passes nor silently fails on it. `forge_write`'s three
 * events have no producer: logs never reach a tracker or a code host. The
 * schema keeps the family so an old outbox line still parses
 * (`harness/kernel/log/log.md` § the envelope) — this exemption is what lets the
 * schema stay honest about its own history without a coverage check demanding
 * a producer that does not exist.
 */
const LOG_COVERAGE_EXEMPTIONS: RequiredEvent[] = [
  // `effect` `attempted`/`observed` stay in the schema so a line stored
  // before a write recorded one final event still reads; nothing emits them.
  { kind: 'effect', event: 'attempted' },
  { kind: 'effect', event: 'observed' },
  // An outside action's final outcome is written through the run's Log handle, `log.action.verified`
  // (`SUBJECT_OWNERS.action`); the earlier `verified` event stays in the schema so a line stored before that still
  // reads, and nothing emits it.
  { kind: 'effect', event: 'verified' },
  // An agent turn and its usage are written through the run's Log handle, an `invoke_agent` span carrying its
  // tokens (`SUBJECT_OWNERS`); the earlier `dispatch`, `role_attempt` and `usage` events stay in the schema so a
  // line stored before that still reads, and nothing emits them.
  { kind: 'dispatch', event: 'dispatched' },
  { kind: 'dispatch', event: 'outcome_received' },
  { kind: 'dispatch', event: 'dispatch_failed' },
  { kind: 'role_attempt', event: 'attempted' },
  { kind: 'usage', event: 'observed' },
  // The judged tool call is written through the run's Log handle, `log.checks.judged`, and the Engine builds it;
  // the earlier-format event stays in the schema so a line stored before that still reads, and nothing emits it.
  { kind: 'dev_review_loop', event: 'tool_judged' },
  // A run of checks is written through the run's Log handle, a `vinaya.checks {where}` span and one not-passed
  // event per check that did not pass (`SUBJECT_OWNERS.checks`); the earlier `gate` events stay in the schema so a
  // line stored before that still reads, and nothing emits them.
  { kind: 'gate', event: 'checked' },
  { kind: 'gate', event: 'summary' },
  // The Log handle sends a run's alive itself, so the driver's own heartbeat is never written; the event stays in the
  // schema so a line stored before that still reads.
  { kind: 'dev_review_loop', event: 'driver_heartbeat' },
  // A person the harness asks and their answer are written through the run's Log handle, a `vinaya.person {kind}`
  // span (`SUBJECT_OWNERS.person`); the earlier `handoff` events stay in the schema so a line stored before that
  // still reads, and nothing emits them.
  { kind: 'handoff', event: 'raised' },
  { kind: 'handoff', event: 'resolved' },
  // A team's declared event is written through the run's Log handle, `log.custom.recorded`, and the refusal of one
  // the declarations turn away is `log.command.completed` (`SUBJECT_OWNERS.custom`, `SUBJECT_OWNERS.command`); the
  // earlier `custom` and `operation` events stay in the schema so a line stored before that still reads, and nothing
  // emits them.
  { kind: 'custom', event: 'recorded' },
  { kind: 'operation', event: 'completed' },
  { kind: 'forge_write', event: 'validated' },
  { kind: 'forge_write', event: 'refused' },
  { kind: 'forge_write', event: 'written' }
]

function pairKey(p: RequiredEvent): string {
  return `${p.kind}.${p.event}`
}

/** Every kind/event pair a boundary's own named file(s) do NOT actually contain a matching `event: '<name>'` literal for — the refusal this architecture test exists to raise. */
function missingFromBoundary(boundary: ProducerBoundary, byPath: ReadonlyMap<string, string>): RequiredEvent[] {
  const missing: RequiredEvent[] = []
  for (const required of boundary.requires) {
    const foundInAnyFile = boundary.files.some((rel) => {
      const content = byPath.get(rel)
      if (content === undefined) return false
      return new RegExp(`event:\\s*'${required.event}'`).test(content)
    })
    if (!foundInAnyFile) missing.push(required)
  }
  return missing
}

/**
 * Every `event: z.literal('<name>')` inside one family's own
 * `export const <exportName> = z.discriminatedUnion('event', [ ... ])`
 * block in `schema.ts`, paired with that family's own
 * `kind: z.literal('<expectedKind>')` declared just above it. Derived from
 * the real schema text — never a second, hand-typed copy of what
 * `schema.ts` already declares, so a family or event added there is caught
 * here without this file's own table ever being asked to notice by hand.
 */
function familyEventsFromSchema(schemaSource: string, exportName: string, expectedKind: string): RequiredEvent[] {
  const startMarker = `export const ${exportName} = z.discriminatedUnion('event', [`
  const start = schemaSource.indexOf(startMarker)
  if (start === -1) throw new Error(`log coverage: could not find ${exportName} in ${SCHEMA_PATH}`)
  const end = schemaSource.indexOf('\n])', start)
  if (end === -1) throw new Error(`log coverage: could not find the closing '])' for ${exportName}`)
  const body = schemaSource.slice(start, end)
  const nearby = schemaSource.slice(Math.max(0, start - 3000), start)
  if (!new RegExp(`kind: z\\.literal\\('${expectedKind}'\\)`).test(nearby)) {
    throw new Error(
      `log coverage: ${exportName}'s own shared object does not declare kind: z.literal('${expectedKind}') nearby — fix FAMILY_EXPORTS, not this assertion`
    )
  }
  const events: RequiredEvent[] = []
  const eventPattern = /event: z\.literal\('([a-z_]+)'\)/g
  let match: RegExpExecArray | null
  // biome-ignore lint/suspicious/noAssignInExpressions: standard exec-loop idiom
  while ((match = eventPattern.exec(body)) !== null) {
    events.push({ kind: expectedKind, event: match[1] as string })
  }
  return events
}

const FAMILY_EXPORTS: Array<{ exportName: string; kind: string }> = [
  { exportName: 'DispatchEventSchema', kind: 'dispatch' },
  { exportName: 'DevReviewLoopEventSchema', kind: 'dev_review_loop' },
  { exportName: 'ForgeWriteEventSchema', kind: 'forge_write' },
  { exportName: 'GateEventSchema', kind: 'gate' },
  { exportName: 'OperationEventSchema', kind: 'operation' },
  { exportName: 'UsageEventSchema', kind: 'usage' },
  { exportName: 'RoleAttemptEventSchema', kind: 'role_attempt' },
  { exportName: 'HandoffEventSchema', kind: 'handoff' },
  { exportName: 'EffectEventSchema', kind: 'effect' },
  { exportName: 'CustomEventSchema', kind: 'custom' }
]

describe('log coverage — every schema event maps to a producer boundary', () => {
  const schemaSource = readFileSync(join(REPO_ROOT, SCHEMA_PATH), 'utf8')
  const allDeclaredEvents = FAMILY_EXPORTS.flatMap(({ exportName, kind }) =>
    familyEventsFromSchema(schemaSource, exportName, kind)
  )

  it('sanity: the schema really does declare 42 kind/event pairs across 10 families today', () => {
    // A change to this number is a real schema change (a family or event
    // added/removed) — update it alongside PRODUCER_BOUNDARIES /
    // LOG_COVERAGE_EXEMPTIONS in the same diff, never silently.
    expect(allDeclaredEvents.length).toBe(42)
  })

  it('every declared kind/event pair is required by a producer boundary, or named in LOG_COVERAGE_EXEMPTIONS', () => {
    const claimed = new Set(PRODUCER_BOUNDARIES.flatMap((b) => b.requires).map(pairKey))
    const exempted = new Set(LOG_COVERAGE_EXEMPTIONS.map(pairKey))
    const uncovered = allDeclaredEvents.filter((e) => !claimed.has(pairKey(e)) && !exempted.has(pairKey(e)))
    expect(uncovered.map(pairKey)).toEqual([])
  })

  it('no LOG_COVERAGE_EXEMPTIONS entry names a pair the schema does not actually declare', () => {
    const declared = new Set(allDeclaredEvents.map(pairKey))
    const stale = LOG_COVERAGE_EXEMPTIONS.filter((e) => !declared.has(pairKey(e)))
    expect(stale.map(pairKey)).toEqual([])
  })

  it('every producer boundary really does emit every kind/event pair it claims, in its own named file(s)', () => {
    const files = allSourceFiles()
    const byPath = new Map(files.map(([rel, abs]) => [rel, readFileSync(abs, 'utf8')]))
    // A boundary may name an Engine file outside the scanned folders; it is read from disk by its own path.
    for (const boundary of PRODUCER_BOUNDARIES)
      for (const rel of boundary.files)
        if (!byPath.has(rel) && existsSync(join(REPO_ROOT, rel)))
          byPath.set(rel, readFileSync(join(REPO_ROOT, rel), 'utf8'))
    const offenders: string[] = []
    for (const boundary of PRODUCER_BOUNDARIES) {
      for (const m of missingFromBoundary(boundary, byPath)) offenders.push(`${boundary.name}: ${pairKey(m)}`)
    }
    expect(offenders).toEqual([])
  })

  it('refuses an uninstrumented path — the checker is not vacuous', () => {
    // Self-test: a boundary planted here on purpose, requiring an event its
    // own named file never emits, must be caught by the exact same
    // `missingFromBoundary` function the passing assertion above trusts —
    // proving a real gap in PRODUCER_BOUNDARIES would fail this file rather
    // than the check silently passing because it never runs the negative
    // case. This entry is never added to the real PRODUCER_BOUNDARIES list.
    const files = allSourceFiles()
    const byPath = new Map(files.map(([rel, abs]) => [rel, readFileSync(abs, 'utf8')]))
    const plantedUninstrumentedPath: ProducerBoundary = {
      name: 'planted uninstrumented path (self-test only — never a real boundary)',
      files: [RUNNER_PATH],
      requires: [{ kind: 'gate', event: 'this_event_is_never_emitted_by_runner_ts' }]
    }
    expect(missingFromBoundary(plantedUninstrumentedPath, byPath)).toEqual(plantedUninstrumentedPath.requires)
  })
})

/**
 * Per-family ownership. Every event family the schema declares has one row in
 * `FAMILY_OWNERS`: the file or few files that may emit it. A file emits a
 * family when it calls the sink's logging function (`log`/`logSync`, however
 * the file reached it: an import, a sink built with `createLogSink`, or an
 * injected dependency) or a family emitter with an event of that family. The
 * walk reads the TypeScript syntax tree, so a string, comment or object that
 * merely carries a family's name is never an emission. A family whose events
 * go through a wrapper that hides the name is owned by the file holding that
 * wrapper, named in `FAMILY_EMITTERS`.
 */
const FAMILY_OWNERS: Record<string, readonly string[]> = {
  // The schema keeps these so an old line still parses; an agent turn and its usage are written through the run's
  // Log handle, and `SUBJECT_OWNERS` names who writes them.
  dispatch: [],
  role_attempt: [],
  usage: [],
  dev_review_loop: [DEV_REVIEW_LOOP_CANCEL_PATH, DEV_REVIEW_LOOP_DRIVER_LIFECYCLE_PATH],
  // The check runner writes a run of checks through the run's Log handle (`SUBJECT_OWNERS.checks`); the schema keeps
  // the family so an old line still parses.
  gate: [],
  // An outside action is written through the run's Log handle (`SUBJECT_OWNERS.action`); the schema keeps the
  // family so an old line still parses.
  effect: [],
  // A person the harness asks is written through the run's Log handle (`SUBJECT_OWNERS.person`); the schema keeps the
  // family so an old line still parses.
  handoff: [],
  // A team's declared event is written through the run's Log handle (`SUBJECT_OWNERS.custom`); the schema keeps the
  // family so an old line still parses.
  custom: [],
  // Every command the harness records, a refused custom event included, is written through the run's Log handle
  // (`SUBJECT_OWNERS.command`); the schema keeps the family so an old line still parses.
  operation: [],
  // A forge write is recorded through the run's Log handle (`SUBJECT_OWNERS.forge`); the schema keeps the family so
  // an old line still parses, and no file emits it.
  forge_write: []
}

/** A function that logs a whole batch of one family's events; calling it is an emission of that family. */
const FAMILY_EMITTERS: ReadonlyMap<string, string> = new Map([['logEvents', 'dev_review_loop']])

/** Names a sink function goes by at a call site: the sink's own, the aliases the producers import it as, and the parameter names it is injected under. */
const SINK_CALL_NAMES = new Set([
  'log',
  'logSync',
  'defaultLog',
  'defaultLogEvent',
  'logEvent',
  'logFn',
  'logEffectEvent',
  'emit'
])

/** `emit` is a sink function only as a bare parameter name; as a method it is some recorder's. */
const BARE_ONLY_SINK_CALL_NAMES = new Set(['emit'])

type Emission = { file: string; family: string }

function calleeName(call: ts.CallExpression): string | null {
  const callee = call.expression
  if (ts.isIdentifier(callee)) return callee.text
  if (ts.isPropertyAccessExpression(callee)) return callee.name.text
  return null
}

/** The family a string-literal `kind` property (`'x'` or `'x' as const`) of an object literal names, if it is a declared family. */
function kindFamilyOf(obj: ts.ObjectLiteralExpression, families: ReadonlySet<string>): string | null {
  for (const prop of obj.properties) {
    if (!ts.isPropertyAssignment(prop) || !(ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name))) continue
    if (prop.name.text !== 'kind') continue
    let value: ts.Expression = prop.initializer
    while (ts.isAsExpression(value) || ts.isParenthesizedExpression(value)) value = value.expression
    if (ts.isStringLiteralLike(value) && families.has(value.text)) return value.text
  }
  return null
}

/** How many declarations an event passed by name is followed through: the variable, then the local function that built it. */
const MAX_FOLLOWED_DECLARATIONS = 2

/**
 * Every declared family an argument expression carries: the outermost object literals in it with a `kind` (what is nested inside an event is its payload, not another event), and — when it is a name or a call to a function this file declares — the same in what that declaration builds. Only the argument itself is followed, never names inside what it was built from, so an input that happens to carry a family's name is not an event.
 */
function familiesOfExpression(
  node: ts.Node,
  declarations: ReadonlyMap<string, ts.Node>,
  families: ReadonlySet<string>,
  out: Set<string>,
  followed = 0
): void {
  const collect = (n: ts.Node): void => {
    if (ts.isObjectLiteralExpression(n)) {
      const family = kindFamilyOf(n, families)
      if (family !== null) {
        out.add(family)
        return
      }
    }
    ts.forEachChild(n, collect)
  }
  collect(node)
  const name = ts.isIdentifier(node)
    ? node.text
    : ts.isCallExpression(node) && ts.isIdentifier(node.expression)
      ? node.expression.text
      : null
  const declared = name === null ? undefined : declarations.get(name)
  if (declared !== undefined && followed < MAX_FOLLOWED_DECLARATIONS) {
    familiesOfExpression(declared, declarations, families, out, followed + 1)
  }
}

/** Variables and functions a file declares at any depth, by name — the places an event passed by name is built. */
function declarationsOf(sf: ts.SourceFile): Map<string, ts.Node> {
  const out = new Map<string, ts.Node>()
  const visit = (n: ts.Node): void => {
    if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer !== undefined)
      out.set(n.name.text, n.initializer)
    if (ts.isFunctionDeclaration(n) && n.name !== undefined && n.body !== undefined) out.set(n.name.text, n.body)
    ts.forEachChild(n, visit)
  }
  visit(sf)
  return out
}

/** The families a source text emits through the sink, read from its syntax tree. */
function emissionsOf(rel: string, source: string, families: ReadonlySet<string>): Emission[] {
  const sf = ts.createSourceFile(rel, source, ts.ScriptTarget.Latest, true)
  const declarations = declarationsOf(sf)
  const found = new Set<string>()
  const visit = (n: ts.Node): void => {
    if (ts.isCallExpression(n)) {
      const name = calleeName(n)
      const emitterFamily = name === null ? undefined : FAMILY_EMITTERS.get(name)
      if (emitterFamily !== undefined) found.add(emitterFamily)
      if (
        name !== null &&
        SINK_CALL_NAMES.has(name) &&
        !(BARE_ONLY_SINK_CALL_NAMES.has(name) && ts.isPropertyAccessExpression(n.expression))
      ) {
        for (const arg of n.arguments) familiesOfExpression(arg, declarations, families, found)
      }
    }
    ts.forEachChild(n, visit)
  }
  visit(sf)
  return [...found].sort().map((family) => ({ file: rel, family }))
}

/** What a table violation reads like: a file emitting a family it does not own, or a row naming a file that does not emit that family. */
function ownershipViolations(
  owners: Readonly<Record<string, readonly string[]>>,
  emissions: readonly Emission[],
  existingFiles: ReadonlySet<string>
): string[] {
  const violations: string[] = []
  for (const { file, family } of emissions) {
    if (file === SINK_PATH) continue
    if (!(owners[family] ?? []).includes(file))
      violations.push(`${file} emits the ${family} family but is not one of its owners`)
  }
  const emitted = new Set(emissions.map((e) => `${e.file}\0${e.family}`))
  for (const [family, files] of Object.entries(owners)) {
    for (const file of files) {
      if (!existingFiles.has(file)) violations.push(`${family} names ${file}, which does not exist`)
      else if (!emitted.has(`${file}\0${family}`)) violations.push(`${family} names ${file}, which no longer emits it`)
    }
  }
  return violations
}

/** Every family the schema declares: the `kind` literal just above each `<Family>EventSchema` union, read from the schema's own text. */
function familiesDeclaredBySchema(schemaSource: string): string[] {
  const families: string[] = []
  for (const union of schemaSource.matchAll(/export const \w+EventSchema = z\.discriminatedUnion\('event', \[/g)) {
    const above = schemaSource.slice(0, union.index)
    const kinds = [...above.matchAll(/kind: z\.literal\('([a-z_]+)'\)/g)]
    const family = kinds[kinds.length - 1]?.[1]
    if (family === undefined) throw new Error(`log coverage: no kind literal above the union at offset ${union.index}`)
    families.push(family)
  }
  return families
}

/**
 * Per-subject ownership for what the harness writes through the run's Log handle rather than as an earlier-format
 * event: an agent turn (an `invoke_agent` span, opened through the recorder's `turn`), and the tokens on it. A file
 * writes the agents subject when it opens a turn, and the usage subject when it records tokens on one. The walk
 * reads the syntax tree, so a name in a string or a comment is never a write. A file named for a subject must write
 * it, and a file that writes it must be named.
 */
const RUN_ENGINE_PATH = 'harness/processes/vinaya-strict/bin/run-engine.ts'
const ACTIONS_PATH = 'harness/processes/vinaya-strict/executing/actions.ts'
/** The one module whose functions write an outside action, a command or a forge write through the process's own run handle. */
const OUTSIDE_LOG_PATH = 'harness/kernel/log/outside-log.ts'
const ADVICE_LOG_PATH = 'harness/processes/vinaya-strict/tools/council/advice-log.ts'
const ADVISE_PATH = 'harness/processes/vinaya-strict/tools/council/advise.ts'
const RULING_DECISION_PATH = 'harness/processes/vinaya-strict/tools/council/ruling-decision.ts'
const COUNCIL_COMMAND_PATH = 'harness/processes/vinaya-strict/integration/council-command.ts'
/** The two ruling commands, which live outside the folders the subject scan reads. */
const PR_RULE_PATH = 'apps/cli/src/commands/pr-rule.ts'
const FORGE_WRITE_PATH = 'harness/processes/vinaya-strict/tools/task-contract/forge/forge-write.ts'
const CLI_SERVICES_PATH = 'harness/processes/vinaya-strict/integration/cli-services.ts'
/** The archivist's post-merge program, the one writer of a task's merge besides the loop's own watch. */
const ARCHIVE_PROGRAM_PATH = 'harness/processes/vinaya-strict/retrospecting/bin/archive.ts'
const SUBJECT_OWNERS: Record<string, readonly string[]> = {
  // A vibe Issue's work is done in a person's own session: its turn and usage are written when it is shipped.
  agents: [DISPATCH_PATH, RUN_ENGINE_PATH, ACTIONS_PATH, VIBE_RECORD_PATH],
  usage: [DISPATCH_PATH, RUN_ENGINE_PATH, VIBE_RECORD_PATH],
  // A run's lifecycle: its start, end, pause, resume, cancel, retry, stop rule and exit, both runners alike, written
  // from the one driver lifecycle module; the earlier `loop_started`, `journal_finalized`, `paused`, `resumed`,
  // `cancelled`, `infrastructure_retry`, `stop_condition_met`, `driver_heartbeat` and `driver_exited` lines are
  // never written for them (`FAMILY_OWNERS` still names who builds those events, as data).
  // The vibe review's own run (start, end, exit) is written from its run-control file.
  run: [
    DEV_REVIEW_LOOP_DRIVER_LIFECYCLE_PATH,
    'harness/processes/vinaya-strict/loops/dev-review/run-control/vibe-review.ts',
    VIBE_RECORD_PATH
  ],
  // A run's rounds and phases: each round one `vinaya.round {n}` span, each phase's time; the earlier `round_started`,
  // `round_ended` and `phase_time` lines are never written for them.
  round: [DEV_REVIEW_LOOP_DRIVER_LIFECYCLE_PATH, VIBE_RECORD_PATH],
  // A round's review, its gate read and its stated confidence; the earlier `verdicts_read`, `findings_compared` and
  // `gate_result_read` lines are never written for them.
  // The vibe review writes the same verdicts record for its own run, which has no round.
  review: [
    DEV_REVIEW_LOOP_DRIVER_LIFECYCLE_PATH,
    'harness/processes/vinaya-strict/loops/dev-review/run-control/vibe-review.ts',
    VIBE_RECORD_PATH
  ],
  // The change: saved, pushed, opened, conflicted, recovered, and the merge or close from the run's own watch of its
  // pull request; the earlier `storage_push`, `ready_push`, `pr_opened`, `conflict_reentry` and
  // `unpushed_work_resume` lines are never written for them. The archivist's post-merge program writes the merge of
  // every task's pull request too, on its own trace joined to the task by its work reference, since a task merged
  // with no run watching it has no other writer of that record.
  change: [DEV_REVIEW_LOOP_DRIVER_LIFECYCLE_PATH, ARCHIVE_PROGRAM_PATH],
  // Checks: a run of the registered checks (its span and each check that did not pass) from the check runner, and the
  // loop's own local checks, CI read and failed-test rerun from the driver lifecycle module; the earlier `gate`
  // `checked` and `summary` lines and the `local_checks_run`, `ci_result_read` and `failed_tests_rerun` lines are never
  // written for them.
  checks: [RUNNER_PATH, DEV_REVIEW_LOOP_DRIVER_LIFECYCLE_PATH, VIBE_RECORD_PATH],
  // An outside action's final outcome: the effect executor's one `log.action.verified` per write, through the
  // outside-log writer; the earlier `effect` `verified` line is never written for it.
  action: [OUTSIDE_LOG_PATH, EFFECTS_PATH],
  // Each use of the Advisor and the decision on its advice, written through the outside-log writer's five functions.
  advice: [OUTSIDE_LOG_PATH, ADVICE_LOG_PATH],
  // One use of the Advisor as its callers state it: the command that asks, and the run that started none.
  advice_use: [ADVICE_LOG_PATH, ADVISE_PATH, RUN_ENGINE_PATH],
  // What a person did with an advice as its callers state it: a ruling that was posted, and a judgement.
  advice_decision: [ADVICE_LOG_PATH, RULING_DECISION_PATH, COUNCIL_COMMAND_PATH, PR_RULE_PATH],
  // A command that finished: the dispatch sandbox probes (the handle, directly), the broker's authentication and
  // effects, the task tools' resume and cancel, a start of a task or batch (refused or gone on, written by one
  // function every start goes through), and the one record per CLI invocation (its exit handler and the
  // registration that points it at the writer); the earlier `operation` lines are never written for them.
  command: [
    OUTSIDE_LOG_PATH,
    DISPATCH_PATH,
    BROKER_PATH,
    TASK_TOOLS_RESUME_PATH,
    TASK_TOOLS_CANCEL_PATH,
    START_REFUSAL_PATH,
    CLI_OPERATION_LOG_PATH,
    CLI_SERVICES_PATH,
    LOG_CUSTOM_PATH
  ],
  // A team's declared custom event, and the refusal of one the declarations turn away (a command), written by the one
  // custom-event writer that `vinaya-log-emit` calls too; the earlier `custom` lines are never written for them.
  custom: [LOG_CUSTOM_PATH],
  // A forge write: validated, refused and written, recorded at the forge write gate through the outside-log writer;
  // the earlier `forge_write` lines are never written for them.
  forge: [OUTSIDE_LOG_PATH, FORGE_WRITE_PATH],
  // A person asked and their answer: the escalation record writer's `log.person.asked` and the escalation resolver's
  // `log.person.answered`, through the outside-log writer; the earlier `handoff` lines are never written for them.
  // The batch controller asks a person about a start it holds for a change and records the answer when the task starts.
  // The merge wait notice asks about an approved change that does not merge and records the answer when that ends.
  person: [
    OUTSIDE_LOG_PATH,
    DEV_REVIEW_LOOP_PAUSE_RESUME_PATH,
    DEV_REVIEW_BATCH_CONTROLLER_PATH,
    DEV_REVIEW_MERGE_WAIT_NOTICE_PATH
  ]
}

/** The writer functions of the outside-log module and of the Advisor's records module, by the subject each writes; naming one anywhere but its import is a write of that subject. */
const OUTSIDE_WRITERS: ReadonlyMap<string, string> = new Map(
  Object.entries({
    writeAction: 'action',
    writeCommand: 'command',
    writeAdviceAsked: 'advice',
    writeAdviceNotAsked: 'advice',
    writeAdviceAnswered: 'advice',
    writeAdviceChecked: 'advice',
    writeAdviceDecided: 'advice',
    recordAdviceAsked: 'advice_use',
    recordAdviceNotAsked: 'advice_use',
    recordAdviceAnswered: 'advice_use',
    recordAdviceChecked: 'advice_use',
    recordAdviceDecided: 'advice_decision',
    recordRulingDecided: 'advice_decision',
    writeForgeValidated: 'forge',
    writeForgeRefused: 'forge',
    writeForgeWritten: 'forge',
    writePersonAsked: 'person',
    writePersonAnswered: 'person'
  })
)

/** The functions of the forge subject on the run's Log handle. */
const FORGE_FUNCTIONS: ReadonlySet<string> = new Set(['validated', 'refused', 'written'])

/** The functions of the round and phase subject on the run's Log handle, by the object that holds them. */
const ROUND_FUNCTIONS: Readonly<Record<string, ReadonlySet<string>>> = {
  round: new Set(['started', 'ended']),
  phase: new Set(['ended'])
}

/** The functions of the review subject (the review, the checks read, the stated confidence), by their object. */
const REVIEW_FUNCTIONS: Readonly<Record<string, ReadonlySet<string>>> = {
  review: new Set(['verdicts', 'findingsCompared']),
  checks: new Set(['read']),
  agent: new Set(['confidenceStated'])
}

/** The functions of the checks subject on the run's Log handle: a run of checks, one not passed, and the loop's own. */
const CHECKS_FUNCTIONS: ReadonlySet<string> = new Set(['ran', 'notPassed', 'local', 'ci', 'rerun'])

/** The functions of the change subject on the run's Log handle. */
const CHANGE_FUNCTIONS: ReadonlySet<string> = new Set([
  'saved',
  'pushed',
  'opened',
  'conflicted',
  'recovered',
  'merged',
  'closed',
  'reverted',
  'incident'
])

/** The functions of the run subject on the run's Log handle. */
const RUN_FUNCTIONS: ReadonlySet<string> = new Set([
  'started',
  'ended',
  'alive',
  'paused',
  'resumed',
  'cancelled',
  'retried',
  'stopRuleMet',
  'exited'
])

type SubjectWrite = { file: string; subject: string }

/** The source the subject scan reads: the harness process and the kernel, whole, so a new writer anywhere in them is found. */
function subjectScanFiles(): [string, string][] {
  return [
    ...sourceFiles(join(REPO_ROOT, 'harness/processes/vinaya-strict'), 'harness/processes/vinaya-strict'),
    ...sourceFiles(join(REPO_ROOT, 'harness/kernel'), 'harness/kernel'),
    [PR_RULE_PATH, join(REPO_ROOT, PR_RULE_PATH)] as [string, string]
  ].filter(([rel]) => !rel.split('/').includes('tests') && rel !== 'harness/kernel/log/run-recorder.ts')
}

/** The subjects a source text writes through the run's Log handle, read from its syntax tree. */
function subjectWritesOf(rel: string, source: string): SubjectWrite[] {
  const sf = ts.createSourceFile(rel, source, ts.ScriptTarget.Latest, true)
  const found = new Set<string>()
  const visit = (n: ts.Node): void => {
    if (ts.isCallExpression(n)) {
      const callee = n.expression
      if (ts.isPropertyAccessExpression(callee)) {
        const object = callee.expression
        // `runRecorder().turn(...)` opens a turn; `<handle>.agent.sent(...)` does too.
        // The recorder may be the process's own or one handed in (`(input.recorder ?? runRecorder()).turn(...)`).
        if (callee.name.text === 'turn' && /\brunRecorder\(\)/.test(object.getText(sf))) found.add('agents')
        if (callee.name.text === 'sent' && ts.isPropertyAccessExpression(object) && object.name.text === 'agent')
          found.add('agents')
        // `<handle>.run.started(...)` and the run's other functions record its lifecycle.
        if (RUN_FUNCTIONS.has(callee.name.text) && ts.isPropertyAccessExpression(object) && object.name.text === 'run')
          found.add('run')
        // `<handle>.round.started(...)`, `<handle>.round.ended(...)` and `<handle>.phase.ended(...)`.
        if (ts.isPropertyAccessExpression(object) && ROUND_FUNCTIONS[object.name.text]?.has(callee.name.text))
          found.add('round')
        // `<handle>.review.verdicts(...)`, `<handle>.checks.read(...)` and `<handle>.agent.confidenceStated(...)`.
        if (ts.isPropertyAccessExpression(object) && REVIEW_FUNCTIONS[object.name.text]?.has(callee.name.text))
          found.add('review')
        // `<handle>.checks.ran(...)`, `.notPassed(...)`, `.local(...)`, `.ci(...)` and `.rerun(...)`.
        if (
          CHECKS_FUNCTIONS.has(callee.name.text) &&
          ts.isPropertyAccessExpression(object) &&
          object.name.text === 'checks'
        )
          found.add('checks')
        // `<handle>.change.opened(...)` and the change's other functions.
        if (
          CHANGE_FUNCTIONS.has(callee.name.text) &&
          ts.isPropertyAccessExpression(object) &&
          object.name.text === 'change'
        )
          found.add('change')
        // `<handle>.action.verified(...)`, `<handle>.command.completed(...)` and `<handle>.forge.<function>(...)`.
        if (callee.name.text === 'verified' && ts.isPropertyAccessExpression(object) && object.name.text === 'action')
          found.add('action')
        if (callee.name.text === 'completed' && ts.isPropertyAccessExpression(object) && object.name.text === 'command')
          found.add('command')
        if (
          FORGE_FUNCTIONS.has(callee.name.text) &&
          ts.isPropertyAccessExpression(object) &&
          object.name.text === 'forge'
        )
          found.add('forge')
        // `<handle>.advice.<function>(...)`.
        if (ts.isPropertyAccessExpression(object) && object.name.text === 'advice') found.add('advice')
        // `<handle>.custom.recorded(...)`.
        if (callee.name.text === 'recorded' && ts.isPropertyAccessExpression(object) && object.name.text === 'custom')
          found.add('custom')
        // `<handle>.person.asked(...)` and `<handle>.person.answered(...)`.
        if (
          (callee.name.text === 'asked' || callee.name.text === 'answered') &&
          ts.isPropertyAccessExpression(object) &&
          object.name.text === 'person'
        )
          found.add('person')
        // `<turn>.usage(...)` and `<handle>.usage.recorded(...)` record tokens.
        if (callee.name.text === 'usage') found.add('usage')
        if (callee.name.text === 'recorded' && ts.isPropertyAccessExpression(object) && object.name.text === 'usage')
          found.add('usage')
      } else if (ts.isIdentifier(callee) && callee.text === 'recordUsage') {
        // The one helper that puts a launch's tokens on its turn.
        found.add('usage')
      }
    }
    // A reference to one of the outside-log writers — called, handed on as a default or a dependency — is a write of
    // its subject; the import that brings it in is not.
    if (
      ts.isIdentifier(n) &&
      OUTSIDE_WRITERS.has(n.text) &&
      !ts.isImportSpecifier(n.parent) &&
      !ts.isExportSpecifier(n.parent)
    )
      found.add(OUTSIDE_WRITERS.get(n.text) as string)
    ts.forEachChild(n, visit)
  }
  visit(sf)
  return [...found].sort().map((subject) => ({ file: rel, subject }))
}

/** A file writing a subject it is not named for, and a row naming a file that does not write it. */
function subjectViolations(
  owners: Readonly<Record<string, readonly string[]>>,
  writes: readonly SubjectWrite[],
  existingFiles: ReadonlySet<string>
): string[] {
  const violations: string[] = []
  for (const { file, subject } of writes) {
    if (!(owners[subject] ?? []).includes(file))
      violations.push(`${file} writes the ${subject} subject but is not one of its owners`)
  }
  const written = new Set(writes.map((w) => `${w.file}\0${w.subject}`))
  for (const [subject, files] of Object.entries(owners)) {
    for (const file of files) {
      if (!existingFiles.has(file)) violations.push(`${subject} names ${file}, which does not exist`)
      else if (!written.has(`${file}\0${subject}`))
        violations.push(`${subject} names ${file}, which no longer writes it`)
    }
  }
  return violations
}

describe('log-callers — agents and usage are written through the run handle, only from their owning files', () => {
  const files = subjectScanFiles()
  const existing = new Set(files.map(([rel]) => rel))
  const writes = files.flatMap(([rel, abs]) => subjectWritesOf(rel, readFileSync(abs, 'utf8')))

  it('every write of a subject is from a file named for it, and every named file still writes it', () => {
    expect(subjectViolations(SUBJECT_OWNERS, writes, existing)).toEqual([])
  })

  it('a write from a file outside the row fails, naming the file and the subject', () => {
    const planted: SubjectWrite[] = [...writes, { file: RUNNER_PATH, subject: 'agents' }]
    expect(subjectViolations(SUBJECT_OWNERS, planted, existing)).toEqual([
      `${RUNNER_PATH} writes the agents subject but is not one of its owners`
    ])
  })

  it('a file that calls a function of the Advisor’s records and has no row is reported', () => {
    const planted = [
      "import { recordAdviceNotAsked } from '../tools/council/advice-log'",
      "export const a = (log: any, pause: any) => recordAdviceNotAsked(log, pause, 'limit')"
    ].join('\n')
    const added = subjectWritesOf(RUNNER_PATH, planted)
    expect(subjectViolations(SUBJECT_OWNERS, [...writes, ...added], existing)).toEqual([
      `${RUNNER_PATH} writes the advice_use subject but is not one of its owners`
    ])
  })

  it('the ruling command of `apps/cli` without its row is reported', () => {
    const owners = {
      ...SUBJECT_OWNERS,
      advice_decision: (SUBJECT_OWNERS.advice_decision as string[]).filter((file) => file !== PR_RULE_PATH)
    }
    expect(subjectViolations(owners, writes, existing)).toEqual([
      `${PR_RULE_PATH} writes the advice_decision subject but is not one of its owners`
    ])
  })

  it('a row naming a file that no longer writes its subject fails', () => {
    const owners = { ...SUBJECT_OWNERS, usage: [...(SUBJECT_OWNERS.usage as string[]), ACTIONS_PATH] }
    expect(subjectViolations(owners, writes, existing)).toEqual([
      `usage names ${ACTIONS_PATH}, which no longer writes it`
    ])
  })

  it('a row naming a file that does not exist fails', () => {
    const owners = {
      ...SUBJECT_OWNERS,
      agents: [...(SUBJECT_OWNERS.agents as string[]), 'harness/kernel/not-a-file.ts']
    }
    expect(subjectViolations(owners, writes, existing)).toEqual([
      'agents names harness/kernel/not-a-file.ts, which does not exist'
    ])
  })

  it('reads the syntax tree: a name in a string or a comment is not a write, and a turn and its tokens are', () => {
    const quiet = [
      "// runRecorder().turn({ seat: 'developer' })",
      'const text = "turn.usage({})"',
      'export const f = () => text'
    ].join('\n')
    expect(subjectWritesOf('harness/kernel/x.ts', quiet)).toEqual([])
    const loud = [
      "import { runRecorder } from './run-recorder.js'",
      "export function a() { const turn = runRecorder().turn({ seat: 'developer' }); turn.usage({ inputTokens: 1 }) }"
    ].join('\n')
    expect(subjectWritesOf('harness/kernel/x.ts', loud).map((w) => w.subject)).toEqual(['agents', 'usage'])
  })

  it('finds a round, a review, a checks read, a confidence and a change by their functions on the handle', () => {
    const source = [
      'export function a(log: any) {',
      '  log.round.started({ number: 1 })',
      '  log.phase.ended({ phase: "review" })',
      '  log.review.verdicts({})',
      '  log.checks.read({ green: true })',
      '  log.agent.confidenceStated({})',
      '  log.change.merged({})',
      '}'
    ].join('\n')
    expect(subjectWritesOf('harness/kernel/x.ts', source).map((w) => w.subject)).toEqual(['change', 'review', 'round'])
  })

  it('finds a run of checks, a check not passed and the loop checks by their functions on the handle', () => {
    const source = [
      'export function a(log: any) {',
      '  log.checks.ran({})',
      '  log.checks.notPassed({})',
      '  log.checks.local({})',
      '  log.checks.ci({})',
      '  log.checks.rerun({})',
      '}'
    ].join('\n')
    expect(subjectWritesOf('harness/kernel/x.ts', source).map((w) => w.subject)).toEqual(['checks'])
  })

  it('finds an action, a command and a forge write by their functions on the handle, and by the outside-log writers', () => {
    const onHandle = [
      'export function a(log: any) {',
      '  log.action.verified({})',
      '  log.command.completed({})',
      '  log.forge.validated({})',
      '  log.forge.refused({})',
      '  log.forge.written({})',
      '}'
    ].join('\n')
    expect(subjectWritesOf('harness/kernel/x.ts', onHandle).map((w) => w.subject)).toEqual([
      'action',
      'command',
      'forge'
    ])
    const byWriter = [
      "import { writeCommand, writeForgeWritten } from './outside-log.js'",
      'export const defaults = { record: writeCommand }',
      'export function b() { writeForgeWritten({ action: "x", target: "y" }) }'
    ].join('\n')
    expect(subjectWritesOf('harness/kernel/x.ts', byWriter).map((w) => w.subject)).toEqual(['command', 'forge'])
    const importOnly = "import { writeAction } from './outside-log.js'\nexport const x = 1"
    expect(subjectWritesOf('harness/kernel/x.ts', importOnly)).toEqual([])
  })

  it('names the owners of the action, command and forge subjects, each with the outside-log writer', () => {
    for (const subject of ['action', 'command', 'forge', 'person'])
      expect(SUBJECT_OWNERS[subject]).toContain(OUTSIDE_LOG_PATH)
    expect(SUBJECT_OWNERS.action).toEqual([OUTSIDE_LOG_PATH, EFFECTS_PATH])
    expect(SUBJECT_OWNERS.forge).toEqual([OUTSIDE_LOG_PATH, FORGE_WRITE_PATH])
    expect(SUBJECT_OWNERS.person).toEqual([
      OUTSIDE_LOG_PATH,
      DEV_REVIEW_LOOP_PAUSE_RESUME_PATH,
      DEV_REVIEW_BATCH_CONTROLLER_PATH,
      DEV_REVIEW_MERGE_WAIT_NOTICE_PATH
    ])
  })

  it('names the custom-event writer as the one owner of the custom subject, and an owner of the command subject', () => {
    expect(SUBJECT_OWNERS.custom).toEqual([LOG_CUSTOM_PATH])
    expect(SUBJECT_OWNERS.command).toContain(LOG_CUSTOM_PATH)
    expect(FAMILY_OWNERS.custom).toEqual([])
    expect(FAMILY_OWNERS.operation).toEqual([])
    const source = 'export function f(log: any) { log.custom.recorded("a.b", {}) }'
    expect(subjectWritesOf('harness/kernel/x.ts', source).map((w) => w.subject)).toEqual(['custom'])
  })

  it('names the owners of the checks subject: the check runner, the driver lifecycle module and the vibe record', () => {
    expect(SUBJECT_OWNERS.checks).toEqual([RUNNER_PATH, DEV_REVIEW_LOOP_DRIVER_LIFECYCLE_PATH, VIBE_RECORD_PATH])
  })

  it('names the owners of the round and review subjects', () => {
    expect(SUBJECT_OWNERS.round).toEqual([DEV_REVIEW_LOOP_DRIVER_LIFECYCLE_PATH, VIBE_RECORD_PATH])
    expect(SUBJECT_OWNERS.review).toEqual([
      DEV_REVIEW_LOOP_DRIVER_LIFECYCLE_PATH,
      'harness/processes/vinaya-strict/loops/dev-review/run-control/vibe-review.ts',
      VIBE_RECORD_PATH
    ])
  })

  it('names the driver lifecycle module and the archivist post-merge program as the owners of the change subject', () => {
    expect(SUBJECT_OWNERS.change).toEqual([DEV_REVIEW_LOOP_DRIVER_LIFECYCLE_PATH, ARCHIVE_PROGRAM_PATH])
  })
})

describe('log-callers — each family is emitted only from its owning files', () => {
  const declaredFamilies = new Set(familiesDeclaredBySchema(readFileSync(join(REPO_ROOT, SCHEMA_PATH), 'utf8')))
  const files = allSourceFiles()
  const existing = new Set(files.map(([rel]) => rel))
  const emissions = files.flatMap(([rel, abs]) => emissionsOf(rel, readFileSync(abs, 'utf8'), declaredFamilies))

  it('the table has one row for every family the schema declares, and no other', () => {
    expect(declaredFamilies.size).toBeGreaterThan(0)
    expect(Object.keys(FAMILY_OWNERS).sort()).toEqual([...declaredFamilies].sort())
  })

  it('every emission in the source tree is from an owner of its family, and every row names a file that still emits it', () => {
    expect(ownershipViolations(FAMILY_OWNERS, emissions, existing)).toEqual([])
  })

  it('an emission from a file outside its row fails, naming the file and the family', () => {
    const planted: Emission[] = [...emissions, { file: RUNNER_PATH, family: 'handoff' }]
    expect(ownershipViolations(FAMILY_OWNERS, planted, existing)).toEqual([
      `${RUNNER_PATH} emits the handoff family but is not one of its owners`
    ])
  })

  it('a row naming a file that no longer emits its family fails', () => {
    const owners = { ...FAMILY_OWNERS, gate: [EFFECTS_PATH] }
    expect(ownershipViolations(owners, emissions, existing)).toEqual([
      `gate names ${EFFECTS_PATH}, which no longer emits it`
    ])
  })

  it('a row naming a file that does not exist fails', () => {
    const owners = { ...FAMILY_OWNERS, gate: ['apps/cli/src/lib/not-a-file.ts'] }
    expect(ownershipViolations(owners, emissions, existing)).toEqual([
      'gate names apps/cli/src/lib/not-a-file.ts, which does not exist'
    ])
  })

  it('reads calls from the syntax tree: a name in a string, comment or plain object is not an emission', () => {
    const source = [
      "import { log } from './log-sink.js'",
      "// log({ kind: 'gate', event: 'summary' })",
      'const text = "log({ kind: \'gate\' })"',
      "const ordinary = { kind: 'gate', event: 'x' }",
      'export function f() { return [text, ordinary] }'
    ].join('\n')
    expect(emissionsOf('apps/cli/src/lib/x.ts', source, declaredFamilies)).toEqual([])
  })

  it('finds a call to the sink with an event literal, an event named by a variable, and one built by a local function', () => {
    const source = [
      "import { log, logSync as sync } from './log-sink.js'",
      "export function a() { log({ kind: 'gate', event: 'summary', payload: {} }) }",
      "export function b() { const e = { kind: 'effect' as const, event: 'verified' }; log(e) }",
      "function build() { return { kind: 'operation', event: 'completed' } }",
      'export function c(deps: { logSync: (e: unknown) => void }) { deps.logSync(build()) }'
    ].join('\n')
    expect(emissionsOf('apps/cli/src/lib/x.ts', source, declaredFamilies).map((e) => e.family)).toEqual([
      'effect',
      'gate',
      'operation'
    ])
  })

  it('finds a call in a file that never imports the sink, so an injected function is not a way around the table', () => {
    const source = "export function f(logSync: (e: unknown) => void) { logSync({ kind: 'gate', event: 'summary' }) }"
    expect(emissionsOf('apps/cli/src/lib/x.ts', source, declaredFamilies).map((e) => e.family)).toEqual(['gate'])
  })

  it('reads only the outermost family of an event: a family named inside its payload is not a second emission', () => {
    const source = "export function f(log: (e: unknown) => void) { log({ kind: 'gate', payload: { kind: 'effect' } }) }"
    expect(emissionsOf('apps/cli/src/lib/x.ts', source, declaredFamilies).map((e) => e.family)).toEqual(['gate'])
  })
})

describe('a red required-CI read in the Log', () => {
  const where = { runId: 'run-ci', repository: 'atta-labs/vinaya' }
  // Loaded by a path built at run time, so this file's import graph stays free of the loop and its test world: the
  // test selector keys on that graph, and a static import here would pull this file into unrelated pushes.
  const load = async () => {
    const base = join(REPO_ROOT, 'harness/processes/vinaya-strict')
    const lifecycle = await import(join(base, 'loops/dev-review/driver/driver-lifecycle.ts'))
    const world = await import(join(base, 'tests/run-lifecycle-world.ts'))
    return {
      writeRunLifecycleEvent: lifecycle.writeRunLifecycleEvent as (...args: unknown[]) => boolean,
      attributeOf: world.attributeOf as (record: unknown, key: string) => unknown,
      createRunLifecycleWorld: world.createRunLifecycleWorld as () => {
        process: () => { drain: () => Promise<unknown> }
        runtimeDir: string
        spans: () => any[]
        events: () => any[]
      },
      eventNameOf: world.eventNameOf as (event: unknown) => string
    }
  }
  const read = (conclusion: string, failing: string[]) =>
    ({
      kind: 'dev_review_loop',
      payload: {},
      loop_id: 'loop-ci',
      event: 'ci_result_read',
      round: 1,
      pr: 7,
      head: 'abc',
      conclusion,
      failing_checks: failing,
      wait_ms: 10
    }) as never

  it('writes a CI span naming each check by its check name and one not-passed event per check with result fail', async () => {
    const { writeRunLifecycleEvent, attributeOf, createRunLifecycleWorld, eventNameOf } = await load()
    const world = createRunLifecycleWorld()
    const recorder = world.process()
    writeRunLifecycleEvent(read('red', ['Build, lint & typecheck', 'Test (cli 1)']), where, {
      recorder,
      runtimeDir: () => world.runtimeDir
    })
    await recorder.drain()
    const ci = world.spans().find((s) => s.name === 'vinaya.checks ci')
    const named = ci.attributes
      .find((a: { key: string }) => a.key === 'vinaya.checks.failed_names')
      ?.value.arrayValue.values.map((v: { stringValue: string }) => v.stringValue)
    expect(named).toEqual(['Build, lint & typecheck', 'Test (cli 1)'])
    const notPassed = world.events().filter((e) => eventNameOf(e) === 'vinaya.checks.not_passed')
    expect(notPassed.map((e) => attributeOf(e, 'vinaya.checks.name'))).toEqual([
      'Build, lint & typecheck',
      'Test (cli 1)'
    ])
    expect(notPassed.map((e) => attributeOf(e, 'vinaya.result'))).toEqual(['fail', 'fail'])
  })

  it('writes no not-passed event for a read that is not red', async () => {
    const { writeRunLifecycleEvent, createRunLifecycleWorld, eventNameOf } = await load()
    const world = createRunLifecycleWorld()
    const recorder = world.process()
    writeRunLifecycleEvent(read('green', []), where, { recorder, runtimeDir: () => world.runtimeDir })
    await recorder.drain()
    expect(world.events().filter((e) => eventNameOf(e) === 'vinaya.checks.not_passed')).toEqual([])
  })
})

describe("the harness's writers of the Advisor's records", () => {
  /**
   * Calls the five functions in a process of its own, whose home is a folder of its own: its local copy lands there.
   * `block` may put a file where that copy's folder belongs. `copies` are the copy files found afterwards.
   */
  const write = async (block: boolean) => {
    const root = mkdtempSync(join(tmpdir(), 'advice-writers-'))
    const script = join(root, 'write.ts')
    const writers = JSON.stringify(join(REPO_ROOT, OUTSIDE_LOG_PATH))
    const recorder = JSON.stringify(join(REPO_ROOT, 'harness/kernel/log/run-recorder.ts'))
    writeFileSync(
      script,
      `
        import * as log from ${writers}
        import { runRecorder } from ${recorder}
        const scope = { task: 42, runId: 'advice-run' }
        const pause = { round: 2, key: 'pause:usage-limit' }
        const advice = { ...pause, adviceId: 'a-1' }
        log.writeAdviceAsked(advice, scope)
        log.writeAdviceNotAsked(pause, scope)
        log.writeAdviceAnswered({ ...advice, outcome: 'person' }, scope)
        log.writeAdviceChecked({ ...advice, outcome: 'holds' }, scope)
        log.writeAdviceDecided({ ...advice, decision: 'accepted', by: 'Ada' }, scope)
        await runRecorder().drain()
        process.stdout.write('returned')
      `
    )
    // A file where the folder belongs: nothing can be written under it.
    if (block) writeFileSync(join(root, '.vinaya'), '')
    // No static import of a helper: this file's import graph stays free, since the test selector keys on that graph.
    const inherited = Object.entries(process.env).filter(
      ([key]) => !key.startsWith('VINAYA_') && key !== 'GITHUB_ACTIONS'
    )
    const child = Bun.spawnSync([process.execPath, script], {
      cwd: root,
      env: { ...Object.fromEntries(inherited), HOME: root, VINAYA_REPO: 'example/test' },
      timeout: 18_000,
      killSignal: 'SIGKILL'
    })
    const result = { status: child.exitCode, stdout: child.stdout.toString(), stderr: child.stderr.toString() }
    const copies = (readdirSync(root, { recursive: true }) as string[])
      .filter((file) => file.endsWith('.logs.jsonl') && file.includes('advice-run~'))
      .map((file) => join(root, file))
    return { root, copies, result }
  }

  it('each writes its record under the run and the task it is given', async () => {
    const { root, copies, result } = await write(false)
    try {
      expect(result.status, result.stderr).toBe(0)
      const records = copies
        .flatMap((file) => readFileSync(file, 'utf8').trim().split('\n'))
        .flatMap((line) => JSON.parse(line).resourceLogs)
        .flatMap((resource) => resource.scopeLogs)
        .flatMap((scope) => scope.logRecords)
      const attribute = (record: any, key: string) => {
        const value = record.attributes.find((a: { key: string }) => a.key === key)?.value
        return value?.stringValue ?? Number(value?.intValue)
      }
      expect(records.map((r) => r.eventName)).toEqual(
        ['asked', 'not_asked', 'answered', 'checked', 'decided'].map((what) => `vinaya.advice.${what}`)
      )
      for (const record of records) {
        expect(attribute(record, 'vinaya.advice.issue')).toBe(42)
        expect(attribute(record, 'vinaya.work.ref')).toBe('42')
      }
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('with a folder that cannot be written each returns without throwing', async () => {
    const { root, copies, result } = await write(true)
    try {
      expect(result.status, result.stderr).toBe(0)
      expect(result.stdout).toContain('returned')
      expect(copies).toEqual([])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
