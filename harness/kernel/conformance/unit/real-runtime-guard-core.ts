/**
 * The real-runtime-directory observer, shared by `real-runtime-guard.test.ts`
 * (the detector's own test, and a mid-run check) and `test-env-preload.ts`
 * (the end-of-run check every test process carries, so each CI shard and each
 * local run is covered, not just the process the guard test happens to be
 * listed in). Metadata only (`lstat`) — never a file's contents. It imports
 * nothing from `src/`, so it adds no dependent to any module's test selection.
 *
 * Every file whose mtime/ctime, and every directory whose birth time, is at or
 * after this process's own start was written during this run (inside a task's
 * folder, by mtime alone: see the task sweep below). The controller's
 * recomputable test-plan cache is always exempt because it is written before
 * the test command starts. Two further paths are exempt only when `VINAYA_TASK` says a
 * dispatched run is live, because that run legitimately writes them while its
 * own suite runs: `tasks-execution/<VINAYA_TASK>` and `tasks-execution/unscoped`.
 * A task whose `tasks-execution/<task>/driver.pid.json` names a running process
 * is live too: its folder and its `logs/<task>.ndjson` are exempt, since another
 * loop on this host writes them, and so are that task's own files in each per-task store listed in `PER_TASK_STORES`
 * (the refusal ledger `developer-refusals/<task>.jsonl`, the kept words `run-words/<task>.jsonl`, the generated-output evidence
 * `generated-output/<task>.jsonl` and observations `generated-output/<task>.observations.jsonl`), never the store's
 * whole folder: another task's file, or an unrelated file there, stays flagged. The precise blind spot: a test that
 * itself writes a live task's own file in one of those stores is not detected. A dead pid is not live and stays flagged. So is a
 * launched task holding no lock yet whose run record
 * (`tasks-execution/<task>/control/run/<runId>.json`) names a running process.
 * A task whose driver ran during the run is exempt the same way, even when it held
 * no lock or live run record at the run's start or end: its driver log
 * (`tasks-execution/<task>/output/driver.log`, exactly that depth, a regular file)
 * has an mtime at or after the cutoff. Decided by that path and mtime alone, never
 * the log's contents or its ctime, and never by any other file in the task's folder;
 * a `driver.log` at any other depth does not count. The precise blind spot: a test
 * that itself writes a task's driver log hides every other write it makes to that
 * task's folders and Log files.
 *
 * The plan drafts folder (`plan-drafts`, directly under the runtime directory) is exempt whole: a plan tool on the host
 * stores drafts and review states there while tests run, and those files and their staging files are not a test's.
 *
 * Three more writers on the host are exempt by path, whatever runs. A stats run's store (`statistics`, directly under
 * the runtime directory, matched as the whole first path segment) is exempt whole and skipped unread; a sibling whose
 * name only starts the same way (`statistics-old`), or a regular file named `statistics`, is judged like any path. A forge sync's state folder
 * (`logs/<repository>/.forge-sync`, exactly one repository folder below `logs`) is exempt whole and skipped unread, as
 * the hook state is; a `.forge-sync` folder at any other depth is judged like any path. A task launch writes two files
 * before its run record or lock exists, and each is exempt by exact name and depth, never by its folder:
 * `tasks-execution/unscoped/control/start-request-<id>.json` and
 * `tasks-execution/<issue>/output/task-start-<id>.stderr.log`. Those folders are still walked, so every other file in
 * them is judged on its own path; a folder born during the run is not flagged when it is `tasks-execution` or a folder
 * between it and such a file, and holds one. The precise blind spot: a test that itself writes into the statistics
 * store, into a `.forge-sync` folder one repository below `logs`, or one of the two launch files as a regular file is
 * not detected, and neither is a test that creates a launch folder holding one, when nothing else it wrote lies beneath.
 *
 * A batch's own folder, `batches/<owner>/<repository>/<tranche>/`, is exempt by path, whatever runs: a batch on the host
 * writes its record, its completion and its control files there while tests run, and it may be running, start or end
 * during the run, so the rule never asks whether a batch process is alive. Every folder and file beneath it is
 * accepted, and a folder born during the run is not reported when it is `batches` or lies beneath it, since a batch
 * creates its own folder and the folders above it on a host that had none; the walk still enters each such folder. A
 * file directly in `batches`, `batches/<owner>` or `batches/<owner>/<repository>`, a regular file named `batches`,
 * and a sibling whose name only starts the same way (`batches-old`) are judged like any path. The precise blind spot:
 * a test that itself writes inside a batch's folder is not detected, and neither is a test that creates `batches` or
 * any folder beneath it, at any depth, when nothing else it wrote lies beneath.
 *
 * A file inside a task's folder (`engine-runs/<task>/…` or `tasks-execution/<task>/…`, `<task>` one segment) is judged
 * by its mtime alone, not its ctime: the task sweep unlocks and removes a finished task's folder while tests run, which
 * moves a file's ctime but never its mtime. A file there whose mtime moved is still flagged, and a file anywhere else
 * is still judged by mtime or ctime. The precise blind spot: a test that only changes a pre-existing file's metadata
 * there (its mode, owner or links), or unlinks it, is not detected.
 *
 * Liveness is read twice: once when this module loads, before any test writes,
 * and again at the check; a task live at either is exempt. A loop that is live
 * when this process starts and ends before the check (its lock removed, or left
 * naming a dead pid) wrote its folders during the run, so it stays exempt.
 * Known limits: a task live at start stays exempt for the whole run, even after
 * its loop ends; a loop that both starts and ends inside one run is live at
 * neither read and stays flagged unless it wrote its driver log (see above); the instant between a launch claiming a task
 * and writing its run record, about one second, names no running process and
 * stays flagged; and a stale lock whose pid now names an
 * unrelated process, or a lock naming this process's own pid, reads as live.
 *
 * Two appends are sanctioned whatever runs, because any process on the host —
 * another session, a hook, a person at a terminal — makes them while a test
 * run is in progress: the CLI's own per-invocation operation event, appended
 * as a taskless `vinaya` command exits, to
 * `logs/<repository>/none-cli-operations.ndjson` (the CLI registration's
 * `unattributedStream`), and a check run's taskless `gate` events, appended to
 * `logs/<repository>/none-gates.ndjson` (the check runner's). Each file's
 * rotation slot `.1.ndjson` is sanctioned too. Only those file names, exactly
 * one repository folder below `logs`, are exempt — never `logs`, a repository
 * folder, or the shared `none.ndjson`. A directory born during the run is not
 * flagged when it is `logs` or `logs/<repository>` and holds such a file,
 * since the append creates its parents on a host that had none; the walk
 * still enters it, so any other file beneath it is flagged on its own path.
 * The precise blind spot: a test that itself writes one of those files (or a
 * rotation slot) as a regular file is not detected, and neither is a test
 * that creates `logs` or the repository folder holding one, when nothing else
 * it wrote lies beneath them. The rule reads no environment, so a run under
 * Claude Code and one under Codex are judged alike.
 *
 * The read above cannot tell who wrote, so it fails a test process only on a CI runner, where the run is the only
 * writer. Away from CI another process on the host may write there while tests run: the paths are printed in one
 * warning line and not attributed to the run. What a run's own children write is caught by a second private directory,
 * the trap: a child that would use the real runtime directory by default (no `VINAYA_RUNTIME_DIR`, the real home, this
 * repository) is started with the trap as its runtime directory (`childNeedsTrap`), so whatever lies there was written
 * by this test process's children. The trap is judged by the same `touchedSince` rules, everywhere; because it starts
 * empty, the folders a host's runtime directory already has are not reported for being born there
 * (`withoutStandingFolders`).
 *
 * Not sent to the trap: a child started through Bun's shell; a child handed an environment that already lost the trap
 * by a process in between; a child that runs for this repository from a clone elsewhere; a test that writes the real
 * path itself in its own process; and a child that ignores the handed-down directory. Away from CI the read of the real
 * directory only warns about these; on CI it still fails them. A test that CI skips, such as one that runs on macOS
 * only or a sandbox group that runs only when asked for, is therefore failed nowhere: the warning line is all that
 * shows its leak.
 */
