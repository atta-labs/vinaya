/**
 * The real-runtime-directory observer, shared by `real-runtime-guard.test.ts`
 * (the detector's own test, and a mid-run check) and `test-env-preload.ts`
 * (the end-of-run check every test process carries, so each CI shard and each
 * local run is covered, not just the process the guard test happens to be
 * listed in). Metadata only (`lstat`) — never a file's contents. It imports
 * nothing from `src/`, so it adds no dependent to any module's test selection.
 *
 * Every file whose mtime/ctime, and every directory whose birth time, is at or
 * after this process's own start was written during this run. The controller's
 * recomputable test-plan cache is always exempt because it is written before
 * the test command starts. Two further paths are exempt only when `VINAYA_TASK` says a
 * dispatched run is live, because that run legitimately writes them while its
 * own suite runs: `tasks-execution/<VINAYA_TASK>` and `tasks-execution/unscoped`.
 * A task whose `tasks-execution/<task>/driver.pid.json` names a running process
 * is live too: its folder and its `logs/<task>.ndjson` are exempt, since another
 * loop on this host writes them. A dead pid is not live and stays flagged. So is a
 * launched task holding no lock yet whose run record
 * (`tasks-execution/<task>/control/run/<runId>.json`) names a running process.
 *
 * The plan drafts folder (`plan-drafts`, directly under the runtime directory) is exempt whole: a plan tool on the host
 * stores drafts and review states there while tests run, and those files and their staging files are not a test's.
 *
 * The Log hooks' state folder (`logs/<repository>/.hook-state`) is skipped whole: a Claude Code or Codex session on
 * the host writes session and agent state, locks and staging files there during a run. Hooks can create both parent
 * folders, so their birth is also ignored when they hold this folder. Other paths beneath the parents are still judged.
 *
 * Liveness is read twice: once when this module loads, before any test writes,
 * and again at the check; a task live at either is exempt. A loop that is live
 * when this process starts and ends before the check (its lock removed, or left
 * naming a dead pid) wrote its folders during the run, so it stays exempt.
 * Known limits: a task live at start stays exempt for the whole run, even after
 * its loop ends; a loop that both starts and ends inside one run is live at
 * neither read and stays flagged; the instant between a launch claiming a task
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
 */
import { execFileSync } from 'node:child_process'
import { type Dirent, lstatSync, readdirSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, relative, sep } from 'node:path'

export const PROCESS_START_MS = Date.now() - process.uptime() * 1000 - 1000

/**
 * The control store's folder under a task's folder, and its run records' folder beneath it. Literals, not an
 * import, as the stream names below are; the background launch's test holds them equal to the real writer.
 */
export const CONTROL_RUN_RECORDS: readonly string[] = ['control', 'run']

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

/** Whether `rel` is an agent session's Log hook state folder (`logs/<repository>/.hook-state`) or a path beneath it. */
export function isAgentHookState(rel: string): boolean {
  const [logs, repository, state] = rel.split(sep)
  if (logs !== 'logs' || state !== '.hook-state' || repository === undefined) return false
  // Mirror the SDK's repoSegment output without making the guard depend on the SDK.
  if (repository === 'unresolved') return true
  return (
    repository.length <= 255 &&
    !repository.includes('..') &&
    /^[a-z0-9](?:[a-z0-9._-]*[a-z0-9])?-[a-z0-9](?:[a-z0-9._-]*[a-z0-9])?$/i.test(repository)
  )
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

export function exemptPrefixes(env: NodeJS.ProcessEnv): string[] {
  const task = env.VINAYA_TASK
  const controllerCache = join('tasks-execution', 'unscoped', 'output', 'test-run-cache.json')
  if (!task) return [controllerCache]
  return [
    join('tasks-execution', task),
    join('engine-runs', task),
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

/** Exempt prefixes for every task under `root` whose lock names a running process. */
export function liveTaskPrefixes(root: string): string[] {
  let tasks: string[]
  try {
    tasks = readdirSync(join(root, 'tasks-execution'))
  } catch {
    return []
  }
  // A live driver's Log lands in `logs/<owner>-<repo>/<task>.ndjson`, one folder per repository.
  let logFolders: string[]
  try {
    logFolders = readdirSync(join(root, 'logs')).filter((name) => !name.endsWith('.ndjson'))
  } catch {
    logFolders = []
  }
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
    if (live)
      out.push(
        join('tasks-execution', task),
        join('engine-runs', task),
        join('logs', `${task}.ndjson`),
        ...logFolders.map((folder) => join('logs', folder, `${task}.ndjson`))
      )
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
 * The walk uses listed entry types to skip delivery and hook state directories unread and to accept regular files
 * that name sanctioned appends. Those entries need no stat. `statFn` defaults to `lstatSync` and lets tests count
 * the stat calls for other entries.
 */
export function touchedSince(
  root: string,
  sinceMs: number,
  exempt: string[],
  liveAtStart: string[] = root === START_ROOT ? LIVE_AT_START : [],
  statFn: typeof lstatSync = lstatSync
): string[] {
  const touched: string[] = []
  // Repository folders under `logs` that hold a sanctioned append or a hook state directory.
  const sanctionedFolders = new Set<string>()
  const exemptAll = [...exempt, ...liveAtStart, ...liveTaskPrefixes(root)]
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
      // Use the path and listed type to skip exempt directories and record sanctioned files without a stat.
      if (entry.isDirectory()) {
        if (isLocalCopyDeliveryState(rel)) continue
        if (isAgentHookState(rel)) {
          sanctionedFolders.add(rel.split(sep)[1] as string)
          continue
        }
      }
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
        if (isAgentHookState(rel)) {
          sanctionedFolders.add(rel.split(sep)[1] as string)
          continue
        }
        if (st.birthtimeMs >= sinceMs && !isLocalCopyDeliveryState(rel) && !isPlanDraftsPath(rel)) touched.push(rel)
        walk(full)
      } else if (st.isFile() && isSanctionedAppend(rel)) {
        // Only a regular file: the append refuses anything else, so a symlink there is judged like any path.
        sanctionedFolders.add(rel.split(sep)[1] as string)
      } else if (st.isFile() && isLogCacheReaderIndex(rel)) {
        // A reader's index, not a write: see `isLogCacheReaderIndex`.
      } else if (st.isFile() && isLocalCopyDeliveryState(rel)) {
        // Any delivering process's state, not this run's: see `isLocalCopyDeliveryState`.
      } else if (st.isFile() && isPlanDraftsPath(rel)) {
        // A stored draft, review state or staging file, not this run's: see `isPlanDraftsPath`.
      } else if (st.mtimeMs >= sinceMs || st.ctimeMs >= sinceMs) touched.push(rel)
    }
  }
  walk(root)
  // A parent a sanctioned append or a Log hook created is not a leak of its own; every
  // other path beneath it was judged on its own above.
  return touched.filter((rel) => {
    if (sanctionedFolders.size === 0) return true
    const parts = rel.split(sep)
    if (parts[0] !== 'logs') return true
    if (parts.length === 1) return false
    return !(parts.length === 2 && sanctionedFolders.has(parts[1] as string))
  })
}
