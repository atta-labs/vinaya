/**
 * `vinaya task sweep` (`commands/task-sweep.ts`) and the start-of-run call of
 * the Engine runner
 * (`bin/run-engine.ts`, with its own runtime directory) — the one function that decides
 * whether a task's folder under `<runtimeDir>/tasks-execution/` still
 * earns its place on disk, and removes it when it doesn't.
 *
 * A task folder is `finished` — safe to remove — only once the forge itself
 * says so: its Issue is closed, or its pull request is merged or closed.
 * Everything else is kept: an open pull request, a live driver (checked
 * FIRST, and absolutely — nothing overrides it), a pause still awaiting a
 * decision, or a state this process could not read at all. Deleting is
 * irreversible (Traps to avoid), so every branch that cannot prove
 * `finished` falls back to keeping the folder and saying why, never to
 * guessing.
 *
 * `sweepLegacyLayout` is the second half (O3): the eight top-level
 * directories an earlier layout (or, for `drivers`, an operator's own hand)
 * left behind under the machine's Vinaya home (`run-paths.ts`'s
 * `LEGACY_TOP_LEVEL_DIRNAMES` — the only other file allowed to name them,
 * `run-paths-only.test.ts`), plus the one nested exception —
 * `outbox/dev-review-loop/<task>/`, O3's "outbox task folders" — living
 * inside the telemetry outbox root itself
 * (`run-paths.ts`'s `legacyOutboxTaskFoldersRoot`). Most of these carry no
 * repository segment at all, so an entry is attributed to THIS repository
 * only when its own path or its own record content names it — never
 * guessed from a bare task number, which repeats across repositories.
 */

import { execFile, execFileSync } from 'node:child_process'
import { chmodSync, lstatSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { join, sep, resolve as resolvePath } from 'node:path'
import { promisify } from 'node:util'
import { issueBranchName } from '@harness/workflow/tools/task-contract/task-branch-identity'
import { hasLabel } from '@harness/workflow/tools/task-contract/forge/labels'
import {
  developerBranchFor as realDeveloperBranchFor,
  fetchPrBody as realFetchPrBody,
  taskFromPrBody as realTaskFromPrBody
} from '../driver/developer-dispatch.js'
import { isDriverPidAlive as realIsDriverPidAlive } from '../driver/pause-resume.js'
import { GLOBAL_VINAYA_HOME } from '@harness/workflow/integration/config/compose.js'
import {
  DRIVER_LOCK_FILENAME,
  LEGACY_CONTROL_STORE,
  LEGACY_DISPATCH_RESUME,
  LEGACY_DRIVERS,
  LEGACY_LOOPS,
  LEGACY_TASK_RESUME,
  LEGACY_TOP_LEVEL_DIRNAMES,
  type LegacyTopLevelDirname,
  legacyOutboxTaskFoldersRoot,
  legacyTopLevelDir,
  repoSegment,
  resolveRepoSync,
  runPath,
  runtimeDirForThisRepo,
  type RunScope,
  scopeFromSegment,
  tasksExecutionRoot
} from '@harness/kernel/run-paths.js'

function sh(cmd: string, args: string[]): string {
  return execFileSync(cmd, args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe']
  }).trim()
}

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

function readIfExists(path: string): string | null {
  try {
    return readFileSync(path, 'utf8')
  } catch {
    return null
  }
}

// --- forge reads (this module's own, scoped to what classification needs) --

export type IssueState = 'OPEN' | 'CLOSED'
export type PrState = 'OPEN' | 'MERGED' | 'CLOSED'
export type PrLookup = { number: number; state: PrState; headSha?: string }

const PR_LOOKUP_FIELDS = 'number,state,headRefName,headRefOid'

function prLookupFrom(out: string, branch: string): PrLookup | null {
  const list = JSON.parse(out) as {
    number: number
    state: PrState
    headRefName: string
    headRefOid?: string
  }[]
  const found = list.find((p) => p.headRefName === branch)
  if (!found) return null
  return found.headRefOid
    ? { number: found.number, state: found.state, headSha: found.headRefOid }
    : { number: found.number, state: found.state }
}

/** The forge's own not-found answer for an Issue — distinct from every other read failure (network, auth, timeout), which stays "unreadable" and keeps the folder. */
export class IssueNotFoundError extends Error {
  constructor(issue: number) {
    super(`Issue #${issue} does not exist on the forge`)
    this.name = 'IssueNotFoundError'
  }
}

/** `gh issue view` on a number with no Issue fails with GraphQL's "Could not resolve to an Issue with the number of N". */
function isIssueNotFound(err: unknown): boolean {
  const stderr = (err as { stderr?: unknown } | null)?.stderr
  return /could not resolve to an issue/i.test(typeof stderr === 'string' ? stderr : String(stderr ?? ''))
}

/** Throws on any read failure — the caller reads that as "forge unreadable," never as a fabricated state. Throws `IssueNotFoundError` only for the forge's not-found answer. */
export function fetchIssueState(issue: number, repo: string): IssueState {
  let out: string
  try {
    out = sh('gh', ['issue', 'view', String(issue), '--repo', repo, '--json', 'state'])
  } catch (err) {
    if (isIssueNotFound(err)) throw new IssueNotFoundError(issue)
    throw err
  }
  return (JSON.parse(out) as { state: IssueState }).state
}

/** `null` when no pull request (of any state) has ever had `branch` as its head — a real, distinguishable answer from a read failure, which throws instead. `--state all` is deliberate: an OPEN-only lookup could never observe MERGED/CLOSED, the two states that decide `finished`. */
export function fetchPrForBranch(branch: string): PrLookup | null {
  const out = sh('gh', ['pr', 'list', '--head', branch, '--state', 'all', '--json', PR_LOOKUP_FIELDS])
  return prLookupFrom(out, branch)
}

// --- classification ---------------------------------------------------------

export type TaskFolderClass =
  | { kind: 'finished'; reason: string }
  | { kind: 'open'; reason: string }
  | { kind: 'paused'; reason: string }
  | { kind: 'live'; reason: string }
  | { kind: 'unknown'; reason: string }

type DriverLockRecord = { pid: number; startedAt: string }
type PauseStateRecord = { reason: string }

export type TaskSweepDeps = {
  runtimeDir: () => string
  isDriverPidAlive: (pid: number) => boolean
  readDriverLockForScope: (root: string, scope: RunScope) => DriverLockRecord | null
  readPauseStateForScope: (root: string, scope: RunScope) => PauseStateRecord | null
  fetchIssueState: (issue: number, repo: string) => IssueState
  developerBranchFor: (issue: number) => string
  fetchPrForBranch: (branch: string) => PrLookup | null
  fetchPrBody: (pr: number) => string
  taskFromPrBody: (body: string) => number | null
  rm: (path: string) => void
  resolveRepo: () => { owner: string; repo: string } | null
  /** True iff `sha` resolves to a real commit in THIS repository's own local object database — a pure, local, network-free identity check (`git cat-file -e <sha>^{commit}`) used to attribute a bare-task legacy record that carries a judged head but no branch/PR reference of its own. */
  commitExistsInThisRepo: (sha: string) => boolean
}

function readDriverLockForScope(root: string, scope: RunScope): DriverLockRecord | null {
  const raw = readIfExists(runPath(root, scope, { area: 'task', file: DRIVER_LOCK_FILENAME }))
  if (!raw) return null
  try {
    return JSON.parse(raw) as DriverLockRecord
  } catch {
    return null
  }
}