import { execFileSync } from 'node:child_process'
import { type Dirent, lstatSync, readdirSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, relative, resolve, sep } from 'node:path'

export const PROCESS_START_MS = Date.now() - process.uptime() * 1000 - 1000

/**
 * The control store's folder under a task's folder, and its run records' folder beneath it. Literals, not an
 * import, as the stream names below are; the background launch's test holds them equal to the real writer.
 */
export const CONTROL_RUN_RECORDS: readonly string[] = ['control', 'run']

/**
 * The per-task stores a live loop writes directly under the runtime directory: each store's folder, and the suffixes
 * of the files it holds per task (the file is `<task><suffix>`). Literals, not an import, as the stream names are; the
 * guard's test builds each store's path with its writer's own path function and holds it equal to this list. Declared
 * before the start-up liveness read below, which uses it.
 */
export const PER_TASK_STORES: readonly { readonly folder: string; readonly suffixes: readonly string[] }[] = [
  { folder: 'developer-refusals', suffixes: ['.jsonl'] },
  { folder: 'run-words', suffixes: ['.jsonl'] },
  { folder: 'generated-output', suffixes: ['.jsonl', '.observations.jsonl'] }
]

/** Whether this is a CI runner, read when this module loads: the test preload removes the variable afterwards. */
export const ON_CI_RUNNER = Boolean(process.env.GITHUB_ACTIONS)

