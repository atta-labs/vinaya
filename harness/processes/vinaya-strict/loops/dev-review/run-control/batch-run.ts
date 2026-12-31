import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  fsyncSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { readOtlpDocument } from '@attalabs/vinaya-log-sdk/reader'
import { connect, defaultRuntimeDir, type LogHandle, repoSegment } from '@attalabs/vinaya-log-sdk/writer'
import { resolveOriginRepo } from '@harness/kernel/adapters/code-host/github/resolve-repo'
import { repoRoot } from '@harness/kernel/connectors/git/diff-evidence'
import { syncDirectory } from '@harness/kernel/connectors/checkpoint/control-store/index'
import { processLocalCopyPlace } from '@harness/kernel/log/log-sink'
import { isSafeRepoSegment, runtimeDirForRepoAsync } from '@harness/kernel/run-paths'
import {
  loadConfigChecked,
  type VinayaConfig,
  withPersonalSettings
} from '@harness/workflow/integration/config/compose'
import { readIssueTitles } from '@harness/workflow/tools/plan-draft/check'
import { createForgeSource } from '@harness/workflow/tools/sources/forge-adapter'
import { DISPATCH_EFFORT_LEVELS, DISPATCH_EFFORT_REFUSAL } from '../dispatch/dispatch'
import {
  cleanEngineRevision,
  currentEngineSource,
  prepareDetachedEngineSource
} from '@harness/workflow/bin/run-lifecycle.js'
import {
  type BatchLogDelivery,
  type BatchSourceDeps,
  createDefaultBatchController,
  defaultBatchReadDeps,
  defaultForgeCommands,
  type EveryPlanDeps,
  runBatchProcess
} from './batch-controller'
import { createOtherLoops, createPlanReader, listOpenIssues, type QueueDeps, readQueue } from './batch-queue'
import {
  type BatchHandle,
  claimBatchProcess,
  handleOf,
  inheritedBatchLogFile,
  inheritedPublishedIssues,
  liveBatchRefusal,
  readLiveBatchProcess,
  releaseBatchProcess,
  startBatchInBackground
} from './batch-background'
import { type BatchRecord, EVERY_PLAN_BATCH, existingBatch, readBatchRecord, readUnfinishedBatch } from './batch-record'
import {
  BATCH_COPY_PREFIX,
  BATCH_HANDOVER_EXIT,
  type BatchCopy,
  removeLeftoversUnlessMoved,
  superviseBatchProcesses,
  takeSupervisor,
  writeHandoverRequest
} from './batch-source-copies'
import { recordStart, type StartRecorder, startAlreadyRecorded, startRefusalKind } from './start-refusal'
import { DEFAULT_BATCH_CAPACITY, startBatch, startEveryPlanBatch } from './batch-start'

type BatchRunInput = {
  tranche: string
  agent: 'claude' | 'codex'
  model?: string | undefined
  effort?: string | undefined
  capacity?: number
  /** Start the batch in its own session and hand its process back through `onBackground`. */
  background?: boolean
  /** The Issues `vinaya build` has just published, handed to the process a background start launches. */
  publishedIssues?: number[] | undefined
  /** The batch over every plan, whose `tranche` is the reserved name. */
  everyPlan?: boolean
}

/** The command a background start runs: this one, without the flag. */
export function foregroundArgv(input: BatchRunInput): string[] {
  return [
    'batch',
    'run',
    // The reserved name is never given as a plan: a record read back from disk carries it too.
    input.tranche === EVERY_PLAN_BATCH ? '--all' : input.tranche,
    '--agent',
    input.agent,
    ...(input.model ? ['--model', input.model] : []),
    ...(input.effort ? ['--effort', input.effort] : []),
    ...(input.capacity === undefined ? [] : ['--capacity', String(input.capacity)])
  ]
}

export async function resolveBatchRepo() {
  const resolved = await resolveOriginRepo()
  if (!resolved || !isSafeRepoSegment(resolved.owner) || !isSafeRepoSegment(resolved.repo)) {
    throw new Error('Cannot resolve a GitHub repository for this batch.')
  }
  const repo = { owner: resolved.owner.toLowerCase(), repo: resolved.repo.toLowerCase() }
  const target = process.env.VINAYA_REPO
  if (target && target.toLowerCase() !== `${repo.owner}/${repo.repo}`) {
    throw new Error(
      'VINAYA_REPO does not match the checkout origin. Run the batch command from the target repository checkout.'
    )
  }
  return repo
}