function readPauseStateForScope(root: string, scope: RunScope): PauseStateRecord | null {
  const raw = readIfExists(runPath(root, scope, { area: 'control', file: 'pause-state.json' }))
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as { reason?: unknown }
    return typeof parsed.reason === 'string' ? { reason: parsed.reason } : null
  } catch {
    return null
  }
}

function commitExistsInThisRepo(sha: string): boolean {
  try {
    sh('git', ['cat-file', '-e', `${sha}^{commit}`])
    return true
  } catch {
    return false
  }
}

/**
 * Gives the owner write permission on every directory of the tree at `path`, never following a symlink and
 * touching nothing outside it. A reviewer's candidate snapshot strips every write bit, and a read-only directory
 * cannot have its entries removed; unlinking a file needs write on its directory only, so files keep their modes.
 */
export function unlockDirectories(path: string): void {
  let info: ReturnType<typeof lstatSync>
  try {
    info = lstatSync(path)
  } catch {
    return
  }
  if (!info.isDirectory()) return
  chmodSync(path, info.mode | 0o700)
  for (const child of readdirSync(path)) unlockDirectories(join(path, child))
}

/** The default removal of a folder: unlock its read-only directories, then remove it. The caller has already refused a path outside its root and a symlink. */
export function removeTree(path: string): void {
  unlockDirectories(path)
  rmSync(path, { recursive: true, force: true })
}

export const defaultTaskSweepDeps: TaskSweepDeps = {
  runtimeDir: runtimeDirForThisRepo,
  isDriverPidAlive: realIsDriverPidAlive,
  readDriverLockForScope,
  readPauseStateForScope,
  fetchIssueState,
  developerBranchFor: realDeveloperBranchFor,
  fetchPrForBranch,
  fetchPrBody: realFetchPrBody,
  taskFromPrBody: realTaskFromPrBody,
  rm: removeTree,
  resolveRepo: resolveRepoSync,
  commitExistsInThisRepo
}

/**
 * The task Issue number this scope's classification runs against — `null`
 * when there genuinely is none to resolve (an `unscoped` dispatch, or a
 * `{pr}` scope whose body carries no `Closes #N`) or when reading it failed
 * (a `{pr}` scope whose body could not be fetched at all). The caller reads
 * `null` alongside the reason it was returned with, since the two failure
 * shapes above both mean "cannot classify," never "finished."
 */
function resolveIssueForScope(scope: RunScope, deps: TaskSweepDeps): { issue: number | null; reason?: string } {
  if (typeof scope === 'number') return { issue: scope }
  if (scope === 'unscoped') {
    return {
      issue: null,
      reason: 'unscoped dispatch folder — no Issue or PR to check against the forge'
    }
  }
  let body: string
  try {
    body = deps.fetchPrBody(scope.pr)
  } catch (err) {
    return {
      issue: null,
      reason: `could not read PR #${scope.pr}'s body to resolve its task: ${message(err)}`
    }
  }
  const issue = deps.taskFromPrBody(body)
  if (issue === null) {
    return {
      issue: null,
      reason: `PR #${scope.pr}'s body carries no \`Closes #N\` reference — cannot resolve its task`
    }
  }
  return { issue }
}

/**
 * O1/O4 — the entire keep-policy. A live driver wins outright, checked
 * before any forge read (Traps to avoid: "never remove a folder whose
 * driver lock names a live process"). Only then does a forge read decide
 * `finished` (Issue closed, or its pull request merged/closed) versus
 * `open`/`paused`; any read failure, or a scope with nothing to check
 * against the forge at all, is `unknown` — kept, and said so, never
 * removed (O1: "removes nothing when the forge cannot be read"). The one
 * exception is the forge's own not-found answer for the Issue
 * (`IssueNotFoundError`): that folder is an orphan, classified `finished`.
 */
export function classifyTaskFolder(
  scope: RunScope,
  root: string,
  deps: TaskSweepDeps = defaultTaskSweepDeps
): TaskFolderClass {
  const lock = deps.readDriverLockForScope(root, scope)
  if (lock && deps.isDriverPidAlive(lock.pid)) {
    return {
      kind: 'live',
      reason: `driver lock names live pid ${lock.pid} (started ${lock.startedAt})`
    }
  }

  const resolved = resolveIssueForScope(scope, deps)
  if (resolved.issue === null)
    return {
      kind: 'unknown',
      reason: resolved.reason ?? 'could not resolve a task to check'
    }
  const issue = resolved.issue

  // The Issue lookup must name this folder's repository: a missing Issue deletes the folder, so never read it from whatever repo `gh` infers from the cwd.
  const repo = deps.resolveRepo()
  if (!repo)
    return {
      kind: 'unknown',
      reason: `could not resolve the repository to look up Issue #${issue} in`
    }

  let issueState: IssueState
  try {
    issueState = deps.fetchIssueState(issue, `${repo.owner}/${repo.repo}`)
  } catch (err) {
    if (err instanceof IssueNotFoundError) return { kind: 'finished', reason: `${err.message} (orphaned folder)` }
    return {
      kind: 'unknown',
      reason: `could not read Issue #${issue}'s state from the forge: ${message(err)}`
    }
  }
  if (issueState === 'CLOSED') return { kind: 'finished', reason: `Issue #${issue} is closed` }

  let branch: string
  try {
    branch = deps.developerBranchFor(issue)
  } catch (err) {
    return {
      kind: 'unknown',
      reason: `could not derive Issue #${issue}'s developer branch: ${message(err)}`
    }
  }

  let pr: PrLookup | null
  try {
    pr = deps.fetchPrForBranch(branch)
  } catch (err) {
    return {
      kind: 'unknown',
      reason: `could not read the pull request for branch \`${branch}\`: ${message(err)}`
    }
  }

  if (pr && pr.state !== 'OPEN') {
    return {
      kind: 'finished',
      reason: `Issue #${issue} is open but PR #${pr.number} is ${pr.state.toLowerCase()}`
    }
  }

  const pause = deps.readPauseStateForScope(root, scope)
  if (pause) {
    return {
      kind: 'paused',
      reason: `paused (${pause.reason})${pr ? `, PR #${pr.number} open` : ', no pull request yet'}`
    }
  }

  return pr
    ? { kind: 'open', reason: `Issue #${issue} open, PR #${pr.number} open` }
    : { kind: 'open', reason: `Issue #${issue} open, no pull request yet` }
}

// --- removal safety (Traps to avoid) ----------------------------------------

/** Refuses a path outside `root`, and a path that is itself a symlink — the two guards the Traps demand ("refuse anything that resolves outside the run directory and never follow a symlink"). `path.resolve` is lexical only (it never dereferences the filesystem), so this check is safe to run before ever touching the real path. */
function assertSafeToRemove(target: string, root: string): void {
  const resolvedRoot = resolvePath(root)
  const resolvedTarget = resolvePath(target)
  if (resolvedTarget !== resolvedRoot && !resolvedTarget.startsWith(`${resolvedRoot}${sep}`)) {
    throw new Error(`refusing to remove ${target} — it does not resolve inside ${root}`)
  }
  try {
    if (lstatSync(target).isSymbolicLink()) {
      throw new Error(`refusing to remove ${target} — it is a symlink, never followed or removed as a directory`)
    }
  } catch (err) {
    if (err instanceof Error && 'code' in err && (err as NodeJS.ErrnoException).code === 'ENOENT') return
    throw err
  }
}