/** The home this test process started under, whatever a test later does to `process.env.HOME`. */
const REAL_HOME = homedir()

/** The checkout this module runs from; `null` for a copy of it that lives outside the repository's own layout. */
const CHECKOUT_ROOT = import.meta.dir.endsWith(join('harness', 'kernel', 'conformance', 'unit'))
  ? resolve(import.meta.dir, '../../../..')
  : null

/** `realRuntimeDir()`'s answer, kept after its first call. */
let resolvedRuntimeDir: string | undefined

/** The real runtime directory, and its live tasks' exempt prefixes, taken when this module loads. */
const START_ROOT = realRuntimeDir()
const LIVE_AT_START = liveTaskPrefixes(START_ROOT)

/**
 * The real runtime directory, `~/.vinaya/runtime/<owner>-<repo>`, resolved from
 * the default home — never from `VINAYA_RUNTIME_DIR`, which a test or a
 * dispatched run may point elsewhere. The repository comes from `VINAYA_REPO`,
 * else `GITHUB_REPOSITORY` (set on every Actions runner), else `origin`; it is
 * derived here rather than imported so this adds no dependent to the path
 * resolver's own test selection. It is resolved once per process: every test
 * process loads this module, and a `git` call reads under `.git/`, which makes
 * the read recorder drop that test's record.
 */
export function realRuntimeDir(): string {
  if (resolvedRuntimeDir !== undefined) return resolvedRuntimeDir
  let owner: string | undefined
  let repo: string | undefined
  const fromEnv = /^([^/]+)\/(.+)$/.exec(process.env.VINAYA_REPO || process.env.GITHUB_REPOSITORY || '')
  if (fromEnv) [, owner, repo] = fromEnv
  else {
    try {
      const url = execFileSync('git', ['remote', 'get-url', 'origin'], {
        encoding: 'utf-8',
        stdio: ['ignore', 'pipe', 'ignore']
      }).trim()
      const m = /github\.com[:/]([^/]+)\/(.+?)(?:\.git)?\/?$/.exec(url)
      if (m) [, owner, repo] = m
    } catch {
      // no origin — the directory below is simply one that does not exist
    }
  }
  resolvedRuntimeDir = join(homedir(), '.vinaya', 'runtime', owner && repo ? `${owner}-${repo}` : 'unresolved')
  return resolvedRuntimeDir
}

/**
 * The sanctioned appends' stream names. Kept as literals rather than
 * imported, so this module stays dependent on nothing in the Log client or the
 * check runner; the guard's test holds them equal to the CLI's
 * `CLI_OPERATION_STREAM` and the check runner's `GATE_STREAM`.
 */
export const SANCTIONED_APPEND_STREAMS: readonly string[] = ['none-cli-operations', 'none-gates']

/** Whether `rel` (relative to the runtime root) is a sanctioned append's file: `logs/<repository>/<stream>.ndjson` or its `.1.ndjson` rotation slot, with `<repository>` exactly one segment. */
export function isSanctionedAppend(rel: string): boolean {
  if (isLocalCopySegment(rel)) return true
  const parts = rel.split(sep)
  return (
    parts.length === 3 &&
    parts[0] === 'logs' &&
    parts[1] !== '' &&
    parts[1] !== '.' &&
    parts[1] !== '..' &&
    SANCTIONED_APPEND_STREAMS.some((stream) => parts[2] === `${stream}.ndjson` || parts[2] === `${stream}.1.ndjson`)
  )
}

/** Whether `rel` is one process's file of an OpenTelemetry local copy beside a sanctioned append: `logs/<repository>/<run>~<writer>~<index>.(logs|traces).jsonl`. */
export function isLocalCopySegment(rel: string): boolean {
  const parts = rel.split(sep)
  return (
    parts.length === 3 && parts[0] === 'logs' && /^[^~]+~[^~]+~\d{12}\.(logs|traces)\.jsonl$/.test(parts[2] as string)
  )
}