/** A transition uses a fresh SDK writer, so its first segment is the receipt for its one event. */
export function batchLogRecordExists(
  folder: string,
  repository: string | undefined,
  batchId: string,
  writerId: string
): boolean {
  const uuid = /^[0-9a-f-]{36}$/i
  if (!uuid.test(batchId) || !uuid.test(writerId)) return false
  const directory = join(folder, repoSegment(repository))
  const path = join(directory, `${batchId}~${writerId}~000000000000.logs.jsonl`)
  let fd: number
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw error
  }
  try {
    if (!fstatSync(fd).isFile()) return false
    const line = readFileSync(fd, 'utf8')
    if (
      !line.endsWith('\n') ||
      !readOtlpDocument(JSON.parse(line), path)?.some((event) => event.writerId === writerId)
    ) {
      return false
    }
    fsyncSync(fd)
    syncDirectory(directory)
    return true
  } finally {
    closeSync(fd)
  }
}

const SOURCE_INSTALL_TIMEOUT_MS = 180_000

const MODULE_FILE = fileURLToPath(import.meta.url)

/**
 * The checkout this process's code loads from, or undefined when it runs from a build: an installed package has no
 * loop source, and no folder around it is read as one.
 */
const SOURCE_ROOT = MODULE_FILE.endsWith('.ts') ? resolve(dirname(MODULE_FILE), '../../../../../..') : undefined

/** The environment key that carries the remote's URL to a replacement process, whose checkout has no `origin` remote. */
export const BATCH_SOURCE_ORIGIN_ENV = 'VINAYA_BATCH_SOURCE_ORIGIN'

/** The remote the batch reads its source from: the one a hand-over passed in, else the checkout's `origin`. */
export function batchSourceOrigin(root: string, env: NodeJS.ProcessEnv = process.env): string {
  const passed = env[BATCH_SOURCE_ORIGIN_ENV]
  if (passed) return passed
  return execFileSync('git', ['-C', root, 'remote', 'get-url', 'origin'], { encoding: 'utf8' }).trim()
}

/** The command that starts the replacement batch from a private checkout, with the same inputs and the same remote. */
export function replacementCommand(
  checkout: string,
  origin: string,
  input: BatchRunInput,
  record: Pick<BatchRecord, 'capacity' | 'model' | 'effort'>,
  env: NodeJS.ProcessEnv = process.env
): { argv: string[]; env: NodeJS.ProcessEnv } {
  const config = [
    ['--tsconfig-override', join(checkout, 'tsconfig.json')],
    ['--config', join(checkout, 'bunfig.toml')]
  ]
    .filter(([, path]) => existsSync(path as string))
    .map(([flag, path]) => `${flag}=${path}`)
  return {
    argv: [
      ...config,
      join(checkout, 'apps/cli/src/index.ts'),
      'batch',
      'run',
      input.tranche === EVERY_PLAN_BATCH ? '--all' : input.tranche,
      '--agent',
      input.agent,
      ...(record.model ? ['--model', record.model] : []),
      ...(record.effort ? ['--effort', record.effort] : []),
      '--capacity',
      String(record.capacity)
    ],
    env: { ...env, [BATCH_SOURCE_ORIGIN_ENV]: origin }
  }
}

/**
 * How a batch moves onto new loop source: the remote default branch's tip is read as the task driver reads it, and a
 * new tip is fetched into a private checkout, installed, and run as a batch process with the same inputs. That
 * process finds the existing batch record through `startBatch`, so it adopts the tasks already dispatched.
 * With no checkout named, a process that runs from a build has no source.
 */