// --- modern-layout sweep (Part 1/2, O1) -------------------------------------

export type SweepEntry = { folder: string; reason: string }
export type SweepReport = { removed: SweepEntry[]; kept: SweepEntry[] }

function describeScope(scope: RunScope): string {
  if (scope === 'unscoped') return 'unscoped'
  if (typeof scope === 'number') return `Issue #${scope}`
  return `PR #${scope.pr}`
}

/** O1/O2 — the entire sweep of the current, unified layout: every folder under `tasksExecutionRoot`, classified and removed iff `finished`. `excludeScope` is the driver's own guard against sweeping the very task it is about to run (the driver) — never dropped by a standalone `task sweep` invocation, which has none. */
export function sweepModernTasks(deps: TaskSweepDeps = defaultTaskSweepDeps, excludeScope?: RunScope): SweepReport {
  const root = deps.runtimeDir()
  let names: string[]
  try {
    names = readdirSync(tasksExecutionRoot(root))
  } catch {
    return { removed: [], kept: [] }
  }

  const removed: SweepEntry[] = []
  const kept: SweepEntry[] = []
  for (const name of names) {
    const scope = scopeFromSegment(name)
    const label = describeScope(scope)
    if (excludeScope !== undefined && scopesEqual(scope, excludeScope)) {
      kept.push({
        folder: label,
        reason: 'this run’s own task — never swept by its own driver'
      })
      continue
    }
    const folderPath = runPath(root, scope, { area: 'task' })
    const cls = classifyTaskFolder(scope, root, deps)
    if (cls.kind === 'finished') {
      try {
        assertSafeToRemove(folderPath, root)
        deps.rm(folderPath)
        removed.push({ folder: label, reason: cls.reason })
      } catch (err) {
        kept.push({
          folder: label,
          reason: `finished (${cls.reason}) but could not be removed: ${message(err)}`
        })
      }
    } else {
      kept.push({ folder: label, reason: `${cls.kind} — ${cls.reason}` })
    }
  }
  return { removed, kept }
}

function scopesEqual(a: RunScope, b: RunScope): boolean {
  if (a === 'unscoped' || b === 'unscoped') return a === b
  if (typeof a === 'number' || typeof b === 'number') return a === b
  return a.pr === b.pr
}

// --- async lookups + concurrent modern-layout sweep -------------------------
// The driver's own start-of-run call (the driver) never uses the
// synchronous `classifyTaskFolder`/`sweepModernTasks` above: each folder
// there costs several sequential, blocking `gh` calls, and a driver running
// them one after another for every folder under `tasksExecutionRoot` starves
// the event loop that carries a concurrently dispatched agent's own output
// (Traps to avoid). Everything below is a non-blocking mirror of the same
// keep-policy, reached ONLY from the driver's own call — `vinaya task sweep`
// keeps using the synchronous functions above, unchanged.

const execFileAsync = promisify(execFile)

async function shAsync(cmd: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync(cmd, args, { encoding: 'utf8' })
  return stdout.trim()
}

/** Async twin of `fetchIssueState` — same `gh` call and result shape, non-blocking. */
export async function fetchIssueStateAsync(issue: number, repo: string): Promise<IssueState> {
  let out: string
  try {
    out = await shAsync('gh', ['issue', 'view', String(issue), '--repo', repo, '--json', 'state'])
  } catch (err) {
    if (isIssueNotFound(err)) throw new IssueNotFoundError(issue)
    throw err
  }
  return (JSON.parse(out) as { state: IssueState }).state
}

/** Async twin of `fetchPrForBranch` — same `gh` call and result shape, non-blocking. */
export async function fetchPrForBranchAsync(branch: string): Promise<PrLookup | null> {
  const out = await shAsync('gh', ['pr', 'list', '--head', branch, '--state', 'all', '--json', PR_LOOKUP_FIELDS])
  return prLookupFrom(out, branch)
}

/** Async twin of `fetchPrBody` — same `gh` call and result shape, non-blocking. */
export async function fetchPrBodyAsync(pr: number): Promise<string> {
  const out = await shAsync('gh', ['pr', 'view', String(pr), '--json', 'body'])
  return (JSON.parse(out) as { body: string }).body
}

async function fetchIssueTitleAsync(issueNumber: number): Promise<string> {
  const out = await shAsync('gh', ['issue', 'view', String(issueNumber), '--json', 'title'])
  return (JSON.parse(out) as { title: string }).title
}

async function fetchIssueLabelsAsync(issueNumber: number): Promise<string[]> {
  const out = await shAsync('gh', ['issue', 'view', String(issueNumber), '--json', 'labels'])
  return (JSON.parse(out) as { labels: { name: string }[] }).labels.map((l) => l.name)
}

const ISSUE_TITLE_SHAPE = /^\[([^\]]+)\]\s+(\d+)\s+[—-]/

/**
 * Async twin of `developerBranchFor` (`dev-review-loop/developer-dispatch.ts`)
 * — the same two-shape rule (`task/<tranche>/<n>` off a `vinaya/tranche:*`
 * Issue's title, `task/issue-<n>` otherwise), reimplemented here on
 * non-blocking `gh` calls rather than imported: the original shells out
 * synchronously, which this sweep can never do without starving the agent's
 * own output.
 */
export async function developerBranchForAsync(issueNumber: number): Promise<string> {
  const labels = await fetchIssueLabelsAsync(issueNumber)
  if (!hasLabel('tranche', labels)) return issueBranchName(issueNumber)
  const title = await fetchIssueTitleAsync(issueNumber)
  const m = ISSUE_TITLE_SHAPE.exec(title)
  if (m) return `task/${m[1]}/${m[2]}`
  throw new Error(
    `developerBranchForAsync: Issue #${issueNumber}'s title \`${title}\` does not match the \`[<tranche>] <n> — …\` shape, but it carries a vinaya/tranche:* label — cannot derive the developer's branch.`
  )
}

export type WorktreeEntry = {
  path: string
  branch: string | null
  locked: boolean
}
export type WorktreeListing = { main: string; entries: WorktreeEntry[] }

/** Parses `git worktree list --porcelain`: blank-line separated blocks, the first being the main worktree. The branch is read from the `branch refs/heads/…` line, never from the folder's name. */
export function parseWorktreeList(porcelain: string): WorktreeListing {
  const entries: WorktreeEntry[] = []
  for (const block of porcelain.split(/\n\s*\n/)) {
    let path: string | null = null
    let branch: string | null = null
    let locked = false
    for (const line of block.split('\n')) {
      if (line.startsWith('worktree ')) path = line.slice('worktree '.length)
      else if (line.startsWith('branch refs/heads/')) branch = line.slice('branch refs/heads/'.length)
      else if (line === 'locked' || line.startsWith('locked ')) locked = true
    }
    if (path !== null) entries.push({ path, branch, locked })
  }
  const main = entries[0]?.path
  if (main === undefined) throw new Error('`git worktree list --porcelain` reported no worktree')
  return { main, entries: entries.slice(1) }
}

async function listWorktreesAsync(): Promise<WorktreeListing> {
  return parseWorktreeList(await shAsync('git', ['worktree', 'list', '--porcelain']))
}

export async function worktreeHasUncommittedAsync(path: string): Promise<boolean> {
  // `dirty`: git starts nothing inside a repository the worktree holds, and still lists a new commit of one.
  return (await shAsync('git', ['-C', path, 'status', '--porcelain', '--ignore-submodules=dirty'])) !== ''
}

