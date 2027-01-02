/**
 * The one write for the Vinaya Log (Linear "Tech spec — The Vinaya Log" rev
 * 4, §8 layer 2, §9). Every environment read, remote read, package read,
 * hostname and git call lives here; the schema, envelope and redaction modules stay pure
 * and never write.
 *
 * `log()` never throws once its default sink factory is installed. Every
 * failure path returns; at most one warning per process reaches
 * `process.stderr`, guarded by a module-level flag, plus at most one line per
 * drain counting the records a failure kept from being written.
 */

import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import {
  appendFileSync,
  closeSync,
  constants as fsConstants,
  fstatSync,
  mkdirSync,
  lstatSync,
  openSync,
  readFileSync,
  renameSync,
  writeFileSync,
  writeSync
} from 'node:fs'
import { hostname as osHostname, homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { resolveRepo as resolveRepoDefault } from '../adapters/code-host/github/resolve-repo'
import { buildHeader, type HeaderInput } from './envelope'
import { type Host, type LogEvent, LogEventSchema, type Provenance } from './schema'
import { type OverflowDiagnostic, recordIdentity } from './store'
import { redact } from './redact'
import { loadDeferredLogSinkFactory } from './deferred-sink-factory.js'
import {
  createLocalCopySender,
  type LocalCopyPlace,
  type LocalCopySender,
  type OtlpAddressDecision,
  resolveLocalCopySettings
} from './local-copy-writer.js'
import { InvalidConfigError } from '../config/loader/config-loader.js'
import {
  configProvider,
  loadDefaultBranchSettings,
  loadDefaultBranchSettingsAsync,
  logsOf,
  readSettingsIfValid,
  settingsFrom,
  type UntrustedSettings
} from '../config/loader/config-provider.js'
import {
  type LogsDestination,
  resolveLogsHeaderValues,
  resolveLogsSetting,
  resolveTrustAnchorLogsDestination
} from '../config/schema/config-schema.js'
import {
  defaultRuntimeDir,
  isInsideRepo,
  isUnattendedProcess,
  RUNTIME_DIR_ENV_KEY,
  repoRootSync,
  resolveRuntimeDir,
  runtimeDirForRepoAsync
} from '../run-paths.js'
// The loop log writer and the webhook drain load on first use, not with the sink: every command-line start loads
// this module to record its operation, and most never write a loop log line or drain an outbox.
type LoopLogModule = typeof import('./client/loop-log.js')
const loopLog = (): LoopLogModule => require('./client/loop-log.js') as LoopLogModule

/** Rotation cap (§9: "rotation and a size cap ship with the first write") — one `.1.ndjson` slot, overwritten each time the live file crosses this. */
export const OUTBOX_MAX_BYTES = 8 * 1024 * 1024

/** Inherited by Engine subprocesses so their ordinary shared sinks stay local too. */
export const LOG_FOLDER_ONLY_ENV = 'VINAYA_LOG_FOLDER_ONLY'

type Envelope = { meta: unknown; subject: unknown }
/** Distributes over `LogEvent`'s member events so each keeps its own extra fields after `meta`/`subject` are stripped — the sink fills those, a caller never passes them. */
type StripEnvelope<T> = T extends Envelope ? Omit<T, 'meta' | 'subject'> : never
export type LogEventInput = StripEnvelope<LogEvent>

/**
 * What `log()` and `logSync()` both take. `unattributedStream` names the file an event that names no Issue is appended to in a FOLDER destination, in place of the shared `none.ndjson`: `<folder>/<owner>-<repo>/<unattributedStream>.ndjson`. The caller chooses the name, so one kind of record can be told apart by its file alone; the line itself, its header and its schema are unchanged. Only a name `isUnattributedStreamName` accepts (`none-` and a lowercase label) is honoured, anything else falls back to `none`, so the name never reaches outside the repository folder, and `vinaya log send` delivers the file as unattributed, exactly as it delivers `none.ndjson`. An event that names an Issue, and a server destination's retry queue, are never affected.
 */
export type LogOptions = { unattributedStream?: string }

/** `quiet` drops the one warning `logSync` prints when the process ended before its destination resolved — for a caller that records on every run and may not add a line to a command's stderr. A failure to write still warns. */
export type LogSyncOptions = LogOptions & { quiet?: boolean }

/** Whether `name` is a valid `unattributedStream`: `none-` and a lowercase label of letters, digits and single hyphens. It holds no path separator, no dot (so never a rotation or drain suffix) and no `..`. */
export function isUnattributedStreamName(name: string): boolean {
  return /^none-[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name)
}

type RepoRef = { owner: string; repo: string }

/** Mirrors `envelope.ts`'s `HeaderInput.inputVersions` — read once per sink instance, applied to every line it logs. */
export type LogSinkInputVersions = {
  manifestVersion?: 2 | null
  objectivesVersion?: string | null
  briefHash?: string | null
  rulingOrdinal?: number | null
  policyDigest?: string | null
  pauseBoundRuling?: { rulingId: string; pauseId: string; contentDigest: string } | null
}

/** Trusted driver attribution captured for one launch, without mutating the shared process environment. */
export type LaunchLogAttribution = {
  role: 'developer' | 'code-reviewer' | 'security'
  round: number
  attempt: number
}

/**
 * Where THIS process's `log()` calls land, resolved once per sink instance
 * (the sink's shared context, below) — a folder the sink appends directly to,
 * a server drained from the local retry queue after every append
 * (`harness/kernel/log/log.md` § The destination), or `none` (O3): a CI run with
 * no server configured, or holding no delivery credential for one that is —
 * an ephemeral runner's own folder is never a real destination for CI, so
 * `log()` records nothing rather than writing somewhere nobody reads before
 * the runner is torn down, and `reason` is what a job-output line names.
 */
export type ResolvedLogDestination =
  | { kind: 'folder'; folder: string; fallbackReason?: FolderFallbackReason }
  | { kind: 'server'; url: string; headers?: Record<string, string> }
  | { kind: 'none'; reason: string }

/**
 * Why an unattended run that DECLARED a `logs.url` server destination in its
 * working tree is writing to the local folder instead of that server (O2). Set
 * only when a server was configured and not honoured — the ordinary default
 * folder (no `logs` anywhere) carries none, so it stays exactly as silent as it
 * always was. The two kinds map to the two ways the trust-anchor gate refuses a
 * working-tree url, and a reader (`log()`'s one visible warning, `vinaya
 * doctor`'s `[logs]` finding) tells them apart to say the right thing and pick
 * the right severity:
 *
 *   - `anchor-unreadable` — the default branch's `vinaya.config.json` could not
 *     be read AT ALL to confirm the url (the `gh` trust-anchor read was
 *     offline, unauthenticated, or slower than its deadline). Transient and
 *     recoverable: nothing is lost, the events wait in the local folder, and
 *     `vinaya log send` delivers them once the server is reachable. This is the
 *     Mac case once its deadline no longer expires prematurely —
 *     it only remains reachable for a genuinely offline/unauthenticated run.
 *   - `anchor-mismatch` — the default branch's config WAS read and does not
 *     declare this url, so an unattended run refuses it (a pull request cannot
 *     redirect telemetry by editing its own diff). A standing configuration
 *     divergence, not a transient one.
 */
export type FolderFallbackReason =
  | { kind: 'anchor-unreadable'; intendedUrl: string }
  | { kind: 'anchor-mismatch'; intendedUrl: string }

/** The one-line, single-sentence rendering of a folder fallback, shared by `log()`'s warning and `vinaya doctor` so the two can never say different things about the same fact. The url is safe to print — it is the committed, non-secret destination; its credential lives in `logs.headers` via `${VAR}`, never here. */
export function describeFolderFallback(reason: FolderFallbackReason): string {
  if (reason.kind === 'anchor-unreadable') {
    return (
      `not delivering to the configured log server ${reason.intendedUrl} — the default branch's ` +
      'vinaya.config.json could not be read to confirm it (the trust-anchor read via `gh` was offline, ' +
      'unauthenticated, or slower than its deadline); events are written to the local folder and can be ' +
      'delivered later with `vinaya-log-send`'
    )
  }
  return (
    `not delivering to the working-tree log server ${reason.intendedUrl} — the default branch's ` +
    'vinaya.config.json does not declare it, so an unattended run does not honour it (a pull request cannot ' +
    'redirect telemetry); events are written to the local folder'
  )
}

export type LogSinkDeps = {
  /** Restricts this sink to a local folder, even when a server is configured. */
  folderOnly?: boolean
  readSettings: () => UntrustedSettings

  /** Trust asserted by a caller that structurally knows the producer; absent uses the derived default. */
  provenance?: Provenance
  outboxRoot: () => string
  home: () => string
  hostname: () => string
  cwd: () => string
  now: () => Date
  env: () => NodeJS.ProcessEnv
  /**
   * The repository this process works in. `quiet` asks the lookup to print
   * nothing when it fails — the sink's own background warmup asks for it;
   * an override may ignore it.
   */
  resolveRepo: (options?: { quiet?: boolean }) => Promise<RepoRef | null>
  vinayaVersion: () => string
  /**
   * Where the sink's warnings go. `always` marks the one line a drain writes
   * to count lost records: the default writer lets it past its
   * one-warning-per-process gate; an injected writer may ignore the flag.
   */
  stderr: (message: string, opts?: { always?: boolean }) => void
  /**
   * A caller that structurally knows which
   * objectives/brief/ruling/policy identity this sink's own dispatch was
   * judged against (`dispatch.ts`, given a `DispatchOpts.inputVersions`) —
   * `undefined` when the caller has none, the honest default every prior
   * caller already gets (`buildHeader` itself already reads all four sub-
   * fields as optional, `null` for whichever it isn't given).
   */
  inputVersions: () => LogSinkInputVersions | undefined
  /**
   * The Issue the checked-out branch names, for an event whose process
   * carries no `VINAYA_TASK`, asked of the `<owner>/<repo>` handed in: the
   * repository the event will be FILED under. Required, with no default: the
   * sink knows no task model, so whoever builds a sink supplies the reader
   * (the process's sink factory supplies its branch reader), and building one
   * without it is refused rather than quietly recording no Issue.
   * Called at most once per sink, lazily: a process whose events already
   * name their task never calls it at all.
   */
  resolveBranchIssue: (repo: string | null) => Promise<number | null>
  /**
   * Takes an event the process writes through the run's Log handle instead of as an earlier-format line: returns
   * `true` when it wrote the event there, and the sink then writes no line of its own for it. Absent, every event is
   * an earlier-format line.
   */
  routeEvent?: (event: LogEventInput, where: { runId: string; repository: string | undefined }) => boolean
  /**
   * The doctrine version `meta.doctrine` records, given the sink's `cwd` and
   * the package version. The process that builds the sink owns the rule (its
   * sink factory supplies it); called once per sink, under the same deadline
   * as the sink's other context lookups. Absent, `meta.doctrine` is the
   * package version.
   */
  doctrineIdentity?: (cwd: string, packageVersion: string) => Promise<string>
  /**
   * Whether `resolveBranchIssue` answers a process-wide fact — what branch is
   * checked out in the sink's `cwd` — so its answer is shared by every sink
   * of this process reading the same directory and repository, read at most
   * once per process (`branchIssueByCwd`). A sink factory sets it for the
   * reader it supplies; a caller's own reader leaves it unset and keeps its
   * answer to itself.
   */
  shareBranchIssue?: boolean
  /**
   * The sink's `run_id`, fixed by its builder; absent, the sink reads
   * `VINAYA_RUN_ID` from its `env` when it is built, or takes a fresh id. The
   * module-level default sink passes the identity read when this module was
   * loaded, so building it lazily on first use names the same run it always did.
   */
  runId?: string
  /**
   * The full commit id the sink's `cwd` checkout's `HEAD` names, or `null`
   * when it cannot be resolved — the real default is `resolveHeadSha` (one
   * `git rev-parse HEAD`). Asked only for a gate event, called at most once
   * per process per working directory, and never blocking an event past the
   * shared lookup deadline.
   */
  resolveHeadSha: () => Promise<string | null>
  /**
   * The `logs` setting's resolved destination for this process (O1/O4) —
   * `vinaya.config.json`'s `logs`, trust-anchor-gated for an unattended
   * caller exactly as `runtimeDir` already is, falling back to a folder
   * under this repository's own `runtimeDir` when unset. Called once per
   * sink instance (the sink's shared context), and again only while that
   * answer is an `anchor-unreadable` fallback — in the background, at most
   * once per `LOG_DESTINATION_ANCHOR_RETRY_INTERVAL_MS` and
   * `LOG_DESTINATION_ANCHOR_MAX_RETRIES` times — so a `url` destination's
   * network read (`loadTrustAnchorConfigAsync`) is never repeated on every
   * event. May answer synchronously or asynchronously; the sink awaits either.
   */
  resolveLogDestination: (
    repo: RepoRef | null,
    env: NodeJS.ProcessEnv,
    folderOnly?: boolean
  ) => ResolvedLogDestination | Promise<ResolvedLogDestination>
  /**
   * Where `logSync` writes when this sink has not resolved its destination
   * yet — answered synchronously, from the environment and the working
   * tree's own config alone, with no process spawned and no trust-anchor
   * read (`unresolvedLogDestination`). Never a folder on a CI host.
   */
  unresolvedLogDestination: (env: NodeJS.ProcessEnv) => ResolvedLogDestination
}

// Quiet: the fallback warning goes to stdout, and every process that logs —
// `vinaya dispatch --json`, a check binary — owns its stdout; telemetry
// resolving its destination must never write into it.
/**
 * The longest any one lookup behind a sink's shared context (the repo, the
 * doctrine, the default branch's `logs` read) may hold `log()` back. Every
 * line a process logs waits on that one context, so a lookup whose child
 * process never reports its exit — the lost-exit defect of the pinned Bun —
 * would otherwise stop the whole process's telemetry for good, and any
 * caller waiting for its own line to land waits with it. Past the deadline
 * the lookup falls back to exactly what an unreadable source already yields.
 */
export const LOG_CONTEXT_LOOKUP_DEADLINE_MS = 3000

/**
 * The deadline for the ONE trust-anchor read that decides this process's whole
 * log destination (`safeLoadTrustAnchorConfig`) — deliberately longer than the
 * per-event `LOG_CONTEXT_LOOKUP_DEADLINE_MS` above, because the two lookups
 * answer different questions at different costs.
 *
 * `LOG_CONTEXT_LOOKUP_DEADLINE_MS` bounds a per-event lookup (the branch, the
 * repo, the doctrine): every line waits on it, so it must be short, and its
 * fallback merely under-attributes one event. This read is cached per process
 * (`processTrustAnchor`) — an answer for good, a miss only until its bounded
 * retry is due — and its fallback is not "one event loses a field" but "the
 * run's telemetry is rerouted from the configured server to the local folder"
 * until a retry answers. A developer's Mac clears the
 * `gh api` contents read for the default-branch config in a few seconds
 * (keychain-backed auth cold-start plus a home-network round-trip), where a
 * datacenter VPS clears it in well under one — so a 3s bound cleared on the VPS
 * and expired on the Mac, sending every Mac run's rounds to the folder with no
 * message (reproduced: a `gh` slower than 3s resolves the folder,
 * faster resolves the server).
 *
 * `8s` is chosen to sit ABOVE a real Mac read (a few seconds, with generous
 * margin) but BELOW the inner `gh` timeout (`config.ts`'s
 * `ghFetchTrustAnchorConfigAsync`, 10s, which kills a genuinely hung child with
 * `SIGKILL`): a hung read therefore falls back at THIS deadline rather than
 * waiting the extra time for the child's own kill, so the whole-run reroute is
 * bounded by one value here rather than by the config module's timeout. `log()`
 * stays fire-and-forget throughout: the caller never waits on this read, only
 * the first line's landing does, and a process that ends by draining
 * (`drainLogSink`) waits at most this long for its first line once, never per
 * event.
 */
export const LOG_DESTINATION_ANCHOR_DEADLINE_MS = 8_000

/**
 * How long past its deadline `withDeadline` still waits for work that may
 * already have finished. When the process was busy past the deadline (a
 * synchronous child call), Node runs the expired timer before it delivers the
 * finished work's result, so answering at once would discard a read that
 * completed in time. The grace gives that result one turn of the event loop.
 */
export const WITH_DEADLINE_GRACE_MS = 100

/**
 * `work`'s value, or `fallback` once `work` rejects or is still pending
 * `WITH_DEADLINE_GRACE_MS` after `ms` has passed — the deadline counts only
 * against work that has not finished. Neither timer holds a process open.
 */
export function withDeadline<T>(work: Promise<T>, ms: number, fallback: T): Promise<T> {
  return new Promise((resolve) => {
    let graceTimer: ReturnType<typeof setTimeout> | undefined
    const timer = setTimeout(() => {
      graceTimer = setTimeout(() => resolve(fallback), WITH_DEADLINE_GRACE_MS)
      graceTimer.unref?.()
    }, ms)
    timer.unref?.()
    const settle = (answer: T): void => {
      clearTimeout(timer)
      if (graceTimer !== undefined) clearTimeout(graceTimer)
      resolve(answer)
    }
    work.then(
      (value) => settle(value),
      () => settle(fallback)
    )
  })
}

async function safeLoadTrustAnchorConfig(): Promise<UntrustedSettings | null> {
  return withDeadline(loadDefaultBranchSettingsAsync({ quiet: true }), LOG_DESTINATION_ANCHOR_DEADLINE_MS, null)
}

/**
 * The pure decision behind `LogSinkDeps.resolveLogDestination` — a `url`
 * destination is honoured only when the repository's default branch
 * declares the identical one for an unattended caller (the same rule
 * `runtimeDir` already carries: a pull request under review cannot redirect
 * where an unattended run's telemetry is delivered by editing its own
 * diff). An attended caller
 * — a human running `vinaya`, choosing to trust their own working tree —
 * honours the local value unchecked, the same trust level running
 * `vinaya.config.json`'s own `dispatch.agent` already carries.
 *
 * An unattended caller whose LOCAL config declares no `logs` setting at all
 * still honours the default branch's own declared destination, because a
 * working tree that OMITS the setting is exactly as untrustworthy as one
 * that redirects it: a pull request diff can delete
 * a line as easily as it can edit one, and an unattended run whose telemetry
 * silently reverted to the local default folder the moment `logs` went
 * missing from a diff would let the very branch under review switch off the
 * org's independent monitoring destination with nobody warned. Only when the
 * default branch ITSELF declares nothing does this fall back to
 * `defaultFolder` — never "no destination," since O1 declares a folder the
 * default, not an opt-in.
 *
 * No `logs` setting resolved at all (the ordinary default, and every
 * refused/ungated case above) falls back to `defaultLogsFolder`. Pure —
 * takes the already-resolved local/trust-anchor config and the
 * per-repository default folder, so it is directly unit-testable with plain
 * objects, mirroring `run-paths.ts`'s own `resolveRuntimeDir`.
 *
 * A `folder` naming the repository itself, or anything inside it, is refused
 * outright — for either caller, attended or unattended — exactly
 * `resolveRuntimeDir`'s own `isInsideRepo` rule: a confined role granted
 * write access to a path under the working tree (a worktree checkout
 * included) must never also be able to forge or
 * tamper with the append-only log recording its own task's events by writing
 * into a `logs.folder` that happens to resolve there. Falls back to
 * `defaultFolder`, the same as "no `logs` setting at all."
 */
/**
 * O3: a `logs.url` header referencing `${VAR_NAME}` whose named variable holds
 * no credential in the process environment — the one place
 * `resolveLogsHeaderValues` substitutes it from — so the check and the delivery
 * it gates can never disagree about whether a credential exists.
 *
 * An absent OR empty variable is the same signal: GitHub Actions sets a
 * secret-backed env var to an empty string for a fork pull request (the secret
 * is withheld, never the variable), and an empty value is no credential either.
 * A destination with no headers at all (no credential concept) never trips this
 * — there is nothing to be missing.
 */
export function logsCredentialMissing(headers: Record<string, string> | undefined, env: NodeJS.ProcessEnv): boolean {
  if (!headers) return false
  const varPattern = /\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g
  for (const value of Object.values(headers)) {
    for (const match of value.matchAll(varPattern)) {
      const name = match[1] as string
      if (env[name]) continue
      return true
    }
  }
  return false
}

export function resolveLogDestinationFrom(input: {
  localSettings: UntrustedSettings
  trustAnchorSettings: UntrustedSettings | null
  unattended: boolean
  env: NodeJS.ProcessEnv
  defaultFolder: string
  repoRoot?: string | null
  folderOnly?: boolean
}): ResolvedLogDestination {
  const branch = input.trustAnchorSettings
  if (input.localSettings.get('logs') === false || (input.unattended && branch?.get('logs') === false)) {
    return { kind: 'none', reason: 'logs: false disables Log recording' }
  }

  // O6: a confined dispatch cannot write the real log folder
  // (`<runtimeDir>/logs/…`, outside its granted worktree/scratch) nor reach a
  // log server, so its `log()` calls died with "log outbox target could not
  // be opened". When the driver stages a spool directory inside the granted
  // scratch (`VINAYA_LOG_SPOOL_DIR`, `dispatch.ts`), `log()` appends there
  // instead — a real, writable folder — and the driver drains it to the real
  // destination AFTER the turn, from outside the sandbox (`drainLogSpool`).
  // This wins over every branch below: inside the boundary neither a server
  // nor the real folder is reachable, and the spool is where delivery is
  // handed back to the trusted driver.
  const spoolDir = input.env.VINAYA_LOG_SPOOL_DIR
  if (spoolDir !== undefined && spoolDir.trim() !== '') {
    return { kind: 'folder', folder: spoolDir }
  }
  const local = resolveLogsSetting(logsOf(input.localSettings))
  const anchor = branch === null ? null : logsOf(branch)
  let effective: LogsDestination | null = null
  // Set only when an unattended run declared a `logs.url` server destination
  // the trust-anchor gate then refused — the one case O2 exists to make
  // visible. A matched url returns a server below and carries none; a
  // local folder, or no local setting at all, carries none either.
  let fallbackReason: FolderFallbackReason | undefined
  if (input.unattended) {
    if (local) {
      effective = resolveTrustAnchorLogsDestination(local, anchor)
      if (effective === null && 'url' in local) {
        // `null` trust-anchor config means the default branch's config could
        // not be read at all (offline/unauthenticated/timed-out `gh`, or no
        // file there); a NON-null one that still refused means it was read and
        // does not declare this url. The two are different incidents with
        // different fixes, so they are named apart rather than collapsed.
        fallbackReason =
          branch === null
            ? { kind: 'anchor-unreadable', intendedUrl: local.url }
            : { kind: 'anchor-mismatch', intendedUrl: local.url }
      }
    } else {
      effective = resolveLogsSetting(anchor)
    }
  } else {
    effective = local
  }
  if (input.folderOnly || input.env[LOG_FOLDER_ONLY_ENV] === '1') {
    const folder =
      effective && 'folder' in effective && !isInsideRepo(effective.folder, input.repoRoot)
        ? effective.folder
        : input.defaultFolder
    return { kind: 'folder', folder }
  }
  // O3: a CI job never falls back to a folder — an ephemeral runner's own
  // disk dies with the job, so a folder there is not a real destination, it
  // is a silent no-op wearing delivery's clothes. CI delivers to a
  // configured server or it records nothing and says so (Linear "Tech
  // spec — The Vinaya Log" rev 8, § 4, Diagram K); it is never told apart
  // from an ordinary unattended caller by anything but this host check,
  // since the trust-anchor gate above already applies identically to both.
  if (hostFromEnv(input.env) === 'ci') {
    if (effective && 'url' in effective) {
      if (logsCredentialMissing(effective.headers, input.env)) {
        return {
          kind: 'none',
          reason:
            'a logs.url server destination is configured, but this job holds no delivery credential (a fork pull request, or a missing repository secret)'
        }
      }
      return { kind: 'server', url: effective.url, headers: resolveLogsHeaderValues(effective.headers, input.env) }
    }
    return {
      kind: 'none',
      reason: 'no server destination is configured for CI delivery (vinaya.config.json logs.url)'
    }
  }
  if (effective && 'url' in effective) {
    return { kind: 'server', url: effective.url, headers: resolveLogsHeaderValues(effective.headers, input.env) }
  }
  if (effective && 'folder' in effective && isInsideRepo(effective.folder, input.repoRoot)) {
    effective = null
  }
  const folder = effective && 'folder' in effective ? effective.folder : input.defaultFolder
  return fallbackReason ? { kind: 'folder', folder, fallbackReason } : { kind: 'folder', folder }
}

/**
 * The real resolution behind `LogSinkDeps.resolveLogDestination` — the
 * real-IO wrapper `resolveLogDestinationFrom` above needs (config reads, the
 * trust-anchor network read, the per-repository default folder).
 *
 * Unlike `run-paths.ts`'s own `resolveRuntimeDirUncached`, the trust-anchor
 * read here cannot be gated on whether `logs` is configured LOCALLY: a
 * working tree that OMITS the setting is precisely the case this destination
 * must still catch (see `resolveLogDestinationFrom`'s own doc comment),
 * so the anchor is read for
 * every unattended caller regardless of what the local config says. Already
 * bounded to one read per process either way — `createLogSink`'s own
 * `context()` calls this function once, into its memoized `contextCache`, so
 * the round trip this function's caller can no longer skip still happens at
 * most once per sink instance.
 */
// The default branch's config cannot change within one process, so a read that
// ANSWERED is kept once per process PER REPOSITORY, not once per sink: the loop
// driver alone holds several sinks (its own, one per dispatched role, the
// module default), and each extra read is one more child process whose exit
// the pinned Bun can lose. Keyed by the resolved repository root the sink
// already carries, so a process that logs from two repositories — a `bun:test`
// runner loading many test files, each driving its own fixture repository —
// reads each repository's config exactly once (O3) and never serves one
// repository's config to another (O1). A `null` root (a directory in no git
// repository at all) keys one shared slot, where the trust-anchor read answers
// `null` regardless of where it ran, so no two such directories can cross.
//
// A read that MISSED (`null`: offline, unauthenticated, slower than its
// deadline) is not kept for the process the way an answer is — one slow `gh`
// at startup used to decide the whole run's destination. The miss is served
// from the cache until `LOG_DESTINATION_ANCHOR_RETRY_INTERVAL_MS` has passed
// since it settled; the next ask after that starts one fresh read, at most
// `LOG_DESTINATION_ANCHOR_MAX_RETRIES` of them per repository, so a run with no
// network spawns a handful of `gh` children, never one per event. Once the
// retries are spent the miss is final: today's fallback.

/** How long a missed trust-anchor read is served from the cache before the next ask reads again — and how often a sink on an `anchor-unreadable` fallback re-resolves its destination (`createLogSink`). */
export const LOG_DESTINATION_ANCHOR_RETRY_INTERVAL_MS = 30_000

/** Fresh reads a missed trust-anchor read gets per repository after the first, and re-resolutions a sink makes after its first; past this the fallback stands for the process. */
export const LOG_DESTINATION_ANCHOR_MAX_RETRIES = 5

type TrustAnchorSlot = { reading: Promise<UntrustedSettings | null>; retries: number; missedAt: number | null }

/**
 * The per-repository trust-anchor cache behind `processTrustAnchor`, built
 * from its read and its clock so the retry rule is testable without `gh`: an
 * answer is served for the cache's life, a read in flight is shared, and a
 * miss is served until its retry is due (above). Never rejects — a read that
 * throws counts as a miss.
 */
export function createTrustAnchorCache(
  read: () => Promise<UntrustedSettings | null>,
  now: () => number = Date.now,
  bounds: { retryIntervalMs: number; maxRetries: number } = {
    retryIntervalMs: LOG_DESTINATION_ANCHOR_RETRY_INTERVAL_MS,
    maxRetries: LOG_DESTINATION_ANCHOR_MAX_RETRIES
  }
): { get: (repoRoot: string | null) => Promise<UntrustedSettings | null>; clear: () => void } {
  const slots = new Map<string | null, TrustAnchorSlot>()
  const start = (repoRoot: string | null, retries: number): Promise<UntrustedSettings | null> => {
    const slot: TrustAnchorSlot = {
      reading: Promise.resolve()
        .then(read)
        .catch(() => null),
      retries,
      missedAt: null
    }
    slots.set(repoRoot, slot)
    // Registered before any caller's own continuation, so a caller that sees
    // this miss already finds it timestamped.
    slot.reading.then((config) => {
      if (config === null) slot.missedAt = now()
    })
    return slot.reading
  }
  return {
    get: (repoRoot) => {
      const slot = slots.get(repoRoot)
      if (slot === undefined) return start(repoRoot, 0)
      if (slot.missedAt === null) return slot.reading
      if (slot.retries >= bounds.maxRetries || now() - slot.missedAt < bounds.retryIntervalMs) return slot.reading
      return start(repoRoot, slot.retries + 1)
    },
    clear: () => slots.clear()
  }
}

const processTrustAnchorByRepo = createTrustAnchorCache(safeLoadTrustAnchorConfig)
function processTrustAnchor(repoRoot: string | null): Promise<UntrustedSettings | null> {
  return processTrustAnchorByRepo.get(repoRoot)
}

/**
 * The default branch's settings as a synchronous caller reads them, once per repository root for the process: the
 * local-copy place opens handles synchronously, so an unattended process's off switch cannot wait on the async read.
 * `null` when the settings cannot be read; the read prints nothing, whatever it meets.
 */
const defaultBranchSettingsByRepo = new Map<string | null, UntrustedSettings | null>()
function defaultBranchSettingsNow(repoRoot: string | null): UntrustedSettings | null {
  if (defaultBranchSettingsByRepo.has(repoRoot)) return defaultBranchSettingsByRepo.get(repoRoot) ?? null
  let settings: UntrustedSettings | null
  try {
    settings = loadDefaultBranchSettings({ quiet: true })
  } catch {
    settings = null
  }
  defaultBranchSettingsByRepo.set(repoRoot, settings)
  return settings
}

/**
 * Test-only: drops every memoized default-branch config so the next unattended
 * `log()` reads it again, from the working directory in force then.
 *
 * With the cache keyed by repository root (`processTrustAnchorByRepo`), a
 * process logging from two repositories already keeps their configs apart, so
 * nothing depends on calling this any more — the cross-repository leak it once
 * guarded against (an earlier file's checkout config served to a later file's
 * fixture repository) is closed at the cache itself. It stays exported and
 * working for a test that still wants a clean slate for its own reasons, next
 * to `run-paths.ts`'s `resetRuntimeDirCache`.
 */
export function resetTrustAnchorConfigMemo(): void {
  processTrustAnchorByRepo.clear()
  defaultBranchSettingsByRepo.clear()
}

/**
 * The runtime folder log records are kept under. With a broken settings file the folder it names cannot be read, so
 * records go to the repository's default one and are kept there, never dropped.
 */
async function logRuntimeDir(repo: RepoRef | null): Promise<string> {
  try {
    return await runtimeDirForRepoAsync(repo)
  } catch (error) {
    if (error instanceof InvalidConfigError) return defaultRuntimeDir(repo)
    throw error
  }
}

async function defaultResolveLogDestination(
  repo: RepoRef | null,
  env: NodeJS.ProcessEnv,
  folderOnly = false
): Promise<ResolvedLogDestination> {
  const localSettings = readSettingsIfValid()
  // THIS process's own classification, never the event env's: `dispatchRole`
  // hands its sink a synthetic env carrying the CHILD's `VINAYA_ROLE` for
  // attribution, and reading trust from that would treat an attended parent
  // as unattended — a forge read on every dispatch the parent logs.
  const unattended = isUnattendedProcess(process.env)
  // Resolved once and used for both the trust-anchor cache key and the
  // inside-the-repo folder refusal, so the config cached under this root is the
  // one read for it.
  const repoRoot = repoRootSync()
  const destination = resolveLogDestinationFrom({
    localSettings,
    folderOnly,
    trustAnchorSettings: unattended ? await processTrustAnchor(repoRoot) : null,
    unattended,
    env,
    defaultFolder: join(await logRuntimeDir(repo), 'logs'),
    repoRoot
  })
  return withoutRealServerInTests(destination)
}

/**
 * The destination `logSync` falls back to when the process is ending before
 * its sink resolved one — synchronous, and built only from what needs no
 * process and no network: the environment, the working tree's own
 * `vinaya.config.json`, and the filesystem walk `repoRootSync` makes.
 *
 * A CI host records nothing: a folder there is no destination (the same rule
 * `resolveLogDestinationFrom` applies), and a server cannot be confirmed
 * without the default branch's config. Anywhere else the event goes to the
 * folder `log()` itself falls back to when a server cannot be confirmed: the
 * working tree's own `logs.folder` for an attended caller, otherwise
 * `<runtimeDir>/logs` for an unresolved repository. A server is never chosen
 * here, even an attended caller's own: the queue a drain reads is named by
 * the repository, which this function cannot know without `git`, so a line
 * queued under `unresolved` would never be delivered, while a folder line is
 * delivered later by `vinaya log send`. A `logs.url` is therefore dropped
 * before the decision.
 */
export function unresolvedLogDestination(env: NodeJS.ProcessEnv): ResolvedLogDestination {
  const loaded = readSettingsIfValid()
  if (loaded.get('logs') === false) return { kind: 'none', reason: 'logs: false disables Log recording' }
  if (hostFromEnv(env) === 'ci') {
    return {
      kind: 'none',
      reason: 'the process ended before its log destination was resolved, and a CI job never records to a folder'
    }
  }
  const url = loaded.get('logs.url') as string | undefined
  if (url !== undefined) {
    const server = withoutRealServerInTests({ kind: 'server', url })
    if (server.kind === 'none') return server
  }
  // A server is never chosen here, and a file naming one names no folder, so the destination rule is asked with none.
  const localSettings = url === undefined ? loaded : settingsFrom(null)
  const unattended = isUnattendedProcess(process.env)
  const repoRoot = repoRootSync()
  const runtimeDir =
    process.env[RUNTIME_DIR_ENV_KEY] ||
    resolveRuntimeDir({ repo: null, localSettings: loaded, trustAnchorSettings: null, unattended, repoRoot })
  const defaultFolder = join(runtimeDir, 'logs')
  const resolved = resolveLogDestinationFrom({
    localSettings,
    trustAnchorSettings: null,
    unattended,
    env,
    defaultFolder,
    repoRoot
  })
  return resolved.kind === 'folder' ? resolved : { kind: 'folder', folder: defaultFolder }
}

/**
 * The destination an UNATTENDED run resolves for THIS repository, forced —
 * exactly what `defaultResolveLogDestination` computes, but with `unattended`
 * pinned `true` rather than read from `isUnattendedProcess(process.env)`, so
 * `vinaya log selftest` proves the review-loop's own delivery path even when a
 * human runs the self-test at a terminal (O1). It reuses the SAME memoized
 * trust-anchor read (`processTrustAnchor`), the SAME trust-anchor rule
 * (`resolveLogDestinationFrom` → `resolveTrustAnchorLogsDestination`), and the
 * SAME credential lookup (`resolveLogsHeaderValues`, inside
 * `resolveLogDestinationFrom`) — it never re-implements any of them.
 */
export async function resolveUnattendedLogDestination(
  env: NodeJS.ProcessEnv = process.env
): Promise<ResolvedLogDestination> {
  const resolved = await resolveRepoDefault()
  const repo = resolved && isSafeRepoSegment(resolved.owner) && isSafeRepoSegment(resolved.repo) ? resolved : null
  const repoRoot = repoRootSync()
  return resolveLogDestinationFrom({
    localSettings: readSettingsIfValid(),
    trustAnchorSettings: await processTrustAnchor(repoRoot),
    unattended: true,
    env,
    defaultFolder: join(await logRuntimeDir(repo), 'logs'),
    repoRoot
  })
}

/**
 * The RAW effective server `logs` setting an unattended run would honour — the
 * SAME trust-anchor decision `resolveUnattendedLogDestination` makes (sharing
 * its one memoized `processTrustAnchor` read), but returned BEFORE
 * `resolveLogsHeaderValues` substitutes `${VAR}` in the headers. `vinaya log
 * selftest` needs the un-substituted form to tell a genuinely-missing
 * credential (`logsCredentialMissing`) apart from a server that refused a
 * present one, and to name the variable to set — a substitution leaves only an
 * empty header, which `Bearer ` (scheme + empty) does not read back as empty.
 * `null` when a server is not the effective unattended destination.
 */
export async function resolveUnattendedServerSetting(): Promise<{
  url: string
  headers?: Record<string, string>
} | null> {
  const local = resolveLogsSetting(logsOf(readSettingsIfValid()))
  const branch = await processTrustAnchor(repoRootSync())
  const anchor = branch === null ? null : logsOf(branch)
  const effective = local ? resolveTrustAnchorLogsDestination(local, anchor) : resolveLogsSetting(anchor)
  return effective && 'url' in effective ? { url: effective.url, headers: effective.headers } : null
}

/**
 * O3: the one machine-local record of the LAST time an unattended run fell
 * back to the local folder although a server was configured — what `vinaya
 * doctor` reports as "last fallback: <time>, <reason>", so the cause survives
 * a launch path that keeps no standard error. Written beside the outbox under
 * the machine's Vinaya home, keyed by repository the same `<owner>-<repo>` way
 * the outbox is (`unresolved` when the remote could not be resolved), never in
 * the repository tree (doctrine forbids task state there).
 */
export type FolderFallbackRecord = {
  at: string
  reason: string
  intendedUrl: string
  kind: FolderFallbackReason['kind']
}

export function folderFallbackStatePath(repo: RepoRef | null, stateRoot: string = configProvider().homeDir): string {
  const dirName = repo ? `${repo.owner}-${repo.repo}` : 'unresolved'
  return join(stateRoot, 'fallback', `${dirName}.json`)
}

/** The last recorded folder fallback for `repo`, or `null` when none is recorded or the file cannot be read/parsed (doctor degrades to "no fallback recorded", never a throw). `stateRoot` defaults to the machine's Vinaya home; a test isolates it by passing its own. */
export function readFolderFallbackState(
  repo: RepoRef | null,
  stateRoot: string = configProvider().homeDir
): FolderFallbackRecord | null {
  try {
    const parsed = JSON.parse(readFileSync(folderFallbackStatePath(repo, stateRoot), 'utf8')) as unknown
    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      typeof (parsed as FolderFallbackRecord).at === 'string' &&
      typeof (parsed as FolderFallbackRecord).reason === 'string'
    ) {
      return parsed as FolderFallbackRecord
    }
    return null
  } catch {
    return null
  }
}