export function defaultBatchSource(
  input: BatchRunInput,
  record: Pick<BatchRecord, 'capacity' | 'model' | 'effort'>
): BatchSourceDeps | undefined
export function defaultBatchSource(
  input: BatchRunInput,
  record: Pick<BatchRecord, 'capacity' | 'model' | 'effort'>,
  root: string,
  env?: NodeJS.ProcessEnv
): BatchSourceDeps
export function defaultBatchSource(
  input: BatchRunInput,
  record: Pick<BatchRecord, 'capacity' | 'model' | 'effort'>,
  root: string | undefined = SOURCE_ROOT,
  env: NodeJS.ProcessEnv = process.env
): BatchSourceDeps | undefined {
  if (root === undefined) return undefined
  const origin = () => batchSourceOrigin(root)
  // Read once, now: the process that waits for this one announces itself through the environment.
  const supervisor = takeSupervisor(env)
  // Read once, now: the checkout's HEAD may move later, but this process keeps running the code it loaded.
  let loaded: { revision: string } | { error: unknown }
  try {
    loaded = { revision: cleanEngineRevision(root) }
  } catch (error) {
    loaded = { error }
  }
  const loadedRevision = (): string => {
    if ('error' in loaded) throw loaded.error
    return loaded.revision
  }
  return {
    runningRevision: loadedRevision,
    currentTip: () => currentEngineSource(origin()),
    prepare: (tip) => {
      const control = mkdtempSync(join(tmpdir(), BATCH_COPY_PREFIX))
      let passedOn = false
      // Once the copy is passed on, the process that waits starts from it and removes it.
      const dispose = () => {
        if (!passedOn) rmSync(control, { recursive: true, force: true })
      }
      let detached: ReturnType<typeof prepareDetachedEngineSource>
      try {
        detached = prepareDetachedEngineSource(control, origin(), loadedRevision())
      } catch (error) {
        dispose()
        throw error
      }
      if (!detached) {
        dispose()
        return null
      }
      try {
        if (existsSync(join(detached.root, 'bun.lock')))
          execFileSync(process.execPath, ['install', '--frozen-lockfile', '--ignore-scripts'], {
            cwd: detached.root,
            stdio: 'pipe',
            timeout: SOURCE_INSTALL_TIMEOUT_MS
          })
      } catch {
        dispose()
        throw new Error(`could not install the dependencies of revision ${tip}`)
      }
      const next: BatchCopy = { folder: control, checkout: detached.root, revision: detached.revision }
      return {
        revision: detached.revision,
        dispose,
        start: async () => {
          // A process the waiting process started passes the batch back and ends: only one process waits.
          if (supervisor && process.ppid === supervisor.pid) {
            try {
              writeHandoverRequest(supervisor.requestPath, { pid: process.pid, ...next })
              passedOn = true
              return BATCH_HANDOVER_EXIT
            } catch {
              // The request could not be written: wait for the next process here, as a first process does.
            }
          }
          return superviseBatchProcesses(next, (copy) => replacementCommand(copy.checkout, origin(), input, record))
        }
      }
    }
  }
}

export type QueueDryRunHooks = {
  onTable: (table: string) => void
  /** The readers of the list; absent, this checkout's repository, host records and code host. */
  deps?: QueueDeps
  maxCapacity?: number | undefined
}

/** The ceiling of a batch started on this computer: the personal file's where one counts, else the checkout's. */
function batchCeiling(config: VinayaConfig | null): number | undefined {
  return withPersonalSettings(config, ['batch.maxCapacity'])?.batch?.maxCapacity
}

/**
 * Print which task of every published plan would start next. It reads only: it starts nothing, merges nothing,
 * posts nothing and writes no batch record.
 */
export async function runQueueDryRun(input: { capacity?: number }, hooks: QueueDryRunHooks): Promise<void> {
  const capacity = input.capacity ?? DEFAULT_BATCH_CAPACITY
  if (!Number.isSafeInteger(capacity) || capacity < 1) throw new Error('Batch capacity must be a positive integer.')
  let { deps, maxCapacity } = hooks
  if (!deps) {
    const repo = await resolveBatchRepo()
    const loaded = loadConfigChecked('repo-local')
    if (!loaded.ok) throw new Error(`${loaded.path}: ${loaded.error}`)
    maxCapacity = batchCeiling(loaded.config)
    const runtimeDir = await runtimeDirForRepoAsync(repo)
    deps = {
      reads: defaultBatchReadDeps({ runtimeDir, repo }),
      listOpenIssues: () => listOpenIssues(repo),
      source: createForgeSource(repo)
    }
  }
  const limit = maxCapacity ?? DEFAULT_BATCH_CAPACITY
  if (capacity > limit) {
    throw new Error(`Batch capacity ${capacity} exceeds the configured maximum (batch.maxCapacity = ${limit}).`)
  }
  const queue = await readQueue(deps, capacity)
  // Loaded here: the status module reads this one for its repository.
  const { renderPlanTable } = await import('./batch-status')
  hooks.onTable(renderPlanTable(queue))
}

/** What the batch over every plan reads beside a batch of one plan: the plans, and this host's other loops. */
function everyPlanDeps(
  runtimeDir: string,
  repo: { owner: string; repo: string },
  log: (line: string) => void
): EveryPlanDeps {
  const reads = defaultBatchReadDeps({ runtimeDir, repo })
  const deps = { reads, listOpenIssues: () => listOpenIssues(repo), source: createForgeSource(repo) }
  return { plans: createPlanReader(deps, log), otherLoops: createOtherLoops(reads) }
}