export async function worktreeHasUnpushedCommitsAsync(path: string, prHeadSha: string | null): Promise<boolean> {
  const head = await shAsync('git', ['-C', path, 'rev-parse', 'HEAD'])
  if (prHeadSha !== null && head === prHeadSha) return false
  return (await shAsync('git', ['-C', path, 'branch', '-r', '--contains', head])) === ''
}

export async function removeWorktreeAsync(main: string, path: string): Promise<void> {
  await shAsync('git', ['-C', main, 'worktree', 'remove', path])
  await shAsync('git', ['-C', main, 'worktree', 'prune'])
}

export type TaskSweepAsyncDeps = {
  runtimeDir: () => string
  isDriverPidAlive: (pid: number) => boolean
  readDriverLockForScope: (root: string, scope: RunScope) => DriverLockRecord | null
  readPauseStateForScope: (root: string, scope: RunScope) => PauseStateRecord | null
  fetchIssueState: (issue: number, repo: string) => Promise<IssueState>
  developerBranchFor: (issue: number) => Promise<string>
  fetchPrForBranch: (branch: string) => Promise<PrLookup | null>
  fetchPrBody: (pr: number) => Promise<string>
  taskFromPrBody: (body: string) => number | null
  rm: (path: string) => void
  resolveRepo: () => { owner: string; repo: string } | null
  /** The repository's main worktree and every worktree `git worktree list --porcelain` reports, from any checkout of it. */
  listWorktrees: () => Promise<WorktreeListing>
  /** True iff `git status --porcelain` in `path` names anything — tracked change or untracked, non-ignored file. */
  worktreeHasUncommitted: (path: string) => Promise<boolean>
  /** True iff the worktree's HEAD is a commit no remote holds: neither the pull request's own head nor reachable from any remote-tracking ref. */
  worktreeHasUnpushedCommits: (path: string, prHeadSha: string | null) => Promise<boolean>
  /** `git worktree remove` (never forced) followed by `git worktree prune`, run against the main worktree. */
  removeWorktree: (main: string, path: string) => Promise<void>
}

export const defaultTaskSweepAsyncDeps: TaskSweepAsyncDeps = {
  runtimeDir: runtimeDirForThisRepo,
  isDriverPidAlive: realIsDriverPidAlive,
  readDriverLockForScope,
  readPauseStateForScope,
  fetchIssueState: fetchIssueStateAsync,
  developerBranchFor: developerBranchForAsync,
  fetchPrForBranch: fetchPrForBranchAsync,
  fetchPrBody: fetchPrBodyAsync,
  taskFromPrBody: realTaskFromPrBody,
  rm: removeTree,
  resolveRepo: resolveRepoSync,
  listWorktrees: listWorktreesAsync,
  worktreeHasUncommitted: worktreeHasUncommittedAsync,
  worktreeHasUnpushedCommits: worktreeHasUnpushedCommitsAsync,
  removeWorktree: removeWorktreeAsync
}

async function resolveIssueForScopeAsync(
  scope: RunScope,
  deps: TaskSweepAsyncDeps
): Promise<{ issue: number | null; reason?: string }> {
  if (typeof scope === 'number') return { issue: scope }
  if (scope === 'unscoped') {
    return {
      issue: null,
      reason: 'unscoped dispatch folder — no Issue or PR to check against the forge'
    }
  }
  let body: string
  try {
    body = await deps.fetchPrBody(scope.pr)
  } catch (err) {
    return {
      issue: null,
      reason: `could not read PR #${scope.pr}'s body to resolve its task: ${message(err)}`
    }
  }
  const issue = deps.taskFromPrBody(body)
  if (issue === null) {
    return {
      issue: null,
      reason: `PR #${scope.pr}'s body carries no \`Closes #N\` reference — cannot resolve its task`
    }
  }
  return { issue }
}

/**
 * Async twin of `classifyTaskFolder` — identical keep-policy, identical
 * reason strings for identical forge answers (O4), the only difference
 * being non-blocking lookups. Kept as a full mirror rather than sharing an
 * implementation because the sync original's own deps (`TaskSweepDeps`) are
 * load-bearing for `vinaya task sweep`'s existing, unmodified tests — this
 * function exists only for the driver's own start-of-run call.
 */
export async function classifyTaskFolderAsync(
  scope: RunScope,
  root: string,
  deps: TaskSweepAsyncDeps = defaultTaskSweepAsyncDeps
): Promise<TaskFolderClass> {
  const lock = deps.readDriverLockForScope(root, scope)
  if (lock && deps.isDriverPidAlive(lock.pid)) {
    return {
      kind: 'live',
      reason: `driver lock names live pid ${lock.pid} (started ${lock.startedAt})`
    }
  }

  const resolved = await resolveIssueForScopeAsync(scope, deps)
  if (resolved.issue === null)
    return {
      kind: 'unknown',
      reason: resolved.reason ?? 'could not resolve a task to check'
    }
  const issue = resolved.issue

  // The Issue lookup must name this folder's repository: a missing Issue deletes the folder, so never read it from whatever repo `gh` infers from the cwd.
  const repo = deps.resolveRepo()
  if (!repo)
    return {
      kind: 'unknown',
      reason: `could not resolve the repository to look up Issue #${issue} in`
    }

  let issueState: IssueState
  try {
    issueState = await deps.fetchIssueState(issue, `${repo.owner}/${repo.repo}`)
  } catch (err) {
    if (err instanceof IssueNotFoundError) return { kind: 'finished', reason: `${err.message} (orphaned folder)` }
    return {
      kind: 'unknown',
      reason: `could not read Issue #${issue}'s state from the forge: ${message(err)}`
    }
  }
  if (issueState === 'CLOSED') return { kind: 'finished', reason: `Issue #${issue} is closed` }

  let branch: string
  try {
    branch = await deps.developerBranchFor(issue)
  } catch (err) {
    return {
      kind: 'unknown',
      reason: `could not derive Issue #${issue}'s developer branch: ${message(err)}`
    }
  }

  let pr: PrLookup | null
  try {
    pr = await deps.fetchPrForBranch(branch)
  } catch (err) {
    return {
      kind: 'unknown',
      reason: `could not read the pull request for branch \`${branch}\`: ${message(err)}`
    }
  }

  if (pr && pr.state !== 'OPEN') {
    return {
      kind: 'finished',
      reason: `Issue #${issue} is open but PR #${pr.number} is ${pr.state.toLowerCase()}`
    }
  }

  const pause = deps.readPauseStateForScope(root, scope)
  if (pause) {
    return {
      kind: 'paused',
      reason: `paused (${pause.reason})${pr ? `, PR #${pr.number} open` : ', no pull request yet'}`
    }
  }

  return pr
    ? { kind: 'open', reason: `Issue #${issue} open, PR #${pr.number} open` }
    : { kind: 'open', reason: `Issue #${issue} open, no pull request yet` }
}

/** "Small bounded concurrency" (Traps to avoid) — enough to cut a long serial sweep down substantially without opening dozens of `gh` subprocesses at once. */
const SWEEP_CONCURRENCY = 4

export type SweepAsyncDecision = {
  completed: number
  total: number
  folder: string
  removed: boolean
  /** `true` only when the folder was finished but its removal threw. */
  failed?: boolean
  reason: string
}