/**
 * O3: writes the fallback reason where the driver already writes its log
 * (the task's own `driver.log`, when the event names a task) AND into the
 * machine-local state file `vinaya doctor` reports — in addition to the
 * existing one-per-process standard-error line, which the launch path does not
 * keep. Best-effort throughout: a narration/state write must never break the
 * run it is narrating, the same posture every other append here takes.
 *
 * `runtimeDir` is the task's runtime directory (`driver.log` lives at
 * `<runtimeDir>/tasks-execution/<issue>/output/driver.log`); in the fallback
 * case it is exactly `dirname(destination.folder)`, since a refused `logs.url`
 * always falls back to the DEFAULT `<runtimeDir>/logs` folder, never a
 * configured one. `stateRoot` is the machine's Vinaya home. Both are passed by
 * the sink from values a test can inject, so the two writes are isolatable.
 */
export function recordFolderFallback(
  repo: RepoRef | null,
  issue: number | null,
  reason: FolderFallbackReason,
  now: Date,
  runtimeDir: string,
  stateRoot: string = configProvider().homeDir
): void {
  const message = describeFolderFallback(reason)
  if (issue !== null) {
    const { appendLoopLogLine, loopLogPathFor } = loopLog()
    appendLoopLogLine(loopLogPathFor(repo, issue, runtimeDir), `[log] ${message}`)
  }
  try {
    const record: FolderFallbackRecord = {
      at: now.toISOString(),
      reason: message,
      intendedUrl: reason.intendedUrl,
      kind: reason.kind
    }
    const path = folderFallbackStatePath(repo, stateRoot)
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
    writeFileSync(path, `${JSON.stringify(record)}\n`, { mode: 0o600 })
  } catch {
    // Best-effort — the stderr line and driver.log line already carry the reason.
  }
}