/**
 * The live batch over every plan, as a start of one plan's batch meets it: that plan gets no second batch. A plan with
 * an unfinished batch of its own is left to that batch.
 */
function runningEveryPlanBatch(
  runtimeDir: string,
  repo: { owner: string; repo: string },
  tranche: string
): { handle: BatchHandle; refusal: string } | null {
  const scope = { batch: EVERY_PLAN_BATCH, repo }
  const live = readLiveBatchProcess(runtimeDir, scope)
  if (!live || readUnfinishedBatch(runtimeDir, { batch: tranche, repo }) !== null) return null
  const agent = readBatchRecord(runtimeDir, scope, true)?.agent
  return {
    handle: { ...handleOf(live, false), ...(agent ? { everyPlan: { agent } } : {}) },
    refusal: `The batch over every plan already runs and takes the tasks of ${tranche}: process ${live.first.pid}, log file ${live.logFile ?? 'none: it runs in a terminal'}.`
  }
}

/** Start or continue the checkout's batch. The Log handle follows the batch's stored identity. */
export async function runBatch(
  input: BatchRunInput,
  hooks: {
    onRecord?: (record: BatchRecord) => void
    onBackground?: (handle: BatchHandle) => void
    source?: BatchSourceDeps
    startBatch?: typeof startBatch
    startBatchInBackground?: typeof startBatchInBackground
    /** Records that the batch could not start; absent, the Log's own record. */
    recordStart?: StartRecorder
  } = {}
): Promise<{ record: BatchRecord | null; exitCode: number }> {
  const { publishedIssues: handedOn, ...options } = input
  // Read once, before anything else: a replacement batch process and task runs must not inherit the key.
  const publishedIssues = input.background ? handedOn : inheritedPublishedIssues()
  let claimed = false
  let handedOver = false
  let log: LogHandle | undefined
  let repo: Awaited<ReturnType<typeof resolveBatchRepo>> | undefined
  let runtimeDir: string | undefined
  let logPlace: ReturnType<typeof processLocalCopyPlace>
  let lookedUpLog = false
  function openLog(batchId: string): LogHandle | undefined {
    try {
      const repository = repo ? `${repo.owner}/${repo.repo}` : undefined
      if (!lookedUpLog) {
        lookedUpLog = true
        logPlace = processLocalCopyPlace(repository)
      }
      const place = logPlace
      if (!place) return undefined
      return connect({
        runId: batchId,
        ...(repository ? { repository } : {}),
        runtimeDir: defaultRuntimeDir(repository),
        repoRoot: repoRoot() ?? process.cwd(),
        destination: { folder: place.folder },
        ...(place.keepDays === undefined ? {} : { keepDays: place.keepDays }),
        ...(place.keepUnsentDays === undefined ? {} : { keepUnsentDays: place.keepUnsentDays }),
        provenance: 'governed'
      })
    } catch {
      // Resolving or opening telemetry is independent of starting the batch.
      return undefined
    }
  }

  /** The one record of a batch that cannot start: its name and the kind, unless the process it launched wrote its own. */
  function refused(error: unknown): void {
    if (startAlreadyRecorded(error)) return
    ;(hooks.recordStart ?? recordStart)({ batch: input.tranche }, startRefusalKind(error))
  }

  function deliveryFor(batchId: string): BatchLogDelivery {
    const repository = repo ? `${repo.owner}/${repo.repo}` : undefined
    return {
      open: (emit) => {
        const handle = openLog(batchId)
        if (!handle?.enabled) return undefined
        return {
          writerId: handle.writerId,
          write: () => {
            emit(handle.batch)
            void handle.shutdown()
          }
        }
      },
      recorded: (writerId) =>
        logPlace !== undefined &&
        [logPlace.folder, join(defaultRuntimeDir(repository), 'logs')].some((folder) =>
          batchLogRecordExists(folder, repository, batchId, writerId)
        )
    }
  }

  try {
    let record: BatchRecord
    try {
      const effort = DISPATCH_EFFORT_LEVELS.find((level) => level === input.effort)
      if (input.effort !== undefined && effort === undefined) throw new Error(DISPATCH_EFFORT_REFUSAL)
      if (input.tranche === EVERY_PLAN_BATCH && !input.everyPlan) {
        throw new Error(
          `The name ${EVERY_PLAN_BATCH} is reserved for the batch over every plan; start it with vinaya batch run --all.`
        )
      }
      repo = await resolveBatchRepo()
      const loaded = loadConfigChecked('repo-local')
      if (!loaded.ok) throw new Error(`${loaded.path}: ${loaded.error}`)
      runtimeDir = await runtimeDirForRepoAsync(repo)
      const running = input.everyPlan ? null : runningEveryPlanBatch(runtimeDir, repo, input.tranche)
      if (running !== null) {
        if (!input.background) throw new Error(running.refusal)
        hooks.onBackground?.(running.handle)
        return { record: null, exitCode: 0 }
      }
      if (input.background) {
        const scope = { batch: input.tranche, repo }
        const live = readLiveBatchProcess(runtimeDir, scope)
        if (live) {
          // The live batch answers with its own handle, unless the options differ from its own.
          existingBatch(runtimeDir, repo, {
            tranche: input.tranche,
            agent: input.agent,
            model: input.model,
            effort,
            capacity: input.capacity ?? DEFAULT_BATCH_CAPACITY
          })
          hooks.onBackground?.(handleOf(live, false))
        } else {
          const start = hooks.startBatchInBackground ?? startBatchInBackground
          hooks.onBackground?.(await start(runtimeDir, scope, foregroundArgv(input), {}, publishedIssues))
        }
        return { record: null, exitCode: 0 }
      }
      const onCreated = ({ id }: BatchRecord) => {
        log = openLog(id)
        log?.batch.started({ tranche: input.tranche, batchId: id })
      }
      let maxCapacity: number | undefined
      try {
        maxCapacity = batchCeiling(loaded.config)
      } catch (error) {
        // A batch that already runs keeps its own number, so a ceiling that cannot be read is not its concern.
        if (readUnfinishedBatch(runtimeDir, { batch: input.tranche, repo }) === null) throw error
        maxCapacity = loaded.config?.batch?.maxCapacity
      }
      const checkout = { repo, runtimeDir }
      const start = () =>
        (hooks.startBatch ?? startBatch)(
          { ...options, effort },
          {
            publishedIssues,
            source: createForgeSource(checkout.repo),
            readIssues: (numbers) => readIssueTitles(numbers, defaultForgeCommands.gh, checkout.repo),
            ...checkout,
            maxCapacity,
            onCompletedBatchSetAside: ({ completedBatchId, folder, openTasks, batchId }) =>
              console.error(
                `Completed batch ${completedBatchId} set aside to ${folder}; started batch ${batchId} for ${openTasks} open ${openTasks === 1 ? 'task' : 'tasks'}.`
              ),
            onCreated
          }
        )
      record = input.everyPlan
        ? startEveryPlanBatch({ ...options, effort }, { repo, runtimeDir, maxCapacity, onCreated })
        : await start()
    } catch (error) {
      const batchId = randomUUID()
      log = openLog(batchId)
      log?.batch.startRefused({
        tranche: input.tranche,
        batchId,
        reason: 'batch start refused'
      })
      refused(error)
      throw error
    }

    log ??= openLog(record.id)
    // The log file a detached start passed in, else the one the batch this process takes over from writes to.
    const logFile = inheritedBatchLogFile()
    const scope = { batch: input.tranche, repo }
    let claim: ReturnType<typeof claimBatchProcess>
    try {
      const held = readLiveBatchProcess(runtimeDir, scope)
      claim = claimBatchProcess(runtimeDir, scope, record.id, held?.logFile ?? logFile)
      if (claim.kind === 'live') throw new Error(liveBatchRefusal(input.tranche, claim.record))
    } catch (error) {
      refused(error)
      throw error
    }
    claimed = true
    // A move onto new source removes nothing here; a failure to look never ends the start.
    removeLeftoversUnlessMoved(claim.moved)
    hooks.onRecord?.(record)
    const controller = createDefaultBatchController(
      record,
      { runtimeDir, repo },
      (line) => console.error(line),
      log?.enabled ? deliveryFor(record.id) : undefined,
      hooks.source ?? defaultBatchSource(input, record),
      // Loaded only when a stale lock is removed.
      async (task, pid, token) =>
        (await import('@harness/workflow/bin/run-lifecycle.js')).releaseEngineReservation(
          runtimeDir as string,
          task,
          pid,
          token
        ),
      input.everyPlan ? everyPlanDeps(runtimeDir, repo, (line) => console.error(line)) : undefined
    )
    const exitCode = await runBatchProcess(controller)
    // A process that handed over leaves the record: the process that waits still runs the batch.
    handedOver = exitCode === BATCH_HANDOVER_EXIT
    return { record, exitCode }
  } finally {
    if (claimed && !handedOver && runtimeDir && repo) releaseBatchProcess(runtimeDir, { batch: input.tranche, repo })
    await log?.shutdown()
  }
}