/**
 * The driver's own start-of-run sweep (O1/O2/O3): every folder under
 * `tasksExecutionRoot`, classified concurrently (bounded by
 * `SWEEP_CONCURRENCY`) over non-blocking `gh` lookups, `onDecision` called
 * once per folder AS its own decision is made — never batched after every
 * lookup finishes — carrying a running count. A folder found `finished` is
 * classified a SECOND time, immediately before it is removed (Traps to
 * avoid): a task revived since the first read (its Issue reopened, its pull
 * request moved) is never deleted on a stale answer. The final
 * `SweepReport` is built in the directory listing's own order, independent
 * of completion order, so it reads the same as the synchronous sweep's for
 * the same forge state (O4).
 */
export async function sweepModernTasksAsync(
  excludeScope: RunScope | undefined,
  onDecision: (decision: SweepAsyncDecision) => void,
  deps: TaskSweepAsyncDeps = defaultTaskSweepAsyncDeps,
  concurrency: number = SWEEP_CONCURRENCY
): Promise<SweepReport> {
  const root = deps.runtimeDir()
  let names: string[]
  try {
    names = readdirSync(tasksExecutionRoot(root))
  } catch {
    names = []
  }

  const total = names.length
  const results: { removed: boolean; entry: SweepEntry }[] = new Array(total)
  let completed = 0
  let cursor = 0

  async function decide(index: number): Promise<void> {
    const name = names[index] as string
    const scope = scopeFromSegment(name)
    const label = describeScope(scope)

    if (excludeScope !== undefined && scopesEqual(scope, excludeScope)) {
      const reason = 'this run’s own task — never swept by its own driver'
      results[index] = { removed: false, entry: { folder: label, reason } }
      completed++
      onDecision({ completed, total, folder: label, removed: false, reason })
      return
    }

    const folderPath = runPath(root, scope, { area: 'task' })
    const cls = await classifyTaskFolderAsync(scope, root, deps)
    if (cls.kind !== 'finished') {
      const reason = `${cls.kind} — ${cls.reason}`
      results[index] = { removed: false, entry: { folder: label, reason } }
      completed++
      onDecision({ completed, total, folder: label, removed: false, reason })
      return
    }

    // O4/Traps: classify again immediately before removing. If the answer
    // changed — the Issue reopened, the pull request moved — the folder is
    // kept, never deleted on the FIRST, now-stale read.
    const recheck = await classifyTaskFolderAsync(scope, root, deps)
    if (recheck.kind !== 'finished') {
      const reason = `${recheck.kind} — ${recheck.reason}`
      results[index] = { removed: false, entry: { folder: label, reason } }
      completed++
      onDecision({ completed, total, folder: label, removed: false, reason })
      return
    }

    try {
      assertSafeToRemove(folderPath, root)
      deps.rm(folderPath)
      results[index] = {
        removed: true,
        entry: { folder: label, reason: recheck.reason }
      }
      completed++
      onDecision({
        completed,
        total,
        folder: label,
        removed: true,
        reason: recheck.reason
      })
    } catch (err) {
      const reason = `finished (${recheck.reason}) but could not be removed: ${message(err)}`
      results[index] = { removed: false, entry: { folder: label, reason } }
      completed++
      onDecision({ completed, total, folder: label, removed: false, failed: true, reason })
    }
  }

  async function worker(): Promise<void> {
    while (cursor < names.length) {
      const index = cursor++
      await decide(index)
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, names.length) }, () => worker()))

  const removed: SweepEntry[] = []
  const kept: SweepEntry[] = []
  for (const r of results) {
    if (r.removed) removed.push(r.entry)
    else kept.push(r.entry)
  }

  const worktrees = await sweepWorktreesAsync(root, names, excludeScope, onDecision, deps)
  removed.push(...worktrees.removed)
  kept.push(...worktrees.kept)
  const engineRuns = await sweepEngineRunsAsync(root, excludeScope, onDecision, deps, concurrency)
  removed.push(...engineRuns.removed)
  kept.push(...engineRuns.kept)
  return { removed, kept }
}

// --- Engine run folders under `<runtimeDir>/engine-runs/` -------------------
// The Engine runner keeps a run's checkpoints, trace and generated files in
// `<runtimeDir>/engine-runs/<task>`, a second folder per task that nothing
// else removes. The same classification decides it as the task folder.

const ENGINE_RUNS_DIRNAME = 'engine-runs'

async function sweepEngineRunsAsync(
  root: string,
  excludeScope: RunScope | undefined,
  onDecision: (decision: SweepAsyncDecision) => void,
  deps: TaskSweepAsyncDeps,
  concurrency: number
): Promise<SweepReport> {
  const engineRunsRoot = join(root, ENGINE_RUNS_DIRNAME)
  let names: string[]
  try {
    names = readdirSync(engineRunsRoot).filter((name) => /^\d+$/.test(name))
  } catch {
    return { removed: [], kept: [] }
  }
  const total = names.length
  const results: { removed: boolean; entry: SweepEntry }[] = new Array(total)
  let completed = 0
  let cursor = 0

  async function decide(index: number): Promise<void> {
    const name = names[index] as string
    const scope: RunScope = Number(name)
    const label = `engine run ${describeScope(scope)}`
    const settle = (wasRemoved: boolean, reason: string, failed = false): void => {
      results[index] = { removed: wasRemoved, entry: { folder: label, reason } }
      completed++
      onDecision({ completed, total, folder: label, removed: wasRemoved, ...(failed ? { failed } : {}), reason })
    }
    if (excludeScope !== undefined && scopesEqual(scope, excludeScope)) {
      settle(false, 'this run’s own task — never swept by its own driver')
      return
    }
    const cls = await classifyTaskFolderAsync(scope, root, deps)
    if (cls.kind !== 'finished') {
      settle(false, `${cls.kind} — ${cls.reason}`)
      return
    }
    // Same discipline as a task folder: read again immediately before removing.
    const recheck = await classifyTaskFolderAsync(scope, root, deps)
    if (recheck.kind !== 'finished') {
      settle(false, `${recheck.kind} — ${recheck.reason}`)
      return
    }
    const folderPath = join(engineRunsRoot, name)
    try {
      assertSafeToRemove(folderPath, root)
      deps.rm(folderPath)
      settle(true, recheck.reason)
    } catch (err) {
      settle(false, `finished (${recheck.reason}) but could not be removed: ${message(err)}`, true)
    }
  }

  async function worker(): Promise<void> {
    while (cursor < names.length) {
      const index = cursor++
      await decide(index)
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, names.length) }, () => worker()))

  const removed: SweepEntry[] = []
  const kept: SweepEntry[] = []
  for (const r of results) (r.removed ? removed : kept).push(r.entry)
  return { removed, kept }
}

// --- task worktrees under `.worktrees/` -------------------------------------
// Every task the loop runs gets its own checkout, with its own installed
// dependencies. Its own run removes it as it ends, and the start-of-run sweep
// removes what was left. Both make the same decision as for a task
// folder, on a second location — but a checkout can hold work that exists
// nowhere else, so on top of the pull-request state it must also be fully
// pushed and clean.

type WorktreeClass = { kind: 'finished'; reason: string } | { kind: 'keep'; reason: string }