// `owner`/`repo` reach here from `VINAYA_REPO` or a parsed git remote URL —
// neither is re-validated upstream (the GitHub code-host adapter's parser
// permits `/` and `..`) before landing in a path this sink joins straight
// into `mkdirSync`/`openSync`. A crafted `VINAYA_REPO=owner/../../../../tmp/evil`
// must not steer the outbox outside itself, so a segment failing this check
// is treated exactly like a null `resolveRepo()` — the same "unresolved"
// fallback, never a value spliced unchecked into a filesystem path.
const SAFE_PATH_SEGMENT = /^[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?$/

function isSafeRepoSegment(segment: string): boolean {
  return SAFE_PATH_SEGMENT.test(segment) && !segment.includes('..')
}

/** `<owner>/<repo>` for a `--repo` argv element, or `null` when either segment is one this module refuses to pass anywhere (the same guard `meta.repo` already applies). */
function safeRepoSlug(repo: RepoRef | null): string | null {
  if (repo === null) return null
  return isSafeRepoSegment(repo.owner) && isSafeRepoSegment(repo.repo) ? `${repo.owner}/${repo.repo}` : null
}

/**
 * The local retry-queue outbox's own root, under the machine's Vinaya home —
 * no longer where `log()` delivers by default (that moved to a folder under
 * this repository's own `runtimeDir`, `defaultResolveLogDestination` above),
 * but still where `log()` itself appends first for a configured `logs.url`
 * server destination before draining (O2).
 *
 * Deliberately NOT under `runtimeDir` (`run-paths.ts`) even so: a retry
 * queue is machine-local plumbing, not one task's own run file, and two
 * repositories' identically-numbered tasks already share this same
 * `<owner>-<repo>` segmenting scheme without collision.
 * `harness/processes/vinaya-strict/integration/run-paths-only.test.ts` names this module as the single
 * exception to "no file outside `run-paths.ts` assembles a run-file path."
 */
export function telemetryOutboxRoot(): string {
  return join(configProvider().homeDir, 'outbox')
}

/**
 * The retry-queue outbox path `log()` itself appends to first for a
 * `logs.url` server destination (O2) — keyed by repo (or `unresolved`, never
 * a value from an unvalidated `resolveRepo()` result) and by Issue (or
 * `none`), never by PR (task 2, `harness/kernel/log/log.md`).
 */
export function outboxPathFor(
  deps: Pick<LogSinkDeps, 'outboxRoot'>,
  repo: { owner: string; repo: string } | null,
  issue: number | null,
  unattributedStream?: string
): string {
  const dirName = repo ? `${repo.owner}-${repo.repo}` : 'unresolved'
  const unattributed =
    unattributedStream !== undefined && isUnattributedStreamName(unattributedStream) ? unattributedStream : 'none'
  const fileName = `${issue ?? unattributed}.ndjson`
  return join(deps.outboxRoot(), dirName, fileName)
}

/**
 * O6: the driver's own after-turn delivery of a confined dispatch's spooled
 * log events, run from the TRUSTED controller, OUTSIDE the sandbox. A confined
 * child's `log()` appended to `spoolDir` (`VINAYA_LOG_SPOOL_DIR`, inside its
 * granted scratch) rather than the real `<runtimeDir>/logs/` folder it cannot
 * reach; this delivers THIS dispatch's own `<owner>-<repo>/<issue>.ndjson`
 * file's bytes verbatim to the same relative path under `destinationFolder`
 * (the real log folder the controller CAN write), so the events land exactly
 * where an unconfined run would have put them — the agent is never granted
 * write access to that folder itself. Returns the number of spool files
 * delivered (0 or 1). Never throws: a drain failure must never fail the turn
 * it is draining (the same honest-best-effort posture `log()` itself takes);
 * it is called after the child exits and before its scratch directory is
 * removed.
 *
 * OWN-PATH-ONLY: the driver delivers ONLY the one relative path its OWN
 * `(repo, issue)` names — the same leaf `log()`
 * resolves inside the child (`outboxPathFor`) — and ignores every OTHER file
 * the confined agent may have written into its writable spool scratch, whether
 * under another task's `<owner>-<repo>/<issue>` path or under any name at all.
 * Without this scope a compromised or prompt-injected confined agent could
 * write `log-spool/<any>/<any>.ndjson` (a plain-Bash-reachable writable path)
 * and have this trusted, unconfined driver append forged telemetry into
 * ANOTHER task's log file under the same repo — a confined-deputy
 * telemetry-integrity gap confinement had removed and an unconfined run never
 * had across tasks.
 *
 * SYMLINK-REFUSING: the spool lives inside the
 * agent's OWN granted scratch, so the confined agent could plant a symlink —
 * the spool root itself, the `<owner>-<repo>` directory, or the leaf file —
 * pointing OUTSIDE the spool, which would make this trusted, unconfined driver
 * read an arbitrary driver-readable host file and append it into the operator's
 * log folder (a confused deputy). The spool root must be a REAL directory, and
 * every path segment of the delivered leaf is resolved with `lstatSync` (NEVER
 * following a link): each intermediate segment must be a REAL directory and the
 * leaf a REAL regular file — any symlink, or any other non-regular entry,
 * refuses the drain. This is the same copy-never-symlink posture `isolation.md`
 * O7 already takes for Codex's `auth.json`. (No TOCTOU race: the agent's turn
 * has already ended when this runs, so no concurrent process can swap a checked
 * path.)
 */
export function drainLogSpool(
  spoolDir: string,
  destinationFolder: string,
  repo: { owner: string; repo: string } | null,
  issue: number | null
): number {
  // The spool root must itself be a REAL directory — never a symlink the agent
  // substituted for it (which the leaf lstat below would otherwise traverse
  // out of the spool). Anything else: refuse the whole drain.
  try {
    if (!lstatSync(spoolDir).isDirectory()) return 0
  } catch {
    return 0
  }
  // The ONE relative path this dispatch owns — the exact `<owner>-<repo>`
  // directory and `<issue>.ndjson` file `log()`'s folder destination
  // (`outboxPathFor`) wrote to inside the child. Nothing else is delivered.
  const dirName = repo ? `${repo.owner}-${repo.repo}` : 'unresolved'
  const fileName = `${issue ?? 'none'}.ndjson`
  const segments = [dirName, fileName]
  // Resolve each segment with `lstatSync`, never `statSync`: a symlink reports
  // as a symlink (isDirectory/isFile both false) and refuses the drain, never
  // resolved. Intermediate segments must be real directories, the leaf a real
  // regular file.
  let current = spoolDir
  for (const [i, segment] of segments.entries()) {
    current = join(current, segment)
    let stat: ReturnType<typeof lstatSync>
    try {
      stat = lstatSync(current)
    } catch {
      return 0
    }
    const isLeaf = i === segments.length - 1
    if (isLeaf ? !stat.isFile() : !stat.isDirectory()) return 0
  }
  try {
    const bytes = readFileSync(current)
    if (bytes.length === 0) return 0
    const target = join(destinationFolder, ...segments)
    mkdirSync(dirname(target), { recursive: true, mode: 0o700 })
    appendFileSync(target, bytes)
    return 1
  } catch {
    // Best-effort: a drain fault never fails the turn it is draining.
    return 0
  }
}

/**
 * The exact path THIS process's `log()` will append a `repo`/`issue` event
 * to — a folder destination's own `<repository>/<task>.ndjson`, or (a `url`
 * destination) the local retry queue it appends to before every drain.
 * Mirrors `log()`'s own destination resolution exactly, so a caller that
 * needs to poll for its own line landing (`dispatch.ts`'s `dispatchRole`,
 * the driver's `logEvents`) watches the SAME file `log()` actually
 * writes to, whichever destination is configured. Not memoized — callers
 * that need this call it once per process, not once per event. Takes the
 * same required branch-to-Issue reader a sink does, and is refused without
 * one (`requireBranchIssueResolver`).
 */
export async function resolveLogAppendPath(
  repo: { owner: string; repo: string } | null,
  issue: number | null,
  overrides: Partial<Pick<LogSinkDeps, 'resolveLogDestination' | 'outboxRoot' | 'env' | 'cwd' | 'shareBranchIssue'>> &
    Pick<LogSinkDeps, 'resolveBranchIssue'>
): Promise<string> {
  requireBranchIssueResolver(overrides?.resolveBranchIssue, 'resolveLogAppendPath')
  const deps = { ...defaultDeps(), ...overrides }
  const destination = await deps.resolveLogDestination(repo, deps.env())
  const root = destination.kind === 'folder' ? destination.folder : deps.outboxRoot()
  // Nothing is recorded for this process, so nothing is attributed either:
  // the same rule `log()` applies one step earlier, and the reason a job
  // deliberately holding no delivery credential spends no `git` read and no
  // credentialed `gh` call here: this check comes before every read below,
  // in the same order `log()` keeps.
  if (destination.kind === 'none') return outboxPathFor({ outboxRoot: () => root }, repo, issue)
  // The branch fallback decides which FILE an event lands in, so this
  // mirror has to make the same decision or it stops naming the file
  // `log()` writes — a caller polling for its own line would watch
  // `none.ndjson` while the sink wrote `<branch issue>.ndjson`, and a
  // confined caller would grant the sandbox one exact file while its child
  // appended to another. Same condition `log()`
  // applies: only when the caller named no issue AND the environment names
  // no task, and only for a process where the fallback is on at all.
  const branchIssue =
    issue === null && !deps.env().VINAYA_TASK && branchIssueFallbackEnabled
      ? await branchIssueRead(
          `${deps.cwd()}\u0000${safeRepoSlug(repo) ?? ''}`,
          () => overrides.resolveBranchIssue(safeRepoSlug(repo)),
          overrides.shareBranchIssue === true
        )
      : null
  return outboxPathFor({ outboxRoot: () => root }, repo, issue ?? branchIssue)
}

/**
 * A test file running in this very process (Bun's test runner) sends nothing to a Log server off this machine: its
 * records are fixtures, and they stay out of the real Log even where the run kept a credential. A server on this
 * machine is a test's own.
 */
export function withoutRealServerInTests(
  destination: ResolvedLogDestination,
  main: string = typeof Bun === 'undefined' ? '' : Bun.main
): ResolvedLogDestination {
  if (destination.kind !== 'server' || !/\.(test|spec)\.[cm]?[jt]sx?$/.test(main)) return destination
  const host = URL.canParse(destination.url) ? new URL(destination.url).hostname : ''
  if (['localhost', '127.0.0.1', '[::1]'].includes(host)) return destination
  return { kind: 'none', reason: 'a test run sends nothing to a Log server off this machine' }
}

function hostFromEnv(env: NodeJS.ProcessEnv): Host {
  if (env.GITHUB_ACTIONS) return 'ci'
  if (env.VINAYA_HOST === 'hook') return 'hook'
  if (env.VINAYA_HOST === 'loop') return 'loop'
  return 'cli'
}

// One visible warning per PROCESS, not per sink: `warnOnce`'s own flag lives
// in each `createLogSink` closure, and `dispatchRole` and the loop driver
// build a fresh sink per call inside one long-running process, so a
// persistently broken destination would otherwise warn once per dispatch.
// Gated here, on the real stderr write every default-deps sink shares; a test
// that injects its own `stderr` gets an isolated writer this never touches.
// The one exception is the line a drain writes to count lost records
// (`always`): it is written whatever came before, and it never sets the flag,
// so it changes neither whether nor which first warning this process writes.
let warnedThisProcess = false
function defaultStderr(message: string, opts?: { always?: boolean }): void {
  if (opts?.always === true) {
    process.stderr.write(message)
    return
  }
  if (warnedThisProcess) return
  warnedThisProcess = true
  process.stderr.write(message)
}

/**
 * Whether ANY sink in this process may fall back to the checked-out branch
 * for an event that names no task.
 *
 * On by default: the process this feature exists for is a one-task one — a
 * `vinaya check` run by the pre-push hook or by CI, on a task's branch, with
 * no `VINAYA_TASK` anywhere. A process that serves SEVERAL tasks in one
 * lifetime is the opposite case and turns it off (`setBranchIssueFallback(
 * false)`): `vinaya task-tools serve` holds calls for different tasks in
 * flight, runs in the MAIN checkout, and emits events that carry no task by
 * design (the broker's own Operator-channel `authenticate-invocation`
 * lines, including its refusals of forged invocations). Letting those fall
 * back would file them under whatever unrelated task the main checkout
 * happens to be on — and the answer is memoised, so one early lookup would
 * fix that wrong Issue for the life of the server, surviving every branch
 * switch. `issue: null` is the honest record there.
 */
let branchIssueFallbackEnabled = true

/**
 * The branch answer, memoised for the PROCESS rather than for one sink, keyed
 * by the directory it was read from.
 *
 * Per-sink was the earlier bound, and it was one lookup short of the claim
 * this doctrine makes: a process builds several sinks — the module-level
 * default one, the loop driver's, a cancel's, one per `dispatchRole` call
 * whose own synthetic env drops `VINAYA_TASK` — so a process dispatching N
 * task-less roles paid N+1 `git rev-parse` reads and, on a tranche branch,
 * N+1 `gh` round trips, each against its own deadline. Keyed by `cwd`
 * because that is the only input the read has: two sinks reading the same
 * directory cannot
 * honestly disagree, and two reading different worktrees must not share.
 *
 * A branch switch inside one process's lifetime is therefore not observed —
 * which is exactly why a process that serves several tasks turns the whole
 * fallback off (`setBranchIssueFallback`) instead of relying on a re-read.
 */
const branchIssueByCwd = new Map<string, Promise<number | null>>()

/** The answers `branchIssueByCwd` has already settled, by the same key — what `logSync` reads, since it cannot await the promise. */
const branchIssueSettledByCwd = new Map<string, number | null>()

/**
 * The bounded read, shared across this process when its reader is the one a
 * sink factory marks as reading the real branch (`shareBranchIssue`), and
 * kept private when a caller injected its own.
 *
 * The distinction is not a test affordance: "what branch is checked out in
 * this directory" is a process-wide FACT, so the real read is shared, while
 * an injected reader is a caller's own seam whose answer is that caller's
 * alone — sharing it under a directory key would let one caller's stub decide
 * another's attribution (this is exactly how a shared key crossed two callers
 * in one test process and resolved a real Issue for a caller that had asked
 * for none).
 */
function branchIssueRead(key: string, read: () => Promise<number | null>, shared: boolean): Promise<number | null> {
  if (!shared) return withDeadline(Promise.resolve().then(read), LOG_CONTEXT_LOOKUP_DEADLINE_MS, null)
  const cached = branchIssueByCwd.get(key)
  if (cached !== undefined) return cached
  const reading = withDeadline(Promise.resolve().then(read), LOG_CONTEXT_LOOKUP_DEADLINE_MS, null)
  branchIssueByCwd.set(key, reading)
  reading.then((value) => branchIssueSettledByCwd.set(key, value))
  return reading
}

/** The checkout's `HEAD`, memoised for the PROCESS by directory — the same reasoning as `branchIssueByCwd`: a commit cannot change under one process's gate events, and a run of checks must not cost a `git` call each. */
const headShaByCwd = new Map<string, Promise<string | null>>()

/** The commits `headShaByCwd` has already settled — `branchIssueSettledByCwd`'s counterpart. */
const headShaSettledByCwd = new Map<string, string | null>()

/** The bounded `HEAD` read: shared across this process when it is the REAL read, private when a caller injected its own (`branchIssueRead`'s reasoning). */
function headShaRead(key: string, read: () => Promise<string | null>, shared: boolean): Promise<string | null> {
  if (!shared) return withDeadline(Promise.resolve().then(read), LOG_CONTEXT_LOOKUP_DEADLINE_MS, null)
  const cached = headShaByCwd.get(key)
  if (cached !== undefined) return cached
  const reading = withDeadline(Promise.resolve().then(read), LOG_CONTEXT_LOOKUP_DEADLINE_MS, null)
  headShaByCwd.set(key, reading)
  reading.then((value) => headShaSettledByCwd.set(key, value))
  return reading
}

const execFileAsync = promisify(execFile)

/** `git -C <cwd> rev-parse HEAD` — the full 40-character commit id, or `null` when `git` fails or answers anything else (never a branch name or a guess). An async child, like every other read behind the sink. */
export async function resolveHeadSha(cwd: string): Promise<string | null> {
  try {
    const out = (await execFileAsync('git', ['-C', cwd, 'rev-parse', 'HEAD'], { encoding: 'utf8' })).stdout.trim()
    return /^[0-9a-f]{40}$/.test(out) ? out : null
  } catch {
    return null
  }
}

/** Set once, at a process's own entry point, before it builds any sink. */
export function setBranchIssueFallback(enabled: boolean): void {
  branchIssueFallbackEnabled = enabled
}

/**
 * Refuses a sink, or an append-path mirror, built with no branch-to-Issue
 * reader. The sink has no reader of its own to fall back on, and answering
 * "no Issue" in its place would silently file every task-less event under
 * `none` — so the missing dependency is named instead.
 */
function requireBranchIssueResolver(resolver: unknown, builder: string): void {
  if (typeof resolver !== 'function') {
    throw new Error(
      `${builder}: the resolveBranchIssue dependency is required — build Log sinks through the installed log sink factory, which supplies it`
    )
  }
}

/**
 * `resolveBranchIssue` is deliberately NOT one of these: the sink has no
 * reader of its own, so every caller supplies one (`requireBranchIssueResolver`).
 * `resolveHeadSha`'s real default has to follow the SINK's own `cwd`, which
 * only exists once the overrides are merged, so `createLogSink` binds it there.
 */
function defaultDeps(): Omit<LogSinkDeps, 'resolveBranchIssue' | 'resolveHeadSha'> {
  return {
    readSettings: () => readSettingsIfValid(),
    outboxRoot: () => join(configProvider().homeDir, 'outbox'),
    home: () => homedir(),
    hostname: () => osHostname(),
    cwd: () => process.cwd(),
    now: () => new Date(),
    env: () => process.env,
    resolveRepo: (options) => resolveRepoDefault(undefined, options),
    vinayaVersion: () => 'unknown',
    stderr: defaultStderr,
    inputVersions: () => undefined,
    resolveLogDestination: defaultResolveLogDestination,
    unresolvedLogDestination
  }
}

// `O_NOFOLLOW` makes the kernel refuse an open through a symlink outright
// (`ELOOP`) instead of trusting a separate `lstatSync` taken a moment
// earlier — the same TOCTOU class `metering-io-guard.ts` closes on the read
// side (open-then-`fstat`, never stat-then-open). `O_NONBLOCK` is defensive
// against a planted FIFO: opening one for writing in blocking mode waits for
// a reader that may never come.
const APPEND_OPEN_FLAGS =
  fsConstants.O_WRONLY | fsConstants.O_APPEND | fsConstants.O_CREAT | fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK

function guardedAppendOpen(path: string): number | undefined {
  try {
    return openSync(path, APPEND_OPEN_FLAGS, 0o600)
  } catch {
    return undefined
  }
}

/**
 * One hardened append, with no rotation: the `0o700` directory, the
 * `O_NOFOLLOW`/`O_NONBLOCK` open, the `fstat` of the already-open descriptor
 * and the `0o600` mode `appendLine` below uses, minus the rotation only a
 * queue file wants. Returns `null` on success, or the reason it could not
 * write — never throws, and never decides for its caller what a failure
 * means. `log-webhook-drain.ts` writes the rejected file beside the queue
 * through this, so a line the storage contract cannot vouch for is kept with
 * exactly the hardening the queue itself carries rather than a second,
 * drifting copy of these flags.
 */
export function appendHardenedLine(path: string, line: string): string | null {
  try {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
    const fd = guardedAppendOpen(path)
    if (fd === undefined) return `target could not be opened (symlink, FIFO, or unwritable): ${path}`
    try {
      if (!fstatSync(fd).isFile()) return `target is not a regular file: ${path}`
      writeSync(fd, line)
    } finally {
      closeSync(fd)
    }
    return null
  } catch (err) {
    return err instanceof Error ? err.message : String(err)
  }
}

/**
 * Before a rotation overwrites `<name>.1.ndjson`, reads whatever that backup
 * currently holds and reports the identities about to be permanently
 * destroyed — an `OverflowDiagnostic` (the typed storage contract's own
 * shape, `harness/kernel/log/store.ts`) computed via that module's
 * `recordIdentity()`, the same identity function the fixture backend and the
 * flush's read-back share (O1). This is what O2's "retention and overflow
 * expose observable loss diagnostics" closes: the prior rotation overwrote
 * this slot with no record of what it held. No existing backup (the first
 * rotation ever, or one already reported and since re-rotated with nothing
 * new in between) reports nothing — there is nothing to lose. Identities are
 * capped in the printed message to keep one `warn` call bounded; `dropped`
 * itself is always the true, uncapped count.
 */
function reportRotationOverflow(backupPath: string, warn: (message: string) => void): void {
  let raw: string
  try {
    raw = readFileSync(backupPath, 'utf8')
  } catch {
    return
  }
  const lines = raw.split('\n').filter((l) => l.length > 0)
  if (lines.length === 0) return
  const droppedIdentities: string[] = lines.map((line, i) => {
    try {
      return recordIdentity(JSON.parse(line)) ?? `unreadable:${i}`
    } catch {
      return `unreadable:${i}`
    }
  })
  const diagnostic: OverflowDiagnostic = { reason: 'capacity', dropped: droppedIdentities.length, droppedIdentities }
  const shown = diagnostic.droppedIdentities.slice(0, 20)
  const more = diagnostic.dropped > shown.length ? `, +${diagnostic.dropped - shown.length} more` : ''
  warn(
    `vinaya: log outbox rotation is overwriting ${backupPath} — ${diagnostic.dropped} record(s) permanently lost: ${shown.join(', ')}${more}\n`
  )
}

/**
 * Appends `line` to `path`, hardened: `mkdirSync(dir, { recursive: true,
 * mode: 0o700 })`; opens with `O_NOFOLLOW` (refuses a symlink target
 * atomically, no separate stat-then-open race) and `fstat`s the already-open
 * descriptor — never re-resolves the path — to confirm a regular file and
 * read its live size for rotation. Rotates to `<name>.1.ndjson` (overwriting
 * an older one, reported first via `reportRotationOverflow`) when the live
 * file is already at the cap, then reopens fresh, still `O_NOFOLLOW`-guarded.
 * One `writeSync` + close. Never throws — every failure funnels into `warn`,
 * and its message is returned, so a caller can count the record the failure
 * cost; `undefined` when the line was written. A rotation overflow is no
 * such failure: it names its own lost records and the line is still written.
 */
function appendLine(path: string, line: string, warn: (message: string) => void): string | undefined {
  const refuse = (message: string): string => {
    warn(message)
    return message
  }
  try {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
    let fd = guardedAppendOpen(path)
    if (fd === undefined) {
      return refuse(
        `vinaya: log outbox target could not be opened (symlink, FIFO, or unwritable) — refusing: ${path}\n`
      )
    }
    let closed = false
    try {
      const stat = fstatSync(fd)
      if (!stat.isFile()) {
        return refuse(`vinaya: log outbox target is not a regular file — refusing to write: ${path}\n`)
      }
      if (stat.size > OUTBOX_MAX_BYTES) {
        closeSync(fd)
        closed = true
        const backupPath = path.replace(/\.ndjson$/, '.1.ndjson')
        reportRotationOverflow(backupPath, warn)
        renameSync(path, backupPath)
        const rotated = guardedAppendOpen(path)
        if (rotated === undefined) {
          return refuse(`vinaya: log outbox target could not be reopened after rotation — refusing: ${path}\n`)
        }
        fd = rotated
        closed = false
      }
      writeSync(fd, line)
    } finally {
      if (!closed) closeSync(fd)
    }
    return undefined
  } catch (err) {
    return refuse(`vinaya: log outbox write failed — ${err instanceof Error ? err.message : String(err)}\n`)
  }
}

/** What a sink is built from: any dependency may be overridden, and the branch-to-Issue reader must be given. */
export type LogSinkOverrides = Partial<LogSinkDeps> & Pick<LogSinkDeps, 'resolveBranchIssue'>

/** One Log sink: what `createLogSink` returns and what a log sink factory builds. */
export type LogSink = {
  log: (e: LogEventInput, attribution?: LaunchLogAttribution, opts?: LogOptions) => void
  logSync: (e: LogEventInput, opts?: LogSyncOptions) => void
  runId: string
  warmup: () => void
  drain: () => Promise<void>
  resetContext: () => void
}

/**
 * Builds one sink from its dependencies: every read defaults to the real one
 * (env, git, the resolved `logs` destination) except the branch-to-Issue
 * reader, which the caller must give — a sink factory gives its own. Refused
 * with an error naming `resolveBranchIssue` when it is missing.
 */
export function createLogSink(overrides: LogSinkOverrides): LogSink {
  requireBranchIssueResolver(overrides?.resolveBranchIssue, 'createLogSink')
  const deps: LogSinkDeps = {
    ...defaultDeps(),
    resolveHeadSha: () => resolveHeadSha(deps.cwd()),
    ...overrides
  }
  const runId = overrides.runId ?? (deps.env().VINAYA_RUN_ID || randomUUID())
  // Opaque per-process identifier (O1) — one per sink instance, same
  // lifetime as `runId`, but a distinct concept: `runId` correlates a
  // dispatch chain across processes, `processId` names exactly this one.
  const processId = randomUUID()
  let seq = 0
  let warned = false
  // O3: the driver.log line and the doctor state file are written at most
  // ONCE per process, like the stderr warning above — a persistently rerouted
  // run must not append a fresh line per event to its task's narration.
  let folderFallbackRecorded = false
  const warnOnce = (message: string): void => {
    if (warned) return
    warned = true
    try {
      deps.stderr(message)
    } catch {
      // never throw out of the warn path either
    }
  }
  // Records handed to `log` or `logSync` that a failure kept from both the
  // destination and its outbox since the last count line, and the first of
  // those failures. Counted per record, said only at drain (`reportLostRecords`).
  let lostRecords = 0
  let firstLossReason: string | undefined
  /** Counts one record a failure cost, keeping the first failure's reason. */
  const countLost = (message: string): void => {
    lostRecords++
    if (firstLossReason === undefined) firstLossReason = message.replace(/^vinaya: /, '').trimEnd()
  }
  /** Warns once, as every failure does, and counts the record the failure cost. */
  const lose = (message: string): void => {
    countLost(message)
    warnOnce(message)
  }
  /**
   * The drain's one line counting the records lost since the previous such
   * line — a count and the first failure's reason, never record content —
   * written only when one or more were lost. Never throws.
   */
  const reportLostRecords = (): void => {
    if (lostRecords === 0) return
    const count = lostRecords
    const reason = firstLossReason ?? 'unknown failure'
    lostRecords = 0
    firstLossReason = undefined
    try {
      deps.stderr(`vinaya: the log lost ${count} record(s) it could not write — first failure: ${reason}\n`, {
        always: true
      })
    } catch {
      // A count line that cannot be written never fails the drain.
    }
  }
  let doctrineCache: Promise<string> | undefined
  const doctrine = (): Promise<string> => {
    if (doctrineCache === undefined) {
      doctrineCache = withDeadline(
        deps.doctrineIdentity === undefined
          ? Promise.resolve(deps.vinayaVersion())
          : deps.doctrineIdentity(deps.cwd(), deps.vinayaVersion()),
        LOG_CONTEXT_LOOKUP_DEADLINE_MS,
        deps.vinayaVersion()
      )
    }
    return doctrineCache
  }

  // The Issue the checked-out branch names — a shared reader
  // (`shareBranchIssue`) resolved at most ONCE per process per working
  // directory (`branchIssueByCwd`), its result (a `null` "this branch names
  // none" included) reused by every later event and by every other sink this
  // process builds, and only ever reached for by an event whose own
  // `VINAYA_TASK` is absent. A sink given a reader of its own keeps that
  // answer to itself — see `branchIssueRead`. Bounded here, at the one call
  // site, by the same deadline the shared context's own lookups carry: a
  // reader that is slow or fails costs one deadline for the whole process
  // and then answers `null` for good — never a per-event forge call, never a
  // dropped event.
  const readerIsReal = deps.shareBranchIssue === true
  let ownBranchIssue: Promise<number | null> | undefined
  let ownBranchIssueSettled: number | null = null
  const branchIssueOnce = (repo: RepoRef | null): Promise<number | null> => {
    // A process that serves several tasks answers `null` here without ever
    // reading a branch — see `setBranchIssueFallback`.
    if (!branchIssueFallbackEnabled) return Promise.resolve(null)
    const slug = safeRepoSlug(repo)
    const read = (): Promise<number | null> => deps.resolveBranchIssue(slug)
    if (readerIsReal) return branchIssueRead(`${deps.cwd()}\u0000${slug ?? ''}`, read, true)
    if (ownBranchIssue === undefined) {
      ownBranchIssue = branchIssueRead(deps.cwd(), read, false)
      ownBranchIssue.then((value) => {
        ownBranchIssueSettled = value
      })
    }
    return ownBranchIssue
  }
  // What `branchIssueOnce` has already answered, read without waiting: `null`
  // when the read never ran or has not settled — never a lookup of its own.
  const branchIssueIfSettled = (repo: RepoRef | null): number | null => {
    if (!branchIssueFallbackEnabled) return null
    if (!readerIsReal) return ownBranchIssueSettled
    return branchIssueSettledByCwd.get(`${deps.cwd()}\u0000${safeRepoSlug(repo) ?? ''}`) ?? null
  }

  // The commit a gate event was checked at — read lazily, only for a gate
  // event, once per process and directory (`headShaByCwd`); a sink given a
  // reader of its own keeps that answer to itself.
  const headShaReaderIsReal = overrides.resolveHeadSha === undefined
  let ownHeadSha: Promise<string | null> | undefined
  let ownHeadShaSettled: string | null = null
  const headShaOnce = (): Promise<string | null> => {
    if (headShaReaderIsReal) return headShaRead(deps.cwd(), deps.resolveHeadSha, true)
    if (ownHeadSha === undefined) {
      ownHeadSha = headShaRead(deps.cwd(), deps.resolveHeadSha, false)
      ownHeadSha.then((value) => {
        ownHeadShaSettled = value
      })
    }
    return ownHeadSha
  }
  const headShaIfSettled = (): string | null =>
    headShaReaderIsReal ? (headShaSettledByCwd.get(deps.cwd()) ?? null) : ownHeadShaSettled

  // `deps.resolveRepo()` (the real default is the GitHub code-host adapter's
  // `resolveRepo`) is called at most ONCE per sink, its result — including a
  // failed `null` — cached for every later `log()` call in this process.
  // `resolveRepo` itself deliberately does NOT cache a failure (a transient
  // git-remote lookup error should retry on the NEXT call, in ITS docs'
  // words) — correct for its own callers, wrong for a chokepoint every
  // check attempt now reaches once each: a process running `vinaya check
  // --all` calls `log()` once per check (dozens, `runChecks`'s own
  // per-check chokepoint), and a `cwd` outside any git repository makes
  // every one of those spawn its own `git remote get-url origin` subprocess
  // with its own 5s timeout — measured live, running many such processes
  // concurrently (the shape a CI matrix or a parallel test suite both take)
  // stalls indefinitely under the resulting fork/exec pressure, where the
  // otherwise-identical run without this per-check chokepoint completes in
  // seconds. A repo identity cannot change mid-process, so caching the
  // failure here is exactly as safe as caching the success already was.
  // The options are the first caller's: the warmup's quiet lookup, or a
  // first `log()` call's default one.
  let resolveRepoCache: ReturnType<LogSinkDeps['resolveRepo']> | undefined
  const resolveRepoOnce = (options?: { quiet?: boolean }): ReturnType<LogSinkDeps['resolveRepo']> => {
    if (resolveRepoCache === undefined) resolveRepoCache = options ? deps.resolveRepo(options) : deps.resolveRepo()
    return resolveRepoCache
  }

  // Resolved at most once per sink instance, from the FIRST resolved repo —
  // a `url` destination can cost a network read (`loadTrustAnchorConfigAsync`),
  // which an unattended run must not repeat on every single event (O4: "a
  // destination that cannot accept an event never … slows a run").
  //
  // Everything a line needs beyond its own event — the repo, the doctrine,
  // the destination — is resolved ONCE into this one shared context, and
  // every resolution step is asynchronous: nothing on `log()`'s path ever
  // blocks the event loop. That is load-bearing, not style. The first event
  // commonly lands while a batch of async children is still running
  // (`runChecks` logs each check as it finishes; the loop logs while its
  // roles run), and a synchronous spawn at that moment can swallow those
  // children's exit — neither 'close' nor 'exit' is delivered, and the
  // runner records a finished check as a timeout.
  // `tests/lib/log-sink-no-sync-spawn.test.ts` holds this: it makes every
  // synchronous spawn throw and requires a real line to land anyway.
  //
  // Every `log()` call awaits this SAME promise and then writes
  // synchronously, so lines land in call order.
  type SinkContext = { repo: RepoRef | null; doctrine: string; destination: ResolvedLogDestination }
  let contextCache: Promise<SinkContext> | undefined
  // The same context once it has settled, for `logSync`, which cannot await
  // it — `undefined` until the warm-up (or a first `log()`) has finished.
  let settledContext: SinkContext | undefined
  // The env the context was first resolved with, reused by a re-resolution
  // (below) so a retry decides the destination for the same caller.
  let contextEnv: NodeJS.ProcessEnv = {}
  const resolveDestination = async (repo: RepoRef | null, env: NodeJS.ProcessEnv): Promise<ResolvedLogDestination> =>
    deps.readSettings().get('logs') === false
      ? { kind: 'none', reason: 'logs: false disables Log recording' }
      : await deps.resolveLogDestination(repo, env, deps.folderOnly)
  const context = (): Promise<SinkContext> => {
    if (contextCache === undefined) {
      const env = deps.env()
      contextEnv = env
      contextCache = Promise.all([
        withDeadline(resolveRepoOnce(), LOG_CONTEXT_LOOKUP_DEADLINE_MS, null),
        doctrine()
      ]).then(async ([resolved, doctrineValue]) => {
        const repo = resolved && isSafeRepoSegment(resolved.owner) && isSafeRepoSegment(resolved.repo) ? resolved : null
        settledContext = { repo, doctrine: doctrineValue, destination: await resolveDestination(repo, env) }
        destinationRetryDueAt = deps.now().getTime() + LOG_DESTINATION_ANCHOR_RETRY_INTERVAL_MS
        return settledContext
      })
    }
    return contextCache
  }

  // A context settled on an `anchor-unreadable` fallback is not final: the
  // trust-anchor read that missed is retried (`createTrustAnchorCache`), and
  // this sink re-resolves its destination to see whether it answered. The
  // re-resolution runs in the background — started from a `log()` write, never
  // awaited by one — at most once per retry interval and
  // `LOG_DESTINATION_ANCHOR_MAX_RETRIES` times. Only a server answer switches
  // the destination: the memoized context is replaced, so every write that runs
  // after the switch lands in the server's retry queue, and since writes run
  // one at a time in call order (`writeChain`), the folder holds a prefix of
  // the run and the server the rest — none written twice. The folder's events
  // stay where they are for `vinaya log send`. Any other answer (another miss,
  // a mismatch, no `logs.url`) leaves the fallback as it was; a non-miss ends
  // the retries, since the cache keeps that answer for good.
  let destinationRetries = 0
  let destinationRetryDueAt = 0
  let destinationRetryInFlight = false
  const retryDestinationIfDue = (ctx: SinkContext): void => {
    if (ctx.destination.kind !== 'folder' || ctx.destination.fallbackReason?.kind !== 'anchor-unreadable') return
    if (destinationRetryInFlight || destinationRetries >= LOG_DESTINATION_ANCHOR_MAX_RETRIES) return
    if (deps.now().getTime() < destinationRetryDueAt) return
    destinationRetryInFlight = true
    destinationRetries++
    const generation = contextCache
    Promise.resolve()
      .then(() => resolveDestination(ctx.repo, contextEnv))
      .then(
        (destination) => {
          // A `resetContext()` in the meantime owns the context now.
          if (contextCache !== generation) return
          if (destination.kind === 'server') {
            settledContext = { ...ctx, destination }
            contextCache = Promise.resolve(settledContext)
            return
          }
          if (destination.kind !== 'folder' || destination.fallbackReason?.kind !== 'anchor-unreadable') {
            destinationRetries = LOG_DESTINATION_ANCHOR_MAX_RETRIES
          }
        },
        () => undefined
      )
      .finally(() => {
        destinationRetryInFlight = false
        destinationRetryDueAt = deps.now().getTime() + LOG_DESTINATION_ANCHOR_RETRY_INTERVAL_MS
      })
  }

  /**
   * Test-only: drops this sink's own memoized `context()` resolution, so its
   * next `log()`/`logSync()` call resolves the repo/doctrine/destination
   * again, from the env/cwd in force then — the same "memoized once per
   * process, reset for a clean slate" shape `resetTrustAnchorConfigMemo`
   * already gives the trust-anchor read below. Needed because `context()`
   * itself has no per-repository key the way `processTrustAnchorByRepo`
   * does: it resolves once for THIS sink instance's whole life, so a test
   * driving the bare default sink's `log()` twice, under two different
   * isolated worlds, would otherwise have its second call silently reuse the
   * first world's already-torn-down destination.
   */
  const resetContext = (): void => {
    contextCache = undefined
    settledContext = undefined
    destinationRetries = 0
  }

  // Every `url`-destination append schedules a drain of the local retry
  // queue right after it — chained onto this SAME promise, never fired
  // concurrently with a prior drain, so two drains can never race each
  // other's read-then-truncate of the identical queue file (Traps: "serialize
  // drains so order is preserved"). A failed drain leaves the queue holding
  // exactly what the server never acknowledged — whole, when the server was
  // unreachable from the first chunk; minus the chunks it did accept, when a
  // backlog was part-way delivered — and the NEXT event's own drain resumes
  // from that same head, so delivery catches back up in order once the server
  // is back, with no separate retry timer of this sink's own.
  let drainChain: Promise<void> = Promise.resolve()

  // O3: the set of `log()` calls whose write has not yet landed — `context()`
  // is asynchronous (the shared repo/doctrine/destination resolution above),
  // so an abrupt `process.exit()` between a `log()` call and its own
  // `.then()` continuation running would otherwise drop that event's write
  // entirely: `process.exit` tears the process down immediately, with no
  // microtask draining, unlike a normal fall-off-the-end-of-main exit (which
  // lets the event loop finish everything already scheduled). `drain()`
  // below is the loop's own answer — awaited ONCE at an abrupt exit, never
  // per event, so `log()` itself stays exactly as fire-and-forget as it was.
  const pendingWrites = new Set<Promise<void>>()

  // When this sink last handed a record to the registered writers (the run
  // recorder, through `routeEvent`), on the clock `registeredWriterTick`
  // keeps — `0` when it never has. `drain()` accepts only a pass over the
  // registered writers that started at or after it.
  let lastHandedAt = 0

  /** The tail of this sink's serialized writes — see `log()`'s own comment on why order is held here rather than by the shared context. */
  let writeChain: Promise<void> = Promise.resolve()

  // The drain is handed the queue file the event was just appended to, so it
  // empties exactly that file — this sink's own repository and outbox root —
  // with no second repository lookup of its own.
  const scheduleWebhookDrain = (queuePath: string, url: string, headers: Record<string, string> | undefined): void => {
    drainChain = drainChain
      .then(async () =>
        (await import('./client/log-webhook-drain.js')).drainOutboxToWebhook({ queuePath }, url, headers)
      )
      .then(() => undefined)
      .catch((err) => {
        warnOnce(
          `vinaya: log delivery to ${url} failed — queued in the local outbox, retried on the next event: ${err instanceof Error ? err.message : String(err)}\n`
        )
      })
  }

  /** What a call knows at the moment it is made — see `snapshot`. */
  type CallSnapshot = { host: Host; now: Date; seq: number; envFields: HeaderInput['env']; attributed: boolean }

  // Captured synchronously, as plain values, at the moment `log()` or
  // `logSync()` is called — never a live reference into `env` read later
  // inside `log()`'s `.then()`. The real `deps.env()` IS `process.env` itself
  // (one shared, mutable object across the whole process), and this module's
  // own callers set VINAYA_TASK/VINAYA_RUN for the duration of a single
  // `log()` call, then restore them (the driver's
  // `cancelDevReviewLoop`) — safe in a one-task-
  // per-process CLI, but the multi-tenant `vinaya task-tools serve` MCP
  // server (`task-tools/server.ts`) dispatches calls for DIFFERENT tasks
  // without awaiting each to completion before the next. Reading `env.*`
  // lazily inside the `.then()` would race: this call's own header could
  // pick up a CONCURRENT caller's task/run value if that caller's own
  // mutation lands between this synchronous call and the microtask
  // below. Snapshotting here closes that race regardless of what
  // `process.env` does afterward.
  const snapshot = (attribution?: LaunchLogAttribution): CallSnapshot => {
    const env = deps.env()
    return {
      attributed: attribution !== undefined,
      host: hostFromEnv(env),
      now: deps.now(),
      seq: seq++,
      envFields: {
        role: attribution?.role ?? env.VINAYA_ROLE,
        task: env.VINAYA_TASK,
        round: attribution ? String(attribution.round) : env.VINAYA_ROUND,
        pr: env.VINAYA_PR,
        // "Linked to the current run" —
        // a producer that structurally knows a broader run identity
        // (the dev-review-loop driver sets `VINAYA_RUN` to its own
        // `loop_id` once one exists) still wins; absent that, this
        // process's own `runId` — already the identity every event
        // this process emits shares via `meta.run_id` — is a truthful,
        // non-invented default rather than leaving the slot `null`
        // forever for want of a caller that never opts in.
        run: env.VINAYA_RUN || runId,
        attempt: attribution ? String(attribution.attempt) : env.VINAYA_ATTEMPT,
        parent: env.VINAYA_PARENT_EVENT,
        workRef: env.VINAYA_WORK_REF,
        flow: env.VINAYA_FLOW,
        flowVersion: env.VINAYA_FLOW_VERSION,
        runtime: env.VINAYA_RUNTIME,
        processId: env.VINAYA_PROCESS_ID,
        processVersion: env.VINAYA_PROCESS_VERSION,
        processDigest: env.VINAYA_PROCESS_DIGEST,
        runnerId: env.VINAYA_RUNNER_ID,
        runnerVersion: env.VINAYA_RUNNER_VERSION,
        source: env.VINAYA_SOURCE
      }
    }
  }

  /**
   * Everything after the lookups, shared by `log()` and `logSync()` so the two
   * can never build, validate, redact or place a line differently: the header,
   * the schema check, the redaction, and the one synchronous append. Only
   * `log()` asks for delivery (`deliver`) — `logSync` runs as the process
   * ends, where a drain started now would be cut off holding the queue's lock.
   */
  const writeEvent = (
    e: LogEventInput,
    call: CallSnapshot,
    ctx: SinkContext,
    branchIssue: number | null,
    headSha: string | null,
    deliver: boolean,
    unattributedStream?: string
  ): void => {
    const { repo, doctrine: doctrineValue, destination } = ctx
    if (destination.kind === 'none') {
      // O3: one visible line per process — never per event, which would
      // spam a CI job's output once per check — naming exactly why
      // nothing is being recorded (no server configured, or this job
      // holds no delivery credential). Never a failure: recording
      // nothing is the sanctioned outcome here, not a degraded one.
      warnOnce(`vinaya: not recording — ${destination.reason}\n`)
      return
    }
    if (destination.kind === 'folder' && destination.fallbackReason) {
      // O2: one visible line per process — never per event — naming why an
      // unattended run that DID configure a `logs.url` server is writing to
      // the local folder instead of that server, so the silent reroute the
      // Mac hit is never silent again. Delivery to the folder
      // still proceeds: falling back is a degraded outcome, not a failure,
      // and `vinaya log send` recovers the folder's events later.
      warnOnce(`vinaya: ${describeFolderFallback(destination.fallbackReason)}\n`)
    }
    const built = buildHeader({
      now: call.now,
      runId,
      seq: call.seq,
      repo: repo ? `${repo.owner}/${repo.repo}` : null,
      vinaya: deps.vinayaVersion(),
      doctrine: doctrineValue,
      host: call.host,
      hostname: deps.hostname(),
      env: call.envFields,
      branchIssue,
      eventId: randomUUID(),
      processId,
      revision: headSha,
      provenance: call.attributed ? 'parent_attributed' : deps.provenance,
      inputVersions: deps.inputVersions()
    })
    // A gate event names the commit it was checked at, omitted when the
    // commit cannot be resolved. No other family carries it here.
    const header = headSha === null ? built : { ...built, subject: { ...built.subject, sha: headSha } }
    // O3: keep the fallback reason where a launch path that discards
    // standard error still surfaces it — the task's own driver.log (when
    // the event names a task) and the state file `vinaya doctor` reports.
    // Done here, after the header names the issue, so the driver.log line
    // lands under the right task; guarded to once per process.
    if (destination.kind === 'folder' && destination.fallbackReason && !folderFallbackRecorded) {
      folderFallbackRecorded = true
      recordFolderFallback(
        repo,
        header.subject.issue,
        destination.fallbackReason,
        call.now,
        // The fallback always resolves the DEFAULT `<runtimeDir>/logs`
        // folder, so its parent is the task's runtime dir — where
        // `driver.log` lives.
        dirname(destination.folder),
        join(deps.home(), '.vinaya')
      )
    }
    // `header` spreads LAST: it carries the only trusted `meta`/`subject`
    // values (environment/remote/package/tree-derived), and `e`'s type
    // excludes those keys but a caller passing a wider-typed or `as any`
    // value could still smuggle a `meta`/`subject` property through —
    // TS's excess-property check only fires on a fresh object literal,
    // never on a variable. Spreading `header` second means a forged
    // field in `e` is always overwritten, never honored.
    const full = { ...e, ...header }
    const parsed = LogEventSchema.safeParse(full)
    if (!parsed.success) {
      lose(`vinaya: log() refused an invalid payload — ${parsed.error.issues[0]?.message ?? 'schema violation'}\n`)
      return
    }
    const redacted = redact(parsed.data, deps.home())
    const line = `${JSON.stringify(redacted)}\n`
    if (destination.kind === 'server') {
      // The local outbox is the retry queue for a server destination
      // (O2) — appended first, synchronously with every other
      // destination, THEN drained: the append itself never waits on
      // the network (Traps: "append locally first, drain
      // asynchronously").
      // A line that never reached the queue is lost; one queued behind a
      // failed delivery is not, its next attempt sends it.
      const queuePath = outboxPathFor(deps, repo, header.subject.issue)
      const refused = appendLine(queuePath, line, warnOnce)
      if (refused !== undefined) countLost(refused)
      if (deliver) scheduleWebhookDrain(queuePath, destination.url, destination.headers)
    } else {
      // Only a folder file is named by the caller's stream: a server's retry
      // queue stays keyed by Issue, the key its drain reads.
      const refused = appendLine(
        outboxPathFor({ outboxRoot: () => destination.folder }, repo, header.subject.issue, unattributedStream),
        line,
        warnOnce
      )
      if (refused !== undefined) countLost(refused)
    }
  }

  /** Whether the process wrote the event through the run's Log handle: no earlier-format line is written for it. */
  function routed(e: LogEventInput, repo: RepoRef | null): boolean {
    if (deps.routeEvent === undefined) return false
    try {
      const handed = deps.routeEvent(e, { runId, repository: repo ? `${repo.owner}/${repo.repo}` : undefined })
      // A record handed to a registered writer must be flushed by a pass
      // that starts after now — `drain()` asks for one no older than this.
      if (handed) lastHandedAt = registeredWriterTick()
      return handed
    } catch (err) {
      // The writer may have taken part of the record before it threw.
      lastHandedAt = registeredWriterTick()
      lose(`vinaya: the run record failed — ${err instanceof Error ? err.message : String(err)}\n`)
      return true
    }
  }

  function log(e: LogEventInput, attribution?: LaunchLogAttribution, opts: LogOptions = {}): void {
    try {
      const call = snapshot(attribution)
      const write = async (): Promise<void> => {
        const ctx = await context()
        if (routed(e, ctx.repo)) return
        // Never awaited: a due re-resolution of an `anchor-unreadable`
        // fallback runs beside this write, which lands where `ctx` says.
        try {
          retryDestinationIfDue(ctx)
        } catch {
          // A retry that cannot even start never costs this event its write.
        }
        // Checked BEFORE the branch lookup below, never after: a process
        // recording nothing must spend no `git rev-parse`, and above all
        // no credentialed `gh issue list`, resolving an attribution no
        // event will ever carry. The CI job deliberately built to hold no
        // delivery credential is
        // exactly the one that would otherwise pay that forge call on
        // every check it runs. `writeEvent` names why nothing is recorded.
        if (ctx.destination.kind === 'none') {
          writeEvent(e, call, ctx, null, null, true)
          return
        }
        // Only an event whose own snapshot carries no task asks the branch
        // what task this is; every `log()` call that does await the SAME
        // memoised promise. Call order is held by the write chain below,
        // not by this await, so an event that skips the lookup can never
        // overtake an earlier one that waited for it.
        const branchIssue = call.envFields.task ? null : await branchIssueOnce(ctx.repo)
        const headSha = e.kind === 'gate' ? await headShaOnce() : null
        writeEvent(e, call, ctx, branchIssue, headSha, true, opts.unattributedStream)
      }
      // Every event's write is queued behind the one before it, so the
      // outbox holds them in `log()` call order — the order `meta.seq`
      // already numbers them in. The shared `context()` promise used to
      // give that for free (one promise, continuations run in subscription
      // order), but it no longer can on its own: an event that names its
      // own task skips the branch lookup and would otherwise run a
      // microtask ahead of an earlier event that awaited it, landing its
      // line first with the higher `seq`. `log()` itself stays
      // fire-and-forget — nothing here is awaited by the caller — and one
      // failing write never stalls the chain, because each link catches
      // its own error before the next begins.
      const written: Promise<void> = writeChain.then(write).catch((err) => {
        lose(`vinaya: log() failed — ${err instanceof Error ? err.message : String(err)}\n`)
      })
      writeChain = written
      pendingWrites.add(written)
      written.finally(() => pendingWrites.delete(written))
    } catch (err) {
      lose(`vinaya: log() failed — ${err instanceof Error ? err.message : String(err)}\n`)
    }
  }

  /**
   * `log()` for a caller about to end the process: the line is on disk when
   * this returns. Nothing is awaited and nothing is spawned — the repository,
   * the doctrine and the destination are the ones this sink's shared context
   * already settled (its warm-up, or an earlier `log()`), and the branch's
   * Issue and a gate's commit are the ones an earlier lookup already
   * answered. What was never resolved is not guessed: `meta.repo` and
   * `subject.issue` are `null`, `meta.doctrine` is `unknown`, a gate carries
   * no commit, and the destination is `unresolvedLogDestination`'s — which
   * records nothing on a CI host. A server destination's line waits in the
   * local retry queue for the next drain; none is started here.
   */
  function logSync(e: LogEventInput, opts: LogSyncOptions = {}): void {
    try {
      const call = snapshot()
      let ctx =
        deps.readSettings().get('logs') === false
          ? {
              repo: null,
              doctrine: 'unknown',
              destination: { kind: 'none' as const, reason: 'logs: false disables Log recording' }
            }
          : settledContext
      if (ctx === undefined) {
        const destination =
          deps.readSettings().get('logs') === false
            ? { kind: 'none' as const, reason: 'logs: false disables Log recording' }
            : deps.unresolvedLogDestination(deps.env())
        if (destination.kind === 'folder' && !opts.quiet) {
          warnOnce(
            `vinaya: the process ended before its log destination was resolved — the event is written to ${destination.folder}; \`vinaya-log-send\` delivers it to a configured server later\n`
          )
        }
        ctx = { repo: null, doctrine: 'unknown', destination }
      }
      if (routed(e, ctx.repo)) return
      const branchIssue = ctx.destination.kind === 'none' || call.envFields.task ? null : branchIssueIfSettled(ctx.repo)
      const headSha = e.kind === 'gate' && ctx.destination.kind !== 'none' ? headShaIfSettled() : null
      writeEvent(e, call, ctx, branchIssue, headSha, false, opts.unattributedStream)
    } catch (err) {
      lose(`vinaya: logSync() failed — ${err instanceof Error ? err.message : String(err)}\n`)
    }
  }

  // Starts the shared context's resolution now instead of on this sink's
  // first `log()` call, so it is usually already settled by the time the
  // first event arrives. An optimisation only: every step of that
  // resolution is asynchronous, so starting it late never blocks anything.
  const warmup = (): void => {
    // `resolveRepo` (the GitHub code-host adapter) warns on this process's
    // stderr when the lookup fails (no git repo, or a repo with no
    // configured `origin`) — right for its user-facing callers, but this
    // warmup is background telemetry setup, and the noise would land on the
    // SAME stream a caller like `vinaya check` routes a check's own findings
    // through. So the warmup asks its own lookup to stay quiet. The
    // process's `console.warn` is never touched: a warning any other code
    // prints meanwhile still reaches its stream.
    resolveRepoOnce({ quiet: true }).catch(() => undefined)
    context().catch(() => undefined)
  }

  /**
   * O3: waits for every `log()` call still in flight — `pendingWrites` — to
   * finish landing (the synchronous `appendLine` a settled `context()`
   * triggers), then for the webhook retry-queue drain chain those writes may
   * have just scheduled to settle too. A single pass suffices: each
   * `pendingWrites` entry only resolves AFTER its own `.then()` body (which
   * calls `scheduleWebhookDrain` synchronously, when the destination is a
   * server) has already run, so by the time every entry has settled,
   * `drainChain` already reflects every drain this batch of writes
   * scheduled — no further writes are produced once a caller starts
   * draining, since `drain()` is only ever called on the way out. Never
   * called per event (Traps to avoid) — only once, from an abrupt exit path.
   * Once every write has landed, it flushes the registered writers (the run
   * recorder's local copy) through the one shared pass
   * (`flushRegisteredWriters`) — joining a pass already running only when it
   * started after this sink's last record reached them — and then writes the
   * one line counting the records lost since the previous such line, when
   * any were (`reportLostRecords`).
   */
  const drain = async (): Promise<void> => {
    if (pendingWrites.size > 0) await Promise.allSettled(Array.from(pendingWrites))
    await drainChain.catch(() => undefined)
    await flushRegisteredWriters(lastHandedAt)
    reportLostRecords()
  }

  return { log, logSync, runId, warmup, drain, resetContext }
}

/**
 * Builds a Log sink with every dependency its composition supplies — the
 * branch-to-Issue reader above all — from whatever the caller overrides. The
 * process's own sink factory is one; a composition root installs it as the
 * default sink's (`installDefaultLogSinkFactory`).
 */
export type LogSinkFactory = (overrides?: Partial<LogSinkDeps>) => LogSink

/** The default sink's slot: the installed factory, and the one sink it builds on first use. */
export type DefaultLogSinkSlot = {
  install: (factory: LogSinkFactory) => void
  /** The default sink, built from the installed factory on first use; refused with an error naming the missing factory when none is installed. */
  sink: () => LogSink
  /** The default sink if it has been built, `undefined` otherwise — never builds one. */
  built: () => LogSink | undefined
  runId: string
}

/**
 * A slot for one process-wide default sink, built lazily from the factory a
 * composition root installs, never at module load: this module names no
 * task model, so it cannot build a sink on its own. The sink is built with
 * `runId`, so building it late names the same run building it at load did.
 * Installing again replaces the factory but never a sink already built.
 */
export function createDefaultLogSinkSlot(runId: string): DefaultLogSinkSlot {
  let factory: LogSinkFactory | undefined
  let sink: LogSink | undefined
  return {
    install: (next) => {
      factory = next
    },
    sink: () => {
      if (sink !== undefined) return sink
      if (factory === undefined) factory = loadDeferredLogSinkFactory()
      if (factory === undefined) {
        throw new Error(
          'vinaya log: no default log sink factory is installed — the entry point calls installDefaultLogSinkFactory before anything logs'
        )
      }
      sink = factory({ runId })
      return sink
    },
    built: () => sink,
    runId
  }
}

// Read at module load, as the default sink's own construction used to read
// it: a driver that later sets `VINAYA_RUN_ID` for its children does not
// rename this process's own default-sink run.
const defaultSinkSlot = createDefaultLogSinkSlot(process.env.VINAYA_RUN_ID || randomUUID())

/**
 * Installs the factory the module-level default sink — and so `log`,
 * `logSync` — is built from, on first use. Called once by
 * each entry point (the CLI's, each process runner's) before any command or
 * run starts.
 */
export function installDefaultLogSinkFactory(factory: LogSinkFactory): void {
  defaultSinkSlot.install(factory)
}

/**
 * Test-only: drops the module-level default sink's own memoized `context()`
 * resolution — see `createLogSink`'s own `resetContext` doc comment for why
 * this is needed alongside `resetTrustAnchorConfigMemo`/`resetRuntimeDirCache`,
 * not replaced by either. Every direct caller of the bare `log()` export
 * (`task-tools/resume.ts`/`cancel.ts`, `runner.ts`, `effects.ts`, `broker.ts`,
 * `pause-resume.ts`) shares this ONE sink instance, so a test isolating its
 * own env/cwd for a SECOND such call still needs this reset — the first
 * call's already-resolved destination otherwise survives untouched. A
 * default sink not built yet has nothing to reset.
 */
export function resetDefaultLogSinkContext(): void {
  defaultSinkSlot.built()?.resetContext()
}

/**
 * The current process's own `run_id` — fixed once, for the process lifetime,
 * when this module loads (`VINAYA_RUN_ID` or a fresh `randomUUID()`), and
 * the `run_id` the default sink is built with.
 * the driver's `cancelDevReviewLoop` reads this to tell its OWN
 * fire-and-forget `log()` call apart from a concurrent, unrelated process
 * appending to the same outbox file at the same moment (a code-review
 * finding) — a bare "did the file grow" signal cannot make that distinction
 * on its own.
 */
export function currentRunId(): string {
  return defaultSinkSlot.runId
}

/**
 * The process's default sink, built from the installed factory; refused with an error naming
 * `installDefaultLogSinkFactory` when none is installed. The harness writes no earlier-format event through it;
 * tests of the sink itself use it to exercise the sink's own destination, queue and exit.
 */
export function defaultLogSink(): LogSink {
  return defaultSinkSlot.sink()
}

/**
 * Waits for every `log()` call the default sink has in flight to land on
 * its destination, then for any webhook drain those writes scheduled to
 * settle — O3, "no pending write is dropped because the process ended
 * first." `log()` itself stays fire-and-forget for every caller; this is
 * the ONE place a caller about to end the process (`process.exit`, never a
 * normal fall-off-the-end-of-main exit, which already lets pending
 * microtasks run) awaits the difference. Called once per abrupt exit, never
 * per event.
 *
 * The registered writers are flushed once: the default sink's own `drain()`
 * already runs that pass, and with no default sink built this runs it itself.
 */
export async function drainLogSink(): Promise<void> {
  const sink = defaultSinkSlot.built()
  if (sink !== undefined) await sink.drain()
  else await flushRegisteredWriters(registeredWriterClock)
}

const extraDrains = new Set<() => Promise<void>>()

/**
 * Adds a writer the process's one drain at exit also waits for, such as the
 * run recorder's. The same function registered twice is held once. Returns
 * the call that removes it again.
 */
export function registerLogDrain(drain: () => Promise<void>): () => void {
  extraDrains.add(drain)
  return () => {
    extraDrains.delete(drain)
  }
}

// The clock the shared pass over the registered writers is judged by: it
// moves on each time a sink hands a writer a record, so a pass that started
// at or after a record's tick is one that reaches that record.
let registeredWriterClock = 0

/** Moves the registered-writer clock on for a record just handed to a writer, and returns the record's tick. */
function registeredWriterTick(): number {
  registeredWriterClock += 1
  return registeredWriterClock
}

/** The pass over the registered writers now running, with the clock's reading when it started. */
let writerPass: { startedAt: number; done: Promise<void> } | undefined
/** The one pass queued behind the running one, for drains whose records reached the writers after it started. */
let trailingWriterPass: Promise<void> | undefined

function startWriterPass(): Promise<void> {
  const pass: { startedAt: number; done: Promise<void> } = {
    startedAt: registeredWriterClock,
    done: Promise.resolve()
  }
  pass.done = (async () => {
    for (const drain of extraDrains) await drain().catch(() => undefined)
  })().finally(() => {
    if (writerPass === pass) writerPass = undefined
  })
  writerPass = pass
  return pass.done
}

/**
 * Flushes every registered writer, for a drain whose last record reached
 * them at tick `since`. Drains that overlap in time share one pass: a pass
 * already running is joined when it started at or after `since`, so it
 * reaches that drain's records; otherwise one trailing pass is queued behind
 * it — at most one, shared by every drain that needs it. With no pass
 * running a fresh one starts, so a drain after an earlier one settled still
 * flushes whatever was written in between.
 */
function flushRegisteredWriters(since: number): Promise<void> {
  if (writerPass === undefined) return startWriterPass()
  if (writerPass.startedAt >= since) return writerPass.done
  trailingWriterPass ??= writerPass.done.then(() => {
    trailingWriterPass = undefined
    // A pass another drain started once the earlier one settled began after
    // every record this trailing pass was queued for.
    return writerPass?.done ?? startWriterPass()
  })
  return trailingWriterPass
}

/**
 * The OpenTelemetry address the harness's rule resolves for this process (recording off, trust anchor, CI credential):
 * the one rule behind every send of a local copy, whichever writer asks.
 */
export async function resolveProcessOtlpAddress(source: {
  readSettings: () => UntrustedSettings
  env: () => NodeJS.ProcessEnv
}): Promise<OtlpAddressDecision> {
  const { resolveOtlpAddress } = await import('./otlp-address.js')
  const unattended = isUnattendedProcess(process.env)
  return resolveOtlpAddress({
    localSettings: source.readSettings(),
    trustAnchorSettings: unattended ? await processTrustAnchor(repoRootSync()) : null,
    unattended,
    env: source.env()
  })
}

/**
 * Where this process's local copy of a repository's runs is kept, from the process's own settings; `undefined` when
 * recording is off. An unattended process reads the off switch from the default branch's settings, as its
 * OpenTelemetry address does, through one synchronous read the process keeps.
 */
export function processLocalCopyPlace(repository: string | undefined): LocalCopyPlace | undefined {
  const base = defaultDeps()
  const found = resolveLocalCopySettings(
    {
      home: base.home(),
      cwd: base.cwd(),
      handedRuntimeDir: base.env()[RUNTIME_DIR_ENV_KEY],
      unattended: isUnattendedProcess(process.env),
      defaultBranchLogs: () => {
        const branch = defaultBranchSettingsNow(repoRootSync())
        return branch === null ? null : { logs: branch.get('logs') }
      }
    },
    repository
  )
  return found === undefined ? undefined : { ...found, repository }
}

let processSender: LocalCopySender | undefined

/** The sender every process-level writer of a run's local copy shares: one address decision, one send at a time. */
export function processLocalCopySender(): LocalCopySender {
  processSender ??= createLocalCopySender({
    warn: (message) => void process.stderr.write(message),
    address: () => resolveProcessOtlpAddress(defaultDeps())
  })
  return processSender
}