/**
 * Whether `rel` is the log cache's SQLite shared-memory index (`logs-cache/cache.sqlite-shm`). Any process on the host
 * that only READS the cache — a status view, another loop's driver — updates that index, so its time says nothing
 * about this run's tests. A test that writes rows still changes the database or its `-wal`, which stay judged.
 */
export function isLogCacheReaderIndex(rel: string): boolean {
  return rel === join('logs-cache', 'cache.sqlite-shm')
}

/**
 * Whether `rel` is a local copy's delivery state, its folder or a file in it (`logs/<repository>/.otlp-delivery/…`): the receipts and
 * staged lines a sender writes as it delivers the repository's whole local copy. Any process on the host with an
 * OpenTelemetry address resolved delivers that copy, another loop's driver included, so its time says nothing about
 * this run's tests. A test's own records still land in local-copy segments, which stay judged. The walk skips the
 * folder by its path, unread: it neither lists nor stats anything in it.
 */
export function isLocalCopyDeliveryState(rel: string): boolean {
  const parts = rel.split(sep)
  return parts.length >= 3 && parts[0] === 'logs' && parts[1] !== '' && parts[2] === '.otlp-delivery'
}

/**
 * Whether `rel` is an agent session's hook state, its folder or a file in it (`logs/<repository>/.hook-state/…`): the
 * Log hooks of every Claude Code or Codex session working in the repository rewrite their own state file there on each
 * action, so its time says nothing about this run's tests. A test's hook records still land in local-copy segments,
 * which stay judged. The walk skips the folder by its path, unread, as it skips the delivery state.
 */
export function isAgentHookState(rel: string): boolean {
  const parts = rel.split(sep)
  return parts.length >= 3 && parts[0] === 'logs' && parts[1] !== '' && parts[2] === '.hook-state'
}

/**
 * The folder, directly under the runtime directory, where the plan tools store a plan draft and its review state,
 * one folder per tranche. A literal, not an import, as the stream names above are; the guard's test holds it equal to
 * the run paths module's name for it.
 */
export const PLAN_DRAFTS_DIRNAME = 'plan-drafts'

/**
 * Whether `rel` is the plan drafts folder, or a folder or file beneath it. A plan tool working on the host stores drafts
 * there (each through a staging file renamed into place) while any test run is in progress, so its time says nothing
 * about this run's tests. The folder is matched as a whole first path segment: a sibling whose name only starts the
 * same way is judged like any path.
 */
export function isPlanDraftsPath(rel: string): boolean {
  return rel.split(sep)[0] === PLAN_DRAFTS_DIRNAME
}

/**
 * The statistics store's folder, directly under the runtime directory. A literal, not an import, as the plan drafts
 * folder's is; the guard's test holds it equal to the statistics store's `STATISTICS_DIRNAME`.
 */
export const STATISTICS_STORE_DIRNAME = 'statistics'

/**
 * Whether `rel` is the statistics store's folder, or a folder or file beneath it. A stats run on the host writes its
 * store there while any test run is in progress, so its time says nothing about this run's tests. The folder is matched
 * as a whole first path segment: a sibling whose name only starts the same way is judged like any path.
 */
export function isStatisticsStorePath(rel: string): boolean {
  return rel.split(sep)[0] === STATISTICS_STORE_DIRNAME
}

/**
 * The folder, directly under the runtime directory, that holds each batch's own folder,
 * `batches/<owner>/<repository>/<tranche>/`. A literal, not an import, as the plan drafts folder's is; the guard's test
 * holds it equal to the folder the run paths module gives a batch.
 */
export const BATCHES_DIRNAME = 'batches'

/** Whether `segment` is one real path segment: neither empty nor `.` nor `..`. */
function isOneSegment(segment: string | undefined): boolean {
  return segment !== undefined && segment !== '' && segment !== '.' && segment !== '..'
}

/**
 * Whether `rel` is a folder or file inside a batch's own folder, `batches/<owner>/<repository>/<tranche>/…`, with
 * `<owner>`, `<repository>` and `<tranche>` each exactly one segment. A batch on the host writes its record, its
 * completion and its control files there while any test run is in progress, whether it started before the run, starts
 * during it or ends during it, so their time says nothing about this run's tests. Decided by the path alone, never by
 * whether a batch process is alive. A file directly in `batches`, `batches/<owner>` or `batches/<owner>/<repository>`
 * is written by no batch and stays judged.
 */