/** Branches whose task a live driver lock names. `null` when a live lock's task could not be resolved to a branch — the caller then keeps every worktree, since a live task cannot be told from a finished one. */
async function liveTaskBranches(root: string, names: string[], deps: TaskSweepAsyncDeps): Promise<Set<string> | null> {
  const live = new Set<string>()
  for (const name of names) {
    const scope = scopeFromSegment(name)
    const lock = deps.readDriverLockForScope(root, scope)
    if (!lock || !deps.isDriverPidAlive(lock.pid)) continue
    try {
      const resolved = await resolveIssueForScopeAsync(scope, deps)
      if (resolved.issue === null) return null
      live.add(await deps.developerBranchFor(resolved.issue))
    } catch {
      return null
    }
  }
  return live
}

async function classifyWorktree(
  entry: WorktreeEntry,
  liveBranches: Set<string> | null,
  ownBranch: string | null,
  deps: TaskSweepAsyncDeps
): Promise<WorktreeClass> {
  const keep = (reason: string): WorktreeClass => ({ kind: 'keep', reason })
  const branch = entry.branch
  if (branch === null) return keep('no branch checked out')
  if (!branch.startsWith('task/')) return keep(`\`${branch}\` is not a task branch`)
  if (branch === ownBranch) return keep('this run’s own task — never swept by its own driver')
  if (entry.locked) return keep('the worktree is locked')
  if (liveBranches === null) return keep('a live driver lock names a task that could not be resolved to a branch')
  if (liveBranches.has(branch)) return keep('a live driver lock names this task')

  let pr: PrLookup | null
  try {
    pr = await deps.fetchPrForBranch(branch)
  } catch (err) {
    return keep(`could not read the pull request for branch \`${branch}\`: ${message(err)}`)
  }
  if (pr === null) return keep('no pull request exists for its branch')
  if (pr.state === 'OPEN') return keep(`PR #${pr.number} is open`)

  try {
    if (await deps.worktreeHasUncommitted(entry.path)) return keep('it has uncommitted changes')
    if (await deps.worktreeHasUnpushedCommits(entry.path, pr.headSha ?? null)) {
      return keep('its branch has commits the remote lacks')
    }
  } catch (err) {
    return keep(`could not inspect the worktree: ${message(err)}`)
  }
  return {
    kind: 'finished',
    reason: `PR #${pr.number} is ${pr.state.toLowerCase()}, fully pushed and clean`
  }
}

/** The worktrees the loop may ever remove: those under the main worktree's `.worktrees/`. */
function loopWorktrees(listing: WorktreeListing): WorktreeEntry[] {
  const worktreesDir = `${resolvePath(listing.main, '.worktrees')}${sep}`
  return listing.entries.filter((e) => resolvePath(e.path).startsWith(worktreesDir))
}

function worktreeLabel(listing: WorktreeListing, entry: WorktreeEntry): string {
  return `worktree ${resolvePath(entry.path).slice(resolvePath(listing.main).length + 1)}`
}

export type TaskWorktreeRemoval = { outcome: 'removed' | 'kept' | 'failed'; folder: string; reason: string }

/** Every task folder's name, for the live-lock read; `null` when the directory is there and cannot be listed. */
function taskFolderNames(root: string): string[] | null {
  try {
    return readdirSync(tasksExecutionRoot(root))
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'ENOENT' ? [] : null
  }
}

/**
 * Removes one finished task's worktree, for the run of that task that is ending: the worktree of the task's
 * developer branch, decided by `classifyWorktree` as the start-of-run sweep decides it, and decided a second
 * time immediately before the removal. No branch counts as the caller's own: the caller has released its
 * driver lock, so a live lock on the task is another run of it. No task folder and no Engine run folder is touched.
 */
export async function removeFinishedTaskWorktree(
  task: number,
  deps: TaskSweepAsyncDeps = defaultTaskSweepAsyncDeps
): Promise<TaskWorktreeRemoval> {
  const unnamed = 'the worktree of this task'
  let listing: WorktreeListing
  let branch: string
  try {
    listing = await deps.listWorktrees()
    branch = await deps.developerBranchFor(task)
  } catch (err) {
    return { outcome: 'kept', folder: unnamed, reason: `could not look it up: ${message(err)}` }
  }
  const entry = loopWorktrees(listing).find((e) => e.branch === branch)
  if (!entry) {
    return { outcome: 'kept', folder: unnamed, reason: `no worktree under .worktrees/ has \`${branch}\` checked out` }
  }
  const folder = worktreeLabel(listing, entry)
  const root = deps.runtimeDir()
  const classify = async (): Promise<WorktreeClass> => {
    const names = taskFolderNames(root)
    if (names === null) {
      return { kind: 'keep', reason: 'the task folders could not be listed, so a live run cannot be ruled out' }
    }
    return classifyWorktree(entry, await liveTaskBranches(root, names, deps), null, deps)
  }

  const first = await classify()
  if (first.kind === 'keep') return { outcome: 'kept', folder, reason: first.reason }
  const recheck = await classify()
  if (recheck.kind === 'keep') return { outcome: 'kept', folder, reason: recheck.reason }
  try {
    await deps.removeWorktree(listing.main, entry.path)
  } catch (err) {
    return { outcome: 'failed', folder, reason: `finished (${recheck.reason}) but ${message(err)}` }
  }
  return { outcome: 'removed', folder, reason: recheck.reason }
}

async function sweepWorktreesAsync(
  root: string,
  folderNames: string[],
  excludeScope: RunScope | undefined,
  onDecision: (decision: SweepAsyncDecision) => void,
  deps: TaskSweepAsyncDeps
): Promise<SweepReport> {
  const removed: SweepEntry[] = []
  const kept: SweepEntry[] = []
  let listing: WorktreeListing
  try {
    listing = await deps.listWorktrees()
  } catch {
    return { removed, kept }
  }
  const candidates = loopWorktrees(listing)
  if (candidates.length === 0) return { removed, kept }

  let ownBranch: string | null = null
  if (typeof excludeScope === 'number') {
    try {
      ownBranch = await deps.developerBranchFor(excludeScope)
    } catch {
      ownBranch = null
    }
  }
  const liveBranches = await liveTaskBranches(root, folderNames, deps)

  let completed = 0
  const total = candidates.length
  const record = (label: string, wasRemoved: boolean, reason: string, failed = false): void => {
    ;(wasRemoved ? removed : kept).push({ folder: label, reason })
    completed++
    onDecision({
      completed,
      total,
      folder: label,
      removed: wasRemoved,
      ...(failed ? { failed } : {}),
      reason
    })
  }

  for (const entry of candidates) {
    const label = worktreeLabel(listing, entry)
    const cls = await classifyWorktree(entry, liveBranches, ownBranch, deps)
    if (cls.kind === 'keep') {
      record(label, false, `kept — ${cls.reason}`)
      continue
    }
    // Same discipline as a task folder: read again immediately before removing.
    const recheck = await classifyWorktree(entry, liveBranches, ownBranch, deps)
    if (recheck.kind === 'keep') {
      record(label, false, `kept — ${recheck.reason}`)
      continue
    }
    try {
      await deps.removeWorktree(listing.main, entry.path)
      record(label, true, recheck.reason)
    } catch (err) {
      record(label, false, `finished (${recheck.reason}) but could not be removed: ${message(err)}`, true)
    }
  }
  return { removed, kept }
}

// --- earlier-layout listing and attribution (Part 4, O3) -------------------

export type LegacyAttribution =
  | { kind: 'this-repo'; scope: RunScope }
  | { kind: 'other-repo' }
  | { kind: 'unattributable'; reason: string }