export function isBatchFolderPath(rel: string): boolean {
  const parts = rel.split(sep)
  return (
    parts.length >= 5 &&
    parts[0] === BATCHES_DIRNAME &&
    isOneSegment(parts[1]) &&
    isOneSegment(parts[2]) &&
    isOneSegment(parts[3])
  )
}

/**
 * Whether `rel` is the batches folder or a folder beneath it, by path: a batch creates its own folder and the folders
 * above it on a host that had none, so such a folder born during the run is not reported by itself. The walk still
 * enters it, and every file beneath is judged on its own path.
 */
export function isBatchesFolderPath(rel: string): boolean {
  return rel.split(sep)[0] === BATCHES_DIRNAME
}

/**
 * The forge sync's state folder inside a repository's Log folder. A literal, not an import; the guard's test holds it
 * equal to the forge sync's own declaration.
 */
export const FORGE_SYNC_STATE_DIRNAME = '.forge-sync'

/**
 * Whether `rel` is a forge sync's state, its folder or a file in it (`logs/<repository>/.forge-sync/…`), with
 * `<repository>` exactly one segment. A forge sync on the host rewrites that state while any test run is in progress,
 * so its time says nothing about this run's tests. The walk skips the folder by its path, unread, as it skips the hook
 * state; a `.forge-sync` folder at any other depth is judged like any path.
 */
export function isForgeSyncState(rel: string): boolean {
  const parts = rel.split(sep)
  return (
    parts.length >= 3 &&
    parts[0] === 'logs' &&
    parts[1] !== '' &&
    parts[1] !== '.' &&
    parts[1] !== '..' &&
    parts[2] === FORGE_SYNC_STATE_DIRNAME
  )
}

/**
 * The names a task launch gives the two files it writes before the task's run record or lock exists: the start request
 * (`start-request-<id>.json` in `tasks-execution/unscoped/control`) and the start stderr log
 * (`task-start-<id>.stderr.log` in `tasks-execution/<issue>/output`). Literals, not an import; the guard's test holds
 * them equal to the launch's own.
 */
export const START_REQUEST_NAME = { prefix: 'start-request-', suffix: '.json' } as const
export const START_STDERR_LOG_NAME = { prefix: 'task-start-', suffix: '.stderr.log' } as const

/** Whether `name` is `<prefix><id><suffix>` with a non-empty `<id>`. */
function namedLike(name: string, shape: { prefix: string; suffix: string }): boolean {
  return (
    name.length > shape.prefix.length + shape.suffix.length &&
    name.startsWith(shape.prefix) &&
    name.endsWith(shape.suffix)
  )
}

/**
 * Whether `rel` is one of a task launch's two early files, matched by exact name and depth:
 * `tasks-execution/unscoped/control/start-request-<id>.json` or
 * `tasks-execution/<issue>/output/task-start-<id>.stderr.log`, with `<issue>` exactly one segment. A launch on the host
 * writes them while any test run is in progress, before its run record names a running process, so their time says
 * nothing about this run's tests. Every other file in those folders is judged on its own path.
 */
export function isTaskLaunchFile(rel: string): boolean {
  const parts = rel.split(sep)
  if (parts.length !== 4 || parts[0] !== 'tasks-execution') return false
  const name = parts[3] as string
  if (parts[1] === 'unscoped' && parts[2] === 'control' && namedLike(name, START_REQUEST_NAME)) return true
  return (
    parts[1] !== '' &&
    parts[1] !== '.' &&
    parts[1] !== '..' &&
    parts[2] === 'output' &&
    namedLike(name, START_STDERR_LOG_NAME)
  )
}

/**
 * Whether `rel` is a file inside a task's folder, `engine-runs/<task>/…` or `tasks-execution/<task>/…`, with `<task>`
 * exactly one segment, so a change of its ctime alone does not count as a write. The task sweep unlocks and removes a
 * finished task's folder on the host while any test run is in progress; that moves a file's ctime but never its mtime.
 * A file there whose mtime moved during the run is still flagged.
 */
export function isTaskSweepCtimeOnly(rel: string): boolean {
  const parts = rel.split(sep)
  return (
    parts.length >= 3 &&
    (parts[0] === 'engine-runs' || parts[0] === 'tasks-execution') &&
    parts[1] !== '' &&
    parts[1] !== '.' &&
    parts[1] !== '..'
  )
}