export type LegacyEntry = {
  /** One of `LEGACY_TOP_LEVEL_DIRNAMES`, or `LEGACY_OUTBOX_TASK_FOLDERS_LABEL` for O3's own "outbox task folders" category — the one tree nested inside `outbox/` rather than sitting directly under the home. */
  dirname: LegacyTopLevelDirname | typeof LEGACY_OUTBOX_TASK_FOLDERS_LABEL
  path: string
  attribution: LegacyAttribution
  class?: TaskFolderClass
  removed: boolean
}

export type LegacyReport = { entries: LegacyEntry[] }

/** A `manifest/*.json` record under a legacy task folder is the one place a bare, repository-less task folder ever stated its own repository OUTRIGHT (`ManifestRecordIdentity.repository`, `owner/repo`) — checked first, and authoritative when present: this is a fact the record itself asserts, never a match this function goes on to infer. */
function manifestRepositoryFor(taskDir: string): string | null {
  let files: string[]
  try {
    files = readdirSync(join(taskDir, 'manifest'))
  } catch {
    return null
  }
  for (const file of files) {
    const raw = readIfExists(join(taskDir, 'manifest', file))
    if (!raw) continue
    try {
      const parsed = JSON.parse(raw) as { repository?: unknown }
      if (typeof parsed.repository === 'string') return parsed.repository
    } catch {
      // Not a record this reads — keep looking at the rest.
    }
  }
  return null
}

/** `pause-state.json`'s own `branch`/`prNumber` (the `outbox/dev-review-loop/<task>/` shape), or `escalation/*.json`'s own `branch`/`pr` (the `control-store/<task>/` shape) — the two record shapes this codebase's history actually wrote a branch+PR reference into, read the same way. */
function branchAndPrFrom(raw: string): { branch: string; pr: number } | null {
  try {
    const parsed = JSON.parse(raw) as {
      branch?: unknown
      prNumber?: unknown
      pr?: unknown
    }
    const branch = typeof parsed.branch === 'string' ? parsed.branch : null
    const pr = typeof parsed.prNumber === 'number' ? parsed.prNumber : typeof parsed.pr === 'number' ? parsed.pr : null
    return branch && pr !== null && pr > 0 ? { branch, pr } : null
  } catch {
    return null
  }
}

const JUDGED_HEAD_RE = /^Judged head: ([0-9a-f]{7,40})$/m

function unattributable(reason: string): LegacyAttribution {
  return { kind: 'unattributable', reason }
}

/**
 * A bare, repository-less task folder — `control-store/<task>/` or
 * `outbox/dev-review-loop/<task>/` — is attributed to this repository only
 * through its own records naming it, tried in order from strongest to
 * weakest: a manifest's explicit `repository` field (authoritative, both
 * directions); failing that, a `branch`+PR pair (`pause-state.json`, or any
 * `escalation/*.json`) verified against a REAL pull request this repository
 * itself has on that exact branch and number; failing that, a held round
 * verdict's own `Judged head:` sha, verified as a real commit in this
 * repository's own local history. The last two are positive-only signals —
 * absence never asserts `other-repo`, only `unattributable` — since a
 * missing PR or an unresolvable sha could equally mean "gone", not
 * "elsewhere."
 */
function attributeBareTaskFolder(
  taskDir: string,
  task: number,
  currentRepo: string | null,
  deps: TaskSweepDeps
): LegacyAttribution {
  if (currentRepo === null) {
    return unattributable('this repository could not be resolved to compare against')
  }

  const manifestRepo = manifestRepositoryFor(taskDir)
  if (manifestRepo !== null) {
    return manifestRepo === currentRepo ? { kind: 'this-repo', scope: task } : { kind: 'other-repo' }
  }

  const candidateRecords: string[] = []
  const pauseState = readIfExists(join(taskDir, 'pause-state.json'))
  if (pauseState) candidateRecords.push(pauseState)
  try {
    for (const name of readdirSync(join(taskDir, 'escalation'))) {
      const raw = readIfExists(join(taskDir, 'escalation', name))
      if (raw) candidateRecords.push(raw)
    }
  } catch {
    // No escalation/ subdirectory here — nothing more to add.
  }
  for (const raw of candidateRecords) {
    const found = branchAndPrFrom(raw)
    if (!found) continue
    try {
      const pr = deps.fetchPrForBranch(found.branch)
      if (pr && pr.number === found.pr) return { kind: 'this-repo', scope: task }
    } catch {
      // Forge unreadable for this record — try the next one, or the round-verdict fallback below.
    }
  }

  let entries: string[]
  try {
    entries = readdirSync(taskDir)
  } catch {
    entries = []
  }
  for (const name of entries) {
    if (!/^round-\d+-(?:reviewer|security)\.md$/.test(name)) continue
    const text = readIfExists(join(taskDir, name))
    const headMatch = text ? JUDGED_HEAD_RE.exec(text) : null
    if (headMatch?.[1] && deps.commitExistsInThisRepo(headMatch[1])) return { kind: 'this-repo', scope: task }
  }

  return unattributable('no manifest record, pause/escalation record, or round verdict names a repository')
}

const LOOPS_LOG_RE = /^(\d+)\.log$/
const DISPATCH_RESUME_RE = /-(issue(\d+)|pr(\d+)|unscoped)\.json$/
const TASK_RESUME_ESCALATION_RE = /^(\d+)-\d+-.+\.json$/

function currentRepoSegment(deps: TaskSweepDeps): {
  full: string | null
  segment: string
} {
  const repo = deps.resolveRepo()
  return {
    full: repo ? `${repo.owner}/${repo.repo}` : null,
    segment: repoSegment(repo)
  }
}

/**
 * O3 — every earlier-layout entry, attributed where its own path or its own
 * records name this repository, `unattributable` everywhere else (never
 * guessed). `removeAttributed` (`--include-legacy`) removes only the
 * entries this pass could both attribute to this repository AND classify
 * `finished` — every other entry, attributable or not, is only ever
 * reported.
 */