export function exemptPrefixes(env: NodeJS.ProcessEnv): string[] {
  const task = env.VINAYA_TASK
  const controllerCache = join('tasks-execution', 'unscoped', 'output', 'test-run-cache.json')
  if (!task) return [controllerCache]
  return [
    join('tasks-execution', task),
    join('engine-runs', task),
    ...PER_TASK_STORES.flatMap((store) => store.suffixes.map((suffix) => join(store.folder, `${task}${suffix}`))),
    join('tasks-execution', 'unscoped'),
    controllerCache
  ]
}

function pidRunning(pid: unknown): boolean {
  if (typeof pid !== 'number' || !Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/** The task folders under `root`'s `tasks-execution`; `[]` when it does not exist. */
function taskFolders(root: string): string[] {
  try {
    return readdirSync(join(root, 'tasks-execution'))
  } catch {
    return []
  }
}

/** A driver's Log lands in `logs/<owner>-<repo>/<task>.ndjson`, one folder per repository: those folders. */
function repositoryLogFolders(root: string): string[] {
  try {
    return readdirSync(join(root, 'logs')).filter((name) => !name.endsWith('.ndjson'))
  } catch {
    return []
  }
}

/** The prefixes a task's running driver writes: its two folders, its Log files and its per-task store files. */
function taskRunPrefixes(task: string, logFolders: string[]): string[] {
  return [
    join('tasks-execution', task),
    join('engine-runs', task),
    join('logs', `${task}.ndjson`),
    ...logFolders.map((folder) => join('logs', folder, `${task}.ndjson`)),
    ...PER_TASK_STORES.flatMap((store) => store.suffixes.map((suffix) => join(store.folder, `${task}${suffix}`)))
  ]
}

/** Exempt prefixes for every task under `root` whose lock names a running process. */
export function liveTaskPrefixes(root: string): string[] {
  const tasks = taskFolders(root)
  if (tasks.length === 0) return []
  const logFolders = repositoryLogFolders(root)
  const out: string[] = []
  for (const task of tasks) {
    let live = false
    try {
      const lock = JSON.parse(readFileSync(join(root, 'tasks-execution', task, 'driver.pid.json'), 'utf-8'))
      live = pidRunning(lock?.pid)
    } catch {
      // no readable lock — read the run records below
    }
    // A launched task holds no lock until its runner starts: its run record names the launched process.
    if (!live) live = runRecordNamesRunningProcess(join(root, 'tasks-execution', task))
    // A live Engine run also writes its checkpoints under `engine-runs/<task>`.
    if (live) out.push(...taskRunPrefixes(task, logFolders))
  }
  return out
}

/**
 * A task's driver log, under its folder in `tasks-execution`: the output area, then the file. Literals, not an import,
 * as the stream names are; the guard's test holds them equal to the driver log's writer.
 */
export const DRIVER_LOG_PATH: readonly string[] = ['output', 'driver.log']

/**
 * Exempt prefixes, the same ones `liveTaskPrefixes` gives a live task, for every task under `root` whose driver log
 * (`tasks-execution/<task>/output/driver.log`, a regular file) has an mtime at or after `sinceMs`: its driver ran
 * during the run, even if it held no lock or live run record at either liveness read. Decided by the log's path and
 * mtime alone — never its contents, its ctime, or any other file in the task's folder.
 */
export function driverRanSincePrefixes(root: string, sinceMs: number): string[] {
  const tasks = taskFolders(root)
  if (tasks.length === 0) return []
  let logFolders: string[] | undefined
  const out: string[] = []
  for (const task of tasks) {
    let st: ReturnType<typeof lstatSync>
    try {
      st = lstatSync(join(root, 'tasks-execution', task, ...DRIVER_LOG_PATH))
    } catch {
      continue
    }
    if (!st.isFile() || st.mtimeMs < sinceMs) continue
    logFolders ??= repositoryLogFolders(root)
    out.push(...taskRunPrefixes(task, logFolders))
  }
  return out
}

/** Whether any run record (`<taskDir>/control/run/<runId>.json`) names a running process. Never by age or by the folder's existence. */
function runRecordNamesRunningProcess(taskDir: string): boolean {
  const dir = join(taskDir, ...CONTROL_RUN_RECORDS)
  let names: string[]
  try {
    names = readdirSync(dir)
  } catch {
    return false
  }
  for (const name of names) {
    if (!name.endsWith('.json')) continue
    try {
      if (pidRunning(JSON.parse(readFileSync(join(dir, name), 'utf-8'))?.pid)) return true
    } catch {
      // unreadable record — names no process
    }
  }
  return false
}

/**
 * Paths (relative to `root`) touched since `sinceMs`; `[]` when the directory does not exist.
 * `liveAtStart` is the live tasks' exempt prefixes read at start: by default the set this
 * module took when it loaded, when `root` is the directory it was taken from, else none.
 * Each folder is listed with entry types: a local copy's delivery folder is skipped by its path, unread, and a
 * regular file that names a sanctioned append is accepted by its name and listed type, neither stat'ed. `statFn`
 * is the stat every other entry gets (default `lstatSync`), so a test can count the calls.
 */
export function touchedSince(
  root: string,
  sinceMs: number,
  exempt: string[],
  liveAtStart: string[] = root === START_ROOT ? LIVE_AT_START : [],
  statFn: typeof lstatSync = lstatSync
): string[] {
  const touched: string[] = []
  // The repository folders under `logs` that hold the sanctioned append's file.
  const sanctionedFolders = new Set<string>()
  // Every folder from `tasks-execution` down to a task launch's early file found by the walk.
  const launchFolders = new Set<string>()
  const noteLaunchFile = (rel: string): void => {
    const parts = rel.split(sep)
    for (let i = 1; i < parts.length; i++) launchFolders.add(parts.slice(0, i).join(sep))
  }
  const exemptAll = [...exempt, ...liveAtStart, ...liveTaskPrefixes(root), ...driverRanSincePrefixes(root, sinceMs)]
  const walk = (dir: string): void => {
    let entries: Dirent[]
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      const name = entry.name
      const full = join(dir, name)
      const rel = relative(root, full)
      if (exemptAll.some((p) => rel === p || rel.startsWith(`${p}/`))) continue
      // Decided from the path and the listed type alone, before any stat: a local copy's delivery folder is
      // skipped unread (it can hold tens of thousands of files), and a sanctioned append's regular file is
      // recorded without a stat. A listing that reports no type answers false and falls through to the stat.
      if (
        entry.isDirectory() &&
        (isLocalCopyDeliveryState(rel) || isAgentHookState(rel) || isForgeSyncState(rel) || isStatisticsStorePath(rel))
      )
        continue
      if (entry.isFile() && isSanctionedAppend(rel)) {
        sanctionedFolders.add(rel.split(sep)[1] as string)
        continue
      }
      let st: ReturnType<typeof lstatSync>
      try {
        st = statFn(full)
      } catch {
        continue
      }
      // A directory's own mtime moves whenever an entry inside it is added or
      // removed — an exempt live task's folder included — so a directory counts
      // only when it was created during this run; a changed file inside it is
      // flagged on its own path by the walk.
      if (st.isDirectory()) {
        if (
          st.birthtimeMs >= sinceMs &&
          !isLocalCopyDeliveryState(rel) &&
          !isAgentHookState(rel) &&
          !isPlanDraftsPath(rel) &&
          !isForgeSyncState(rel) &&
          !isStatisticsStorePath(rel) &&
          !isBatchesFolderPath(rel)
        )
          touched.push(rel)
        walk(full)
      } else if (st.isFile() && isSanctionedAppend(rel)) {
        // Only a regular file: the append refuses anything else, so a symlink there is judged like any path.
        sanctionedFolders.add(rel.split(sep)[1] as string)
      } else if (st.isFile() && isLogCacheReaderIndex(rel)) {
        // A reader's index, not a write: see `isLogCacheReaderIndex`.
      } else if (st.isFile() && isLocalCopyDeliveryState(rel)) {
        // Any delivering process's state, not this run's: see `isLocalCopyDeliveryState`.
      } else if (st.isFile() && isAgentHookState(rel)) {
        // An agent session's hook state, not this run's: see `isAgentHookState`.
      } else if (st.isFile() && isPlanDraftsPath(rel)) {
        // A stored draft, review state or staging file, not this run's: see `isPlanDraftsPath`.
      } else if (st.isFile() && rel.includes(sep) && isStatisticsStorePath(rel)) {
        // A stats run's store, not this run's: see `isStatisticsStorePath`. A file named like the folder, directly
        // under the runtime directory, is not the store and stays judged.
      } else if (st.isFile() && isBatchFolderPath(rel)) {
        // A batch's own record, completion or control file, not this run's: see `isBatchFolderPath`.
      } else if (st.isFile() && isForgeSyncState(rel)) {
        // A forge sync's state, not this run's: see `isForgeSyncState`.
      } else if (st.isFile() && isTaskLaunchFile(rel)) {
        // A task launch's early file, not this run's: see `isTaskLaunchFile`. Its folders are judged after the walk.
        noteLaunchFile(rel)
      } else if (st.mtimeMs >= sinceMs || (st.ctimeMs >= sinceMs && !isTaskSweepCtimeOnly(rel))) touched.push(rel)
    }
  }
  walk(root)
  // A parent the sanctioned append created is not a leak of its own; every
  // other path beneath it was judged on its own above.
  return touched.filter((rel) => {
    // Likewise a folder a task launch created on the way to its early file.
    if (launchFolders.has(rel)) return false
    if (sanctionedFolders.size === 0) return true
    const parts = rel.split(sep)
    if (parts[0] !== 'logs') return true
    if (parts.length === 1) return false
    return !(parts.length === 2 && sanctionedFolders.has(parts[1] as string))
  })
}

/**
 * Whether a child started with `env` in `cwd` (this process's own when unset) would use the real runtime directory by
 * default: it names no runtime directory, its `HOME` is absent or the real one, and it runs for this repository, named
 * by `VINAYA_REPO` or, without one, by a working directory inside the checkout the tests run from.
 */
export function childNeedsTrap(env: Record<string, string | undefined>, cwd?: string): boolean {
  if (env.VINAYA_RUNTIME_DIR) return false
  if (env.HOME !== undefined && env.HOME !== REAL_HOME) return false
  if (env.VINAYA_REPO) {
    const named = /^([^/]+)\/(.+)$/.exec(env.VINAYA_REPO)
    return named !== null && join(REAL_HOME, '.vinaya', 'runtime', `${named[1]}-${named[2]}`) === realRuntimeDir()
  }
  if (CHECKOUT_ROOT === null) return false
  const rel = relative(CHECKOUT_ROOT, resolve(cwd ?? process.cwd()))
  return rel !== '..' && !rel.startsWith(`..${sep}`)
}

/** This test process's trap directory, set by the test preload; `null` when no private directory could be made. */
let trapDir: string | null = null

export function useTrapDir(dir: string | null): void {
  trapDir = dir
}

/** Whether `rel` is a folder a host's runtime directory normally has already, so a write there never creates it. */
function isStandingFolder(rel: string): boolean {
  const parts = rel.split(sep)
  if (parts[0] === 'logs') return parts.length <= 2
  if (parts[0] !== 'tasks-execution') return false
  if (parts.length === 1) return true
  return (
    parts[1] === 'unscoped' &&
    (parts.length === 2 || (parts.length === 3 && (parts[2] === 'output' || parts[2] === 'control')))
  )
}

/**
 * `touched` without the standing folders the empty trap had to create: such a folder is dropped only when it holds
 * something and nothing beneath it is reported. An empty one, or a file of that name, stays reported.
 */
function withoutStandingFolders(root: string, touched: string[]): string[] {
  return touched.filter((rel) => {
    // Another standing folder beneath is judged here itself, so it alone does not keep its parent reported.
    const namedBeneath = touched.some((p) => p.startsWith(`${rel}${sep}`) && !isStandingFolder(p))
    if (!isStandingFolder(rel) || namedBeneath) return true
    const full = join(root, rel)
    return !lstatSync(full).isDirectory() || readdirSync(full).length === 0
  })
}

/**
 * What the run has leaked so far: `trapped`, paths its children wrote into the trap (relative to it); `real`, paths in
 * the real runtime directory that fail the run (a CI runner only); `unattributed`, the same read away from CI.
 */
export function runLeaks(env: NodeJS.ProcessEnv): { trapped: string[]; real: string[]; unattributed: string[] } {
  const exempt = exemptPrefixes(env)
  const trapped =
    trapDir === null ? [] : withoutStandingFolders(trapDir, touchedSince(trapDir, PROCESS_START_MS, exempt))
  const touched = touchedSince(realRuntimeDir(), PROCESS_START_MS, exempt)
  return ON_CI_RUNNER ? { trapped, real: touched, unattributed: [] } : { trapped, real: [], unattributed: touched }
}

/** The paths that fail the run so far, as the mid-run check names them: the trapped ones marked `trap:`. */
export function failingLeaks(env: NodeJS.ProcessEnv): string[] {
  const { trapped, real } = runLeaks(env)
  return [...trapped.map((path) => `trap:${path}`), ...real]
}