export function sweepLegacyLayout(
  removeAttributed: boolean,
  deps: TaskSweepDeps = defaultTaskSweepDeps,
  home: string = GLOBAL_VINAYA_HOME
): LegacyReport {
  const root = deps.runtimeDir()
  const repo = currentRepoSegment(deps)
  const entries: LegacyEntry[] = []

  for (const dirname of LEGACY_TOP_LEVEL_DIRNAMES) {
    const dir = legacyTopLevelDir(home, dirname)
    let names: string[]
    try {
      names = readdirSync(dir)
    } catch {
      continue
    }
    if (dirname === LEGACY_CONTROL_STORE) {
      for (const name of names) {
        if (!/^\d+$/.test(name)) continue
        const task = Number(name)
        const attribution = attributeBareTaskFolder(join(dir, name), task, repo.full, deps)
        entries.push(buildLegacyEntry(dirname, join(dir, name), attribution, root, deps, removeAttributed, home))
      }
    } else if (dirname === LEGACY_LOOPS) {
      for (const repoDirName of names) {
        const repoDir = join(dir, repoDirName)
        let logNames: string[]
        try {
          logNames = readdirSync(repoDir)
        } catch {
          continue
        }
        for (const logName of logNames) {
          const m = LOOPS_LOG_RE.exec(logName)
          const attribution: LegacyAttribution =
            m && repoDirName === repo.segment
              ? { kind: 'this-repo', scope: Number(m[1]) }
              : m
                ? { kind: 'other-repo' }
                : {
                    kind: 'unattributable',
                    reason: 'filename does not carry a bare Issue number'
                  }
          entries.push(
            buildLegacyEntry(dirname, join(repoDir, logName), attribution, root, deps, removeAttributed, home)
          )
        }
      }
    } else if (dirname === LEGACY_DISPATCH_RESUME) {
      for (const repoDirName of names) {
        const repoDir = join(dir, repoDirName)
        let recordNames: string[]
        try {
          recordNames = readdirSync(repoDir)
        } catch {
          continue
        }
        for (const recordName of recordNames) {
          const m = DISPATCH_RESUME_RE.exec(recordName)
          const attribution = attributeDispatchResumeRecord(m, repoDirName, repo.segment)
          entries.push(
            buildLegacyEntry(dirname, join(repoDir, recordName), attribution, root, deps, removeAttributed, home)
          )
        }
      }
    } else if (dirname === LEGACY_TASK_RESUME) {
      for (const name of names) {
        const m = TASK_RESUME_ESCALATION_RE.exec(name)
        // Cross-referenced against the SAME task's control-store folder
        // (never this file's own content, which is just a resume claim
        // marker) — the one place this bare task number's repository can
        // still be verified from, since a task-resume record carries no
        // folder of its own to inspect.
        const attribution = m
          ? attributeBareTaskFolder(
              join(legacyTopLevelDir(home, LEGACY_CONTROL_STORE), m[1] as string),
              Number(m[1]),
              repo.full,
              deps
            )
          : unattributableNoTask()
        entries.push(buildLegacyEntry(dirname, join(dir, name), attribution, root, deps, removeAttributed, home))
      }
    } else if (dirname === LEGACY_DRIVERS) {
      // An operator's own ad hoc `> ~/.vinaya/drivers/<name>.out` redirect —
      // never written by this repository's own code at any point in its
      // history, and named inconsistently by hand rather than by any path
      // convention this module could parse a task number out of safely.
      // Listed the same as any other legacy entry; never attributed, since
      // guessing a task number out of an arbitrary hand-picked filename is
      // exactly the guess the Traps forbid.
      for (const name of names) {
        entries.push(
          buildLegacyEntry(dirname, join(dir, name), unattributableNoTask(), root, deps, removeAttributed, home)
        )
      }
    } else {
      // 'dispatch-output' (keyed by an opaque effect id) and 'task-start'
      // (keyed by an opaque request id) carry no repository or task marker
      // anywhere in their own path or content (verified against both real
      // record shapes) — every entry here is unattributable by
      // construction, never a guess.
      for (const name of names) {
        entries.push(
          buildLegacyEntry(dirname, join(dir, name), unattributableNoTask(), root, deps, removeAttributed, home)
        )
      }
    }
  }

  // O3's "outbox task folders" — the even-older `outbox/dev-review-loop/<task>/`
  // tree, nested inside the SAME root the telemetry outbox still actively
  // delivers ndjson event files under today (O4's own protected root).
  // Scanned separately from the loop above because it is not a top-level
  // folder under the home at all — never through `LEGACY_TOP_LEVEL_DIRNAMES`,
  // and never by descending into `outbox/` generally (which would also walk
  // the live `<owner>-<repo>`/`unresolved` ndjson directories O4 protects).
  const outboxTaskFoldersRoot = legacyOutboxTaskFoldersRoot(home)
  let outboxTaskNames: string[]
  try {
    outboxTaskNames = readdirSync(outboxTaskFoldersRoot)
  } catch {
    outboxTaskNames = []
  }
  for (const name of outboxTaskNames) {
    if (!/^\d+$/.test(name)) continue
    const task = Number(name)
    const taskDir = join(outboxTaskFoldersRoot, name)
    const attribution = attributeBareTaskFolder(taskDir, task, repo.full, deps)
    entries.push(buildLegacyOutboxTaskEntry(taskDir, attribution, root, deps, removeAttributed, outboxTaskFoldersRoot))
  }

  return { entries }
}

function unattributableNoTask(): LegacyAttribution {
  return {
    kind: 'unattributable',
    reason: 'carries no repository or task marker in its own path or content'
  }
}

function attributeDispatchResumeRecord(
  match: RegExpExecArray | null,
  repoDirName: string,
  currentSegment: string
): LegacyAttribution {
  if (!match) return unattributableNoTask()
  if (repoDirName !== currentSegment) return { kind: 'other-repo' }
  if (match[2]) return { kind: 'this-repo', scope: Number(match[2]) }
  if (match[3]) return { kind: 'this-repo', scope: { pr: Number(match[3]) } }
  return {
    kind: 'unattributable',
    reason: 'unscoped dispatch record — no task to verify finished'
  }
}

function buildLegacyEntry(
  dirname: LegacyTopLevelDirname,
  path: string,
  attribution: LegacyAttribution,
  root: string,
  deps: TaskSweepDeps,
  removeAttributed: boolean,
  home: string
): LegacyEntry {
  return buildLegacyEntryUnder(
    dirname,
    path,
    attribution,
    root,
    deps,
    removeAttributed,
    legacyTopLevelDir(home, dirname)
  )
}

/** The label O3's own "outbox task folders" category renders under — not one of `LEGACY_TOP_LEVEL_DIRNAMES`, since this tree is nested inside `outbox/` rather than sitting directly under the home (see `legacyOutboxTaskFoldersRoot`'s own doc comment). */
export const LEGACY_OUTBOX_TASK_FOLDERS_LABEL = 'outbox task folders'

function buildLegacyOutboxTaskEntry(
  taskDir: string,
  attribution: LegacyAttribution,
  root: string,
  deps: TaskSweepDeps,
  removeAttributed: boolean,
  safeRoot: string
): LegacyEntry {
  return buildLegacyEntryUnder(
    LEGACY_OUTBOX_TASK_FOLDERS_LABEL,
    taskDir,
    attribution,
    root,
    deps,
    removeAttributed,
    safeRoot
  )
}

function buildLegacyEntryUnder(
  dirname: LegacyEntry['dirname'],
  path: string,
  attribution: LegacyAttribution,
  root: string,
  deps: TaskSweepDeps,
  removeAttributed: boolean,
  safeRoot: string
): LegacyEntry {
  if (attribution.kind !== 'this-repo') return { dirname, path, attribution, removed: false }

  const cls = classifyTaskFolder(attribution.scope, root, deps)
  if (!removeAttributed || cls.kind !== 'finished') {
    return { dirname, path, attribution, class: cls, removed: false }
  }
  try {
    assertSafeToRemove(path, safeRoot)
    deps.rm(path)
    return { dirname, path, attribution, class: cls, removed: true }
  } catch {
    return { dirname, path, attribution, class: cls, removed: false }
  }
}

// --- the single entry point every caller uses (surface.md's one-call rule) -

export type TaskSweepResult = { modern: SweepReport; legacy: LegacyReport }

/** The ONE function `commands/task-sweep.ts` calls, and the ONE function the driver calls at the start of every run (the driver) — never both halves reached separately by a caller composing them itself. */
export function runTaskSweep(
  options: { includeLegacy: boolean },
  deps: TaskSweepDeps = defaultTaskSweepDeps,
  excludeScope?: RunScope,
  home: string = GLOBAL_VINAYA_HOME
): TaskSweepResult {
  const modern = sweepModernTasks(deps, excludeScope)
  const legacy = sweepLegacyLayout(options.includeLegacy, deps, home)
  return { modern, legacy }
}
