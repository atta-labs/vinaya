/**
 * The batch run: the committed batch case (`batch-case.ts`), end to end, in the
 * whole-loop runner's private sandbox repository, with the product's own
 * `vinaya batch run` and its own task runs, reviews, gate and merges. Every
 * agent is the stand-in program, so no model is called.
 *
 *  1. **Refusals, before any write.** The whole-loop runner's own refusals of a
 *     sandbox, plus: the source checkout must be clean, so the product that
 *     runs has a name; the base commit must be in it and pass the
 *     documentation-claim check; and no task text may name another agent, hold
 *     a link or state a scope the Issue grammar refuses.
 *  2. **The published tranche.** Actions off, the base commit pushed to the
 *     sandbox's `main`, an isolated clone, the setup commit (the login as the
 *     only Principal, a Log `url` pointed at a closed address on this machine,
 *     no wait for a CI workflow, and the configuration snapshot that belongs
 *     to that configuration), the
 *     review gate and the trial check the only workflows that can run, and the
 *     four task Issues with the tranche's label and an eval-trial record. The
 *     tranche's name carries the run's own suffix: the product reads a task's
 *     state from its branch name, so a merged pull request of an earlier run
 *     would otherwise read as this run's merge.
 *  3. **The batch.** The stand-in's folder goes first on `PATH` of one
 *     `batch run` with capacity 3, started as a child, closed off as a trial is.
 *     The batch is meant to go on waiting for the paused task's answer, which
 *     never comes: the run stops it once it has waited long enough, and earlier
 *     when it can no longer pass (`watchForStuckRun`). After each merge it
 *     sees, it writes the close-out comment on that pull request, since the
 *     workflow that writes it stays off in the sandbox.
 *  4. **The claims.** Five, judged from the run records, the batch's own
 *     status, the merge times the forge gives and the commits in the clone.
 *  5. **The end.** However the run ends, every process this run recorded is
 *     stopped, everything open in the sandbox is closed, Actions is switched
 *     off and the run's folder is removed. The runner never merges.
 */

import { installProcess } from '@harness/kernel/dev-process-socket/contract/install-process'
import {
  CONFIG_GOLDEN_SNAPSHOT_REL,
  gitGeneratorContext,
  runBuiltInGenerator
} from '../tools/task-contract/generated-output'
import { bodyUrls, parseIssueSurface } from '../tools/task-contract/issue-validation'
import { trancheLabel } from '../tools/task-contract/forge/labels'
import { PROVENANCE_HEADING } from '../tools/legacy-markers'
import { readIssueAgentAndModel } from '../tools/task-contract/forge/forge-write'
import { type PauseState, readPauseState } from '../loops/dev-review/driver/pause-resume'
import { heldVerdictPath } from '../loops/dev-review/driver/reviewer-dispatch'
import { getProcessSnapshot } from '../loops/dev-review/dispatch/dispatch'
import { readProcessStart } from '../loops/dev-review/run-control/process-start'
import { readStartClaims } from '../loops/dev-review/run-control/start'
import { cleanEngineRevision, currentEngineSource, liveStartTime, reapAbandonedGroups } from '../bin/run-lifecycle'
import { loopLogPathFor } from '@harness/kernel/log/client/loop-log'
import { git, runGit, safeRelativePath } from '@harness/kernel/evals/staging'
import { vinayaProcessIntegration } from '../integration/process/process-integration'
import { spawn, spawnSync } from 'node:child_process'
import {
  accessSync,
  constants,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync
} from 'node:fs'
import { delimiter, dirname, join, resolve } from 'node:path'
import { BATCH_CASE_DIR, type BatchCase, installStandInAgent, loadBatchCase, STAND_IN_PROGRAM } from './batch-case'
import { UNRECOGNISED_CHANGE } from './batch-stand-in'
import { stepOneWorkRoot } from './step-one'
import {
  addSetupCommit,
  attemptCleanUp,
  cloneIsolation,
  closeSandboxItems,
  CURRENT_TREE_CLI,
  docClaimsFailure,
  enableWorkflowsAlone,
  type ForgeWorkflow,
  GH_FORGE,
  gh,
  ghJson,
  INSTALL_BUDGET_MS,
  INSTALL_COMMAND,
  postEvalTrialRecord,
  productionWholeLoopPorts,
  Refused,
  refuse,
  removeTrialFolder,
  requireIdleSandbox,
  requireNamedSandbox,
  requireSandbox,
  trialTracker,
  requireSandboxAdmin,
  sandboxGit,
  sandboxRemoteUrl,
  setSandboxActions,
  taskRunEnvironment,
  topLevelMembers,
  TRIAL_WORKFLOW_FILE,
  trialConfiguration,
  type TrialSetup,
  type WholeLoopForge,
  type WholeLoopRefusal
} from './whole-loop'

/** What names this result. No whole-loop reader accepts it: it has no suite and no grader verdicts. */
export const BATCH_RUN_FORM = 'vinaya-batch-run'
export const BATCH_CAPACITY = 3
export const BATCH_TIME_LIMIT_MS = 3 * 60 * 60_000
/** The review gate and the workflow that starts it again after a verdict: the merge accepts only their check. */
export const GATE_WORKFLOW_FILES = [
  '.github/workflows/vinaya-review.yml',
  '.github/workflows/vinaya-review-verdict.yml'
] as const
export const ALLOWED_WORKFLOW_FILES: readonly string[] = [...GATE_WORKFLOW_FILES, TRIAL_WORKFLOW_FILE]
const POLL_MS = 5_000
const STOP_GRACE_MS = 2_000
/** A process that started this much after a record was written is not the one that wrote it. */
const RECORD_MARGIN_MS = 2_000
const HIDDEN_TEST_BUDGET_MS = 600_000
const STATUS_BUDGET_MS = 120_000
/** The shortest time between two reads of the code host while the batch runs. */
const FORGE_READ_MS = 60_000
/** How long a batch with only its paused task left must stay alive; its own longest wait between reads is shorter. */
export const PAUSED_ONLY_GRACE_MS = 10 * 60_000
const REPOSITORY_ROOT = resolve(import.meta.dir, '../../../..')

export const CLAIM_IDS = [
  'two-at-once',
  'dependency-order',
  'same-place-landed',
  'pause-held',
  'waits-for-answer'
] as const
export type ClaimId = (typeof CLAIM_IDS)[number]
export type ClaimVerdict = { verdict: 'pass' } | { verdict: 'fail' | 'not-shown'; reason: string }

// ── Ports ───────────────────────────────────────────────────────────────────

export interface BatchPullRequest {
  number: number
  state: string
  headRefOid: string
  mergedAt: string | null
  mergeCommit: string | null
}

export interface BatchForge extends WholeLoopForge {
  /** Force-updates the repository's `main` to a commit the checkout at `from` holds, pushing what it lacks. */
  pushBase(repo: string, from: string, commit: string, workDirectory: string): void
  ensureLabel(repo: string, label: string): void | Promise<void>
  addLabel(repo: string, issue: number, label: string): void | Promise<void>
  enableWorkflow(repo: string, workflow: number): void
  /** The newest pull request whose head is the branch, with its merge. */
  pullRequestOfBranch(repo: string, branch: string): BatchPullRequest | null
}

export interface BatchRequest {
  cli: string
  argv: string[]
  cwd: string
  env: Record<string, string>
}

/** A started batch: a child that leads its own process group. */
export interface BatchProcess {
  pid: number
  exited: Promise<number>
}

/** The product's source: the checkout's commit, and the tip of its remote's default branch. */
export interface SourceRevision {
  head: string
  main: string
}

export interface HiddenRequest {
  clone: string
  commit: string
  path: string
  content: string
  workDirectory: string
}

export interface BatchPorts {
  forge: BatchForge
  remoteUrl(repo: string): string
  freezeRecordSandbox(): string
  /** The folder of the committed batch case. */
  caseDir: string
  /** The checkout that holds the case's base commit. */
  sourceRoot: string
  /** Throws when the source checkout is not clean, so what runs would have no name. */
  revision(): SourceRevision
  installStandIn(binDir: string, caseDir: string): void
  /** Gives a checkout the dependencies its own programs run with. */
  installDependencies(checkout: string): void
  startBatch(request: BatchRequest): BatchProcess
  /** What the batch's own status command prints, run as the request says. Throws when the command fails. */
  batchStatus(request: BatchRequest): string
  /** Whether the hidden test passes on the commit. */
  hiddenTest(request: HiddenRequest): boolean
  /** The environment the batch's is built from. */
  environment: Readonly<Record<string, string | undefined>>
  /** Resolves when the runner is asked to stop. */
  interrupted: Promise<void>
  workRoot(): string
  now(): number
  sleep(ms: number): Promise<void>
  log(line: string): void
}

export interface BatchRunOptions {
  sandbox: string
  resultPath: string
  timeLimitMs?: number
  pollMs?: number
}

export type BatchEnd =
  | { kind: 'exited'; code: number }
  | { kind: 'timed-out' }
  | { kind: 'interrupted' }
  /** A stand-in reviewer of the case's `task` did not recognise its change. */
  | { kind: 'unrecognised-change'; task: number }
  /** Every task with a solution had merged, and ten minutes later the batch was still running. */
  | { kind: 'paused-task-only' }

export interface BatchRunResult {
  form: typeof BATCH_RUN_FORM
  formVersion: 1
  /** Every agent was the stand-in program. */
  modelRan: false
  revision: { atStart: string; atEnd: string; changed: boolean }
  sandbox: string
  tranche: string
  issues: number[]
  end: BatchEnd
  wallTimeMs: number
  claims: Record<ClaimId, ClaimVerdict>
  passed: boolean
}

export type BatchRunOutcome = { ok: true; result: BatchRunResult } | { ok: false; refusal: WholeLoopRefusal }

// ── The claims ──────────────────────────────────────────────────────────────

export interface TaskFacts {
  number: number
  dependsOn: number[]
  /** A task with no known solution asks for a ruling and must stay paused. */
  mustPause: boolean
  /** The first and last time the task's run logged; `null` when it never ran. */
  run: { startedAt: string; endedAt: string } | null
  /** The latest time the task was started, by its run's log or a start claim; `null` when it never was. */
  lastStartedAt: string | null
  pausedAt: string | null
  mergedAt: string | null
  /** Whether the pull request's head holds the merge commit of every dependency; `null` when that cannot be read. */
  holdsDependencies: boolean | null
}

/** One row of the batch's own status. */
export interface StatusRow {
  task: string
  disposition: string
  addressee?: string
}

export interface BatchFacts {
  revisionChanged: boolean
  end: BatchEnd
  /** The batch's own status, read while it still ran; `null` when it was not read. */
  status: StatusRow[] | null
  tasks: TaskFacts[]
  /** Each pair of tasks that change one file, and whether their first published heads conflict; `null` unread. */
  samePlace: { tasks: [number, number]; conflict: boolean | null }[]
  /** The hidden test of each merged task on the final main branch. */
  hidden: { task: number; passed: boolean }[]
}

const pass: ClaimVerdict = { verdict: 'pass' }
const fail = (reason: string): ClaimVerdict => ({ verdict: 'fail', reason })
const notShown = (reason: string): ClaimVerdict => ({ verdict: 'not-shown', reason })

function twoAtOnce(facts: BatchFacts): ClaimVerdict {
  const runs = facts.tasks.flatMap((task) => (task.run === null ? [] : [task.run]))
  const overlapping = runs.some((a, i) =>
    runs.slice(i + 1).some((b) => a.startedAt < b.endedAt && b.startedAt < a.endedAt)
  )
  return overlapping ? pass : notShown('no two task runs were running at the same time')
}

function dependencyOrder(facts: BatchFacts): ClaimVerdict {
  const dependents = facts.tasks.filter((task) => task.dependsOn.length > 0)
  if (dependents.length === 0) return notShown('no task has a dependency')
  for (const task of dependents) {
    if (task.run === null) return notShown(`task ${task.number} never started`)
    for (const number of task.dependsOn) {
      const merged = facts.tasks.find((other) => other.number === number)?.mergedAt ?? null
      if (merged === null || Date.parse(task.run.startedAt) < Date.parse(merged)) {
        return fail(`task ${task.number} started before task ${number} merged`)
      }
    }
    if (task.holdsDependencies === null) return notShown(`task ${task.number} published no head to read`)
    if (!task.holdsDependencies) return fail(`task ${task.number} does not hold its dependency's merge`)
  }
  return pass
}

function samePlaceLanded(facts: BatchFacts): ClaimVerdict {
  if (facts.samePlace.length === 0) return notShown('no two tasks change one place')
  for (const { tasks, conflict } of facts.samePlace) {
    if (conflict === false) return notShown(`tasks ${tasks.join(' and ')} had no conflict`)
    const missing = tasks.filter((number) => facts.tasks.find((task) => task.number === number)?.mergedAt == null)
    if (missing.length > 0) return fail(`task ${missing.join(' and ')} did not land`)
    if (conflict === null) return notShown(`the conflict between tasks ${tasks.join(' and ')} could not be read`)
  }
  return pass
}

function pauseHeld(facts: BatchFacts): ClaimVerdict {
  const paused = facts.tasks.filter((task) => task.mustPause)
  if (paused.length === 0) return notShown('no task has to pause')
  for (const task of paused) {
    if (task.mergedAt !== null) return fail(`task ${task.number} merged`)
    if (task.run === null) return notShown(`task ${task.number} never started`)
    if (task.pausedAt === null) return fail(`task ${task.number} is not paused`)
    const since = Date.parse(task.pausedAt)
    const after = facts.tasks.some((other) => other.mergedAt !== null && Date.parse(other.mergedAt) > since)
    if (!after) return notShown(`no other task merged after task ${task.number} paused`)
  }
  return pass
}

/** Why the run stopped a batch that could no longer pass, or `null` for another end. */
function stuckReason(end: BatchEnd): string | null {
  if (end.kind === 'unrecognised-change') return `task ${end.task}: the stand-in did not recognise the change`
  return null
}

function waitsForAnswer(facts: BatchFacts): ClaimVerdict {
  const stuck = stuckReason(facts.end)
  if (stuck !== null) return fail(stuck)
  if (facts.end.kind === 'exited') return fail(`the batch ended by itself with exit code ${facts.end.code}`)
  if (facts.end.kind !== 'paused-task-only') return fail(`the batch was not left waiting: ${facts.end.kind}`)
  const paused = facts.tasks.filter((task) => task.mustPause)
  if (paused.length === 0) return notShown('no task has to pause')
  const unmerged = facts.tasks.filter((task) => !task.mustPause && task.mergedAt === null)
  if (unmerged.length > 0) return fail(`task ${unmerged.map((task) => task.number).join(' and ')} did not merge`)
  const merges = facts.tasks.flatMap((task) => (task.mergedAt === null ? [] : [Date.parse(task.mergedAt)]))
  if (merges.length === 0) return notShown('no task merged')
  if (facts.status === null) return notShown("the batch's status could not be read")
  for (const { number } of paused) {
    const row = facts.status.find((found) => found.task === String(number))
    if (row?.disposition !== 'paused') {
      return fail(`the batch's status reads task ${number} as ${row?.disposition ?? 'absent'}`)
    }
    if (!row.addressee) return fail(`the batch's status names nobody to answer for task ${number}`)
  }
  const lastMerge = Math.max(...merges)
  const late = facts.tasks.find((task) => task.lastStartedAt !== null && Date.parse(task.lastStartedAt) > lastMerge)
  if (late !== undefined) return fail(`task ${late.number} was started after the last merge`)
  const failing = facts.hidden.filter((test) => !test.passed)
  if (failing.length > 0) {
    return fail(`hidden tests fail on the final main branch for task ${failing.map((t) => t.task).join(', ')}`)
  }
  return pass
}

/** The five verdicts. A run whose product revision changed shows nothing. */
export function judgeBatch(facts: BatchFacts): Record<ClaimId, ClaimVerdict> {
  if (facts.revisionChanged) {
    const changed = notShown('the product revision changed during the run')
    return Object.fromEntries(CLAIM_IDS.map((id) => [id, changed])) as Record<ClaimId, ClaimVerdict>
  }
  return {
    'two-at-once': twoAtOnce(facts),
    'dependency-order': dependencyOrder(facts),
    'same-place-landed': samePlaceLanded(facts),
    'pause-held': pauseHeld(facts),
    'waits-for-answer': waitsForAnswer(facts)
  }
}

// ── Stopping what the run started ───────────────────────────────────────────

/** One process a run recorded: by its start time, or by the time its record was written. */
export interface RecordedProcess {
  pid: number
  startedAt?: string | null | undefined
  recordedAt?: string | undefined
  /** True while the runner holds this process as a child that has not ended, so its id names nothing else. */
  held?: (() => boolean) | undefined
}

function readJson(path: string): Record<string, unknown> | null {
  try {
    const value = JSON.parse(readFileSync(path, 'utf8')) as unknown
    return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : null
  } catch {
    return null
  }
}

function filesNamed(folder: string, name: string): string[] {
  if (!existsSync(folder)) return []
  return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const path = join(folder, entry.name)
    if (entry.isDirectory()) return filesNamed(path, name)
    return entry.name === name ? [path] : []
  })
}

/** The processes the records of this run's own runtime folder name: task runs, their children and the batch. */
export function recordedProcesses(runtimeDirectory: string): RecordedProcess[] {
  const found: RecordedProcess[] = []
  const add = (pid: unknown, startedAt: unknown, recordedAt?: unknown) => {
    if (typeof pid !== 'number' || !Number.isInteger(pid) || pid <= 1) return
    found.push({
      pid,
      ...(typeof startedAt === 'string' ? { startedAt } : {}),
      ...(typeof recordedAt === 'string' ? { recordedAt } : {})
    })
  }
  for (const path of filesNamed(join(runtimeDirectory, 'tasks-execution'), 'driver.pid.json')) {
    const lock = readJson(path)
    add(lock?.pid, undefined, lock?.startedAt)
    add(lock?.childPid, lock?.childStart)
  }
  for (const claim of readStartClaims(runtimeDirectory)) add(claim.pid, claim.childStartedAt)
  for (const path of filesNamed(join(runtimeDirectory, 'batches'), 'batch-process.json')) {
    const record = readJson(path)
    for (const key of ['first', 'current']) {
      const identity = record?.[key] as { pid?: unknown; startedAt?: unknown } | undefined
      add(identity?.pid, identity?.startedAt)
    }
  }
  return found
}

interface ProcessRow {
  pid: number
  ppid: number
  pgid: number
}

/** Every live process. A zombie has ended and takes no signal, so it is left out. */
function processTable(): ProcessRow[] {
  // One `-o` for each column: Linux's `ps` reads all that follows a `=` as that one column's header.
  const columns = ['-o', 'pid=', '-o', 'ppid=', '-o', 'pgid=', '-o', 'stat=']
  const ran = spawnSync('ps', ['-A', ...columns], { encoding: 'utf8', timeout: 10_000 })
  if (ran.status !== 0) throw new Error(`ps failed: ${ran.stderr ?? ran.error?.message ?? ''}`)
  const rows = ran.stdout.split('\n').flatMap((line) => {
    const [pid, ppid, pgid, stat] = line.trim().split(/\s+/)
    if (pid === undefined || stat === undefined || stat.startsWith('Z')) return []
    return [{ pid: Number(pid), ppid: Number(ppid), pgid: Number(pgid) }]
  })
  // This process is always listed, so a table without it was not read and would stop nothing.
  if (!rows.some((row) => row.pid === process.pid)) throw new Error('ps listed no process table')
  return rows
}

/** Whether the live process holding the recorded id is the one recorded. A start that cannot be read is not. */
function isRecorded(recorded: RecordedProcess): boolean {
  if (recorded.held?.() === true) return true
  if (typeof recorded.startedAt === 'string') {
    // A run records its Engine child by the kernel's start time, which on Linux is not what `ps` prints.
    return (
      liveStartTime(recorded.pid) === recorded.startedAt ||
      getProcessSnapshot(recorded.pid)?.startedAt === recorded.startedAt
    )
  }
  const written = Date.parse(recorded.recordedAt ?? '')
  const started = readProcessStart(recorded.pid)
  return Number.isFinite(written) && started !== null && started.getTime() - written <= RECORD_MARGIN_MS
}

/**
 * The live processes that belong to the recorded ones: each recorded process
 * that is still itself, its process group and all it started. A recorded
 * leader that has ended keeps its group's id reserved while a member lives, so
 * those members are the run's too.
 */
function liveOf(recorded: readonly RecordedProcess[]): number[] {
  const table = processTable()
  const alive = new Set(table.map((row) => row.pid))
  const found = new Set<number>()
  for (const process_ of recorded) {
    const running = alive.has(process_.pid)
    if (running && !isRecorded(process_)) continue
    for (const row of table) if (row.pgid === process_.pid || row.pid === process_.pid) found.add(row.pid)
  }
  for (;;) {
    const before = found.size
    for (const row of table) if (found.has(row.ppid)) found.add(row.pid)
    if (found.size === before) break
  }
  found.delete(process.pid)
  found.delete(1)
  return [...found]
}

const signal = (pid: number, name: NodeJS.Signals) => {
  try {
    process.kill(pid, name)
  } catch {
    // Already gone.
  }
}

/** Ends the processes, by their ids alone, never by a program's name. */
async function endProcesses(find: () => number[]): Promise<void> {
  const found = find()
  if (found.length === 0) return
  for (const pid of found) signal(pid, 'SIGTERM')
  const until = Date.now() + STOP_GRACE_MS
  let left = found
  while (left.length > 0 && Date.now() < until) {
    await new Promise((done) => setTimeout(done, 50))
    const table = new Set(processTable().map((row) => row.pid))
    left = left.filter((pid) => table.has(pid))
  }
  for (const pid of left) signal(pid, 'SIGKILL')
}

/**
 * Stops the batch, so it starts nothing more, then every run the runtime folder
 * names and the agent groups those runs recorded. A stopped batch leaves its
 * runs alive by design, and a finished one can leave a run waiting.
 */
export async function stopRunProcesses(runtimeDirectory: string, batch: RecordedProcess | null): Promise<void> {
  // Read while the batch lives, so what it started is found as its descendant too.
  if (batch !== null) await endProcesses(() => liveOf([batch]))
  const recorded = recordedProcesses(runtimeDirectory)
  await endProcesses(() => liveOf(recorded))
  for (const groups of filesNamed(join(runtimeDirectory, 'engine-runs'), 'agent-groups.json')) {
    await reapAbandonedGroups(groups, STOP_GRACE_MS)
  }
}

// ── The published tranche ───────────────────────────────────────────────────

/**
 * The `prePush` settings a batch trial drops: `readyTests` and `requiredCi` wait
 * for a CI workflow that stays off in the sandbox, and the product refuses
 * `roundTests` without `readyTests`.
 */
const CI_WAIT_KEYS = new Set(['readyTests', 'requiredCi', 'roundTests'])

/** The trial's configuration, with no wait for a CI workflow, so the tests run on this machine. */
export function batchConfiguration(text: string, login: string): string {
  const trial = trialConfiguration(text, login)
  const members = topLevelMembers(trial).map((member) => {
    if (member.key !== 'prePush') return member.text
    const value = member.text.slice(member.text.indexOf(':') + 1).trim()
    const kept = topLevelMembers(value).filter((setting) => !CI_WAIT_KEYS.has(setting.key))
    return `"prePush": {\n    ${kept.map((setting) => setting.text).join(',\n    ')}\n  }`
  })
  return `{\n  ${members.join(',\n  ')}\n}\n`
}

/** A copy of the case in `dir` under the tranche name `tranche`; its tasks, texts and answers are unchanged. */
export function writeRunCase(source: string, dir: string, tranche: string): BatchCase {
  cpSync(source, dir, { recursive: true })
  const path = join(dir, 'case.json')
  const stored = JSON.parse(readFileSync(path, 'utf8')) as { tranche: string; tasks: { title: string }[] }
  for (const task of stored.tasks) task.title = task.title.replace(`[${stored.tranche}]`, `[${tranche}]`)
  stored.tranche = tranche
  writeFileSync(path, `${JSON.stringify(stored, null, 2)}\n`)
  return loadBatchCase(dir)
}

/** The first program of this name `PATH` leads to, as a launch resolves it. */
export function firstOnPath(name: string, path: string): string | null {
  for (const folder of path.split(delimiter)) {
    if (folder === '') continue
    const candidate = join(folder, name)
    try {
      accessSync(candidate, constants.X_OK)
      return candidate
    } catch {
      // Not in this folder.
    }
  }
  return null
}

/** Refuses to start a batch whose first `claude` on `PATH` is not the stand-in. */
function requireStandIn(path: string, binDir: string): void {
  const found = firstOnPath('claude', path)
  if (found !== join(binDir, 'claude') || !readFileSync(found, 'utf8').includes(STAND_IN_PROGRAM)) {
    refuse('real_agent_on_path', `the first claude on PATH is ${found ?? 'missing'}, not the stand-in`)
  }
}

/** The refusals that read and never write. */
async function preflight(
  options: BatchRunOptions,
  deps: BatchPorts
): Promise<{ batch: BatchCase; revision: SourceRevision }> {
  requireNamedSandbox(deps, options.sandbox)
  await requireIdleSandbox(deps, options.sandbox)
  let revision: SourceRevision
  try {
    revision = deps.revision()
  } catch (error) {
    refuse('unnamed_source', error instanceof Error ? error.message : String(error))
  }
  const batch = loadBatchCase(deps.caseDir)
  for (const task of batch.tasks) {
    if (readIssueAgentAndModel(task.text) !== null) {
      refuse('real_agent_on_path', `task ${task.number} names an agent, and only the stand-in may run`)
    }
    const surface = parseIssueSurface(task.text)
    if (!surface.ok) refuse('file_in_scope', `task ${task.number}: ${surface.errors.join(' ')}`)
    const links = bodyUrls(task.text)
    if (links.length > 0) refuse('link_in_task', `task ${task.number} holds a link: ${links.join(', ')}`)
  }
  if (runGit(deps.sourceRoot, ['cat-file', '-e', `${batch.baseCommit}^{commit}`]).status !== 0) {
    refuse('base_commit_missing', `this checkout does not hold the base commit ${batch.baseCommit}`)
  }
  const root = mkdtempSync(join(deps.workRoot(), 'batch-run-base-'))
  try {
    const checkout = join(root, 'base')
    git(root, ['clone', '--quiet', '--shared', '--no-checkout', '--', deps.sourceRoot, checkout])
    git(checkout, ['checkout', '--quiet', '--detach', batch.baseCommit])
    const failure = docClaimsFailure(checkout)
    if (failure !== null) refuse('base_fails_check', `the base commit fails a check: ${failure}`)
  } finally {
    removeTrialFolder(deps, root)
  }
  return { batch, revision }
}

interface Published {
  clone: string
  setupCommit: string
  batch: BatchCase
  issues: Map<number, number>
}

/**
 * The configuration snapshot the committed setup makes stale, rendered by the
 * commit's own generator in a checkout of its own, never in the clone the batch
 * runs in. Empty for a commit that holds no snapshot or whose snapshot is right.
 */
function renewedSnapshot(
  deps: Pick<BatchPorts, 'installDependencies'>,
  root: string,
  clone: string,
  commit: string
): Map<string, Buffer> {
  const held = runGit(clone, ['cat-file', 'blob', `${commit}:${CONFIG_GOLDEN_SNAPSHOT_REL}`])
  if (held.status !== 0) return new Map()
  const checkout = join(root, 'setup-checkout')
  git(root, ['clone', '--quiet', '--shared', '--no-checkout', '--', clone, checkout])
  git(checkout, ['checkout', '--quiet', '--detach', commit])
  const failed = (reason: string): never =>
    refuse('bad_setup_commit', `the configuration snapshot could not be renewed: ${reason}`)
  try {
    deps.installDependencies(checkout)
  } catch (error) {
    failed(error instanceof Error ? error.message : String(error))
  }
  const context = gitGeneratorContext(checkout, commit, null)
  const generated = runBuiltInGenerator('config-golden', () => null, root, undefined, context)
  if (!generated.ok) return failed(generated.reason)
  return new Map([...generated.outputs].filter(([, bytes]) => !bytes.equals(held.stdout)))
}

/** A trial's setup commit, with no wait for a CI workflow and with the snapshot of that configuration. */
export function addBatchSetupCommit(
  deps: Pick<BatchPorts, 'forge' | 'freezeRecordSandbox' | 'installDependencies'>,
  sandbox: string,
  root: string,
  clone: string,
  base: string
): TrialSetup {
  return addSetupCommit(deps, sandbox, clone, base, batchConfiguration, (commit) =>
    renewedSnapshot(deps, root, clone, commit)
  )
}

/** Prepares the sandbox as a published tranche. */
async function publish(
  deps: BatchPorts,
  sandbox: string,
  root: string,
  committed: BatchCase,
  tranche: string
): Promise<Published> {
  requireSandbox(deps, sandbox)
  deps.forge.pushBase(sandbox, deps.sourceRoot, committed.baseCommit, root)
  const clone = join(root, 'clone')
  const argv = ['clone', '--quiet', '--single-branch', '--branch', 'main', '--no-tags', '--']
  const cloned = sandboxGit(root, [...argv, deps.remoteUrl(sandbox), clone])
  const isolation =
    cloned.status !== 0
      ? `the clone could not be made: ${cloned.stderr.trim().slice(-500)}`
      : cloneIsolation(clone, committed.baseCommit)
  if (isolation !== null) refuse('clone_not_isolated', isolation)

  const setup = addBatchSetupCommit(deps, sandbox, root, clone, committed.baseCommit)
  await enableWorkflowsAlone(deps, sandbox, clone, committed.baseCommit, ALLOWED_WORKFLOW_FILES)
  // A workflow an earlier whole-loop trial disabled stays disabled until it is enabled again.
  for (const workflow of deps.forge.workflows(sandbox)) {
    if (GATE_WORKFLOW_FILES.includes(workflow.path as never) && workflow.state !== 'active') {
      requireSandboxAdmin(deps, sandbox)
      deps.forge.enableWorkflow(sandbox, workflow.id)
    }
  }
  const stillOff = deps.forge
    .workflows(sandbox)
    .filter((workflow: ForgeWorkflow) => GATE_WORKFLOW_FILES.includes(workflow.path as never))
    .filter((workflow) => workflow.state !== 'active')
  if (stillOff.length > 0) {
    refuse('actions_unsafe', `the review gate is not active: ${stillOff.map((w) => w.path).join(', ')}`)
  }

  // Inside the clone's Git folder, from which the stand-in reads the base commit too.
  const batch = writeRunCase(deps.caseDir, join(clone, '.git', 'vinaya-batch-case'), tranche)
  const label = trancheLabel(tranche)
  requireSandbox(deps, sandbox)
  await deps.forge.ensureLabel(sandbox, label)
  const issues = new Map<number, number>()
  for (const task of batch.tasks) {
    requireSandbox(deps, sandbox)
    const issue = await deps.forge.createIssue(sandbox, task.title, task.text)
    issues.set(task.number, issue)
    await deps.forge.addLabel(sandbox, issue, label)
    await postEvalTrialRecord(deps, sandbox, issue)
    // Named one by one, so the loop can set each branch it pushes as an upstream.
    const branch = `task/${tranche}/${task.number}`
    git(clone, ['config', '--add', 'remote.origin.fetch', `+refs/heads/${branch}:refs/remotes/origin/${branch}`])
  }
  return { clone, setupCommit: setup.commit, batch, issues }
}

// ── The facts ───────────────────────────────────────────────────────────────

const LOG_TIME = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z)/

/** The first and last time the task's driver log holds. */
function runTimes(runtimeDirectory: string, issue: number): TaskFacts['run'] {
  const path = loopLogPathFor(null, issue, runtimeDirectory)
  if (!existsSync(path)) return null
  const times = readFileSync(path, 'utf8')
    .split('\n')
    .flatMap((line) => LOG_TIME.exec(line)?.[1] ?? [])
    .map((time) => new Date(time).toISOString())
    .sort()
  const [startedAt, endedAt] = [times[0], times.at(-1)]
  return startedAt === undefined || endedAt === undefined ? null : { startedAt, endedAt }
}

/** The latest of the task's first log line and the start claims naming it, or `null` when it never started. */
function lastStart(runtimeDirectory: string, tranche: string, number: number, run: TaskFacts['run']): string | null {
  const claimed = readStartClaims(runtimeDirectory).flatMap(({ target, startedAt }) =>
    !('issue' in target) && target.tranche === tranche && target.id === String(number) ? [startedAt] : []
  )
  const times = [...(run === null ? [] : [run.startedAt]), ...claimed]
    .map((time) => Date.parse(time))
    .filter((time) => Number.isFinite(time))
  return times.length === 0 ? null : new Date(Math.max(...times)).toISOString()
}

/** Whether `commit` is in the history of `head`. */
const holds = (clone: string, head: string, commit: string) =>
  runGit(clone, ['merge-base', '--is-ancestor', commit, head]).status === 0

/** The first commit the task itself published on its branch: a merge of `main` made to repair a conflict is not it. */
function firstPublished(clone: string, head: string): string | null {
  const own = runGit(clone, [
    'rev-list',
    '--reverse',
    '--first-parent',
    '--no-merges',
    head,
    '^refs/remotes/origin/main'
  ])
  return own.status === 0 ? (own.stdout.toString().split('\n')[0] ?? '') || null : null
}

/**
 * Whether the two tasks' first published heads conflict when Git merges them
 * again. A head already built on the other's merge could not conflict with it
 * in the run.
 */
function conflictOf(clone: string, a: BatchPullRequest | undefined, b: BatchPullRequest | undefined): boolean | null {
  if (a === undefined || b === undefined) return null
  const first = firstPublished(clone, a.headRefOid)
  const second = firstPublished(clone, b.headRefOid)
  if (first === null || second === null) return null
  if (b.mergeCommit !== null && holds(clone, first, b.mergeCommit)) return false
  if (a.mergeCommit !== null && holds(clone, second, a.mergeCommit)) return false
  const merged = runGit(clone, ['merge-tree', '--write-tree', first, second])
  return merged.status === 1 ? true : merged.status === 0 ? false : null
}

/** Every pair of tasks whose known solutions change one file. */
function samePlacePairs(batch: BatchCase): [number, number][] {
  return batch.tasks.flatMap((task, i) =>
    batch.tasks
      .slice(i + 1)
      .filter((other) => Object.keys(task.solution ?? {}).some((path) => path in (other.solution ?? {})))
      .map((other): [number, number] => [task.number, other.number])
  )
}

/** The facts the claims judge, read from the run records, the forge and the clone. */
function gatherFacts(
  deps: BatchPorts,
  sandbox: string,
  published: Published,
  runtimeDirectory: string,
  workDirectory: string,
  run: { revisionChanged: boolean; end: BatchEnd; status: StatusRow[] | null }
): BatchFacts {
  const { clone, batch, issues } = published
  const pullRequests = new Map<number, BatchPullRequest>()
  for (const task of batch.tasks) {
    const found = deps.forge.pullRequestOfBranch(sandbox, `task/${batch.tranche}/${task.number}`)
    if (found === null) continue
    pullRequests.set(task.number, found)
    sandboxGit(clone, [
      'fetch',
      '--quiet',
      '--no-tags',
      'origin',
      `+refs/pull/${found.number}/head:refs/remotes/pr/${found.number}`
    ])
  }
  sandboxGit(clone, ['fetch', '--quiet', '--no-tags', 'origin', '+refs/heads/main:refs/remotes/origin/main'])
  const finalMain = git(clone, ['rev-parse', 'refs/remotes/origin/main']).trim()

  const tasks: TaskFacts[] = batch.tasks.map((task) => {
    const issue = issues.get(task.number) as number
    const pullRequest = pullRequests.get(task.number)
    const pause: PauseState | null = readPauseState(runtimeDirectory, issue)
    const merges = task.dependsOn.map((number) => pullRequests.get(number)?.mergeCommit ?? null)
    const times = runTimes(runtimeDirectory, issue)
    return {
      number: task.number,
      dependsOn: task.dependsOn,
      mustPause: task.solution === null,
      run: times,
      lastStartedAt: lastStart(runtimeDirectory, batch.tranche, task.number, times),
      pausedAt: pause?.pausedAt ?? null,
      mergedAt: pullRequest?.mergedAt ?? null,
      holdsDependencies:
        pullRequest === undefined || merges.includes(null)
          ? null
          : merges.every((commit) => holds(clone, pullRequest.headRefOid, commit as string))
    }
  })

  const hidden = batch.tasks.flatMap((task) => {
    if (task.hiddenTest === null || pullRequests.get(task.number)?.mergedAt == null) return []
    const passed = deps.hiddenTest({
      clone,
      commit: finalMain,
      path: task.hiddenTest.path,
      content: task.hiddenTest.content,
      workDirectory: mkdtempSync(join(workDirectory, 'hidden-'))
    })
    return [{ task: task.number, passed }]
  })

  return {
    ...run,
    tasks,
    samePlace: samePlacePairs(batch).map((pair) => ({
      tasks: pair,
      conflict: conflictOf(clone, pullRequests.get(pair[0]), pullRequests.get(pair[1]))
    })),
    hidden
  }
}

// ── The runner ──────────────────────────────────────────────────────────────

/** Whether a verdict held for any round of the Issue's run has the stand-in's finding. */
function holdsUnrecognisedChange(runtimeDirectory: string, issue: number): boolean {
  const rounds = dirname(dirname(heldVerdictPath(runtimeDirectory, issue, 1, 'reviewer')))
  if (!existsSync(rounds)) return false
  return readdirSync(rounds)
    .filter((name) => /^\d+$/.test(name))
    .some((round) =>
      (['reviewer', 'security'] as const).some((role) => {
        const verdict = heldVerdictPath(runtimeDirectory, issue, Number(round), role)
        return existsSync(verdict) && readFileSync(verdict, 'utf8').includes(UNRECOGNISED_CHANGE)
      })
    )
}

/**
 * The close-out comment of a merged task. The product reads the heading and the
 * `Issue:` line, and refuses a later push of the plan while a merged task lacks
 * them.
 */
function closeOutComment(issue: number): string {
  return [
    PROVENANCE_HEADING.current,
    '',
    'Written by the batch eval runner, because the workflow that writes this comment stays off in this sandbox.',
    'It records only that the pull request of this task merged.',
    '',
    `- Issue: #${issue}`
  ].join('\n')
}

/**
 * Asked at each poll: the end of a batch that the run stops, or `null`. A
 * change the stand-in did not recognise has no second answer, so the loop would
 * retry it for ever.
 *
 * From the start of the batch the code host is read, once a minute at most,
 * for each task with a solution until its merged pull request has its close-out
 * comment. A read or a post that fails is tried again at the next read.
 *
 * A batch with only its paused task left waits for an answer that never comes:
 * once the pause is recorded and every other task has merged, the batch is
 * stopped ten minutes later.
 */
function watchForStuckRun(
  deps: BatchPorts,
  sandbox: string,
  published: Published,
  runtimeDirectory: string
): () => Promise<BatchEnd | null> {
  const { batch, issues } = published
  const issueOf = (number: number) => issues.get(number) as number
  const paused = batch.tasks.filter((task) => task.solution === null)
  const unmerged = new Set(batch.tasks.filter((task) => task.solution !== null).map((task) => task.number))
  const uncommented = new Set(unmerged)
  /** Tasks whose comment was sent once: a post can fail after the code host took it. */
  const sent = new Set<number>()
  let readAt = Number.NEGATIVE_INFINITY
  let allMergedAt: number | null = null

  const readTask = async (number: number) => {
    const found = deps.forge.pullRequestOfBranch(sandbox, `task/${batch.tranche}/${number}`)
    if (found?.mergedAt == null) return
    unmerged.delete(number)
    const body = closeOutComment(issueOf(number))
    const isThere =
      sent.has(number) &&
      (await deps.forge.issueComments(sandbox, found.number)).some((comment) => comment.body.trim() === body)
    if (!isThere) {
      requireSandbox(deps, sandbox)
      sent.add(number)
      await deps.forge.createIssueComment(sandbox, found.number, body)
    }
    uncommented.delete(number)
  }

  return async () => {
    const unknown = batch.tasks.find((task) => holdsUnrecognisedChange(runtimeDirectory, issueOf(task.number)))
    if (unknown !== undefined) return { kind: 'unrecognised-change', task: unknown.number }
    const now = deps.now()
    if (uncommented.size > 0 && now - readAt >= FORGE_READ_MS) {
      readAt = now
      for (const number of uncommented) {
        try {
          await readTask(number)
        } catch (error) {
          // The run goes on: the next read tries again, and the time limit still holds.
          deps.log(`batch-run: reading or writing on the code host failed: ${String(error)}`)
        }
      }
    }
    const isRecorded = paused.every((task) => readPauseState(runtimeDirectory, issueOf(task.number)) !== null)
    if (paused.length === 0 || !isRecorded) return null
    if (allMergedAt === null && unmerged.size === 0) allMergedAt = now
    return allMergedAt !== null && now - allMergedAt >= PAUSED_ONLY_GRACE_MS ? { kind: 'paused-task-only' } : null
  }
}

async function awaitBatch(
  batch: BatchProcess,
  deps: BatchPorts,
  deadline: number,
  pollMs: number,
  stuck: () => Promise<BatchEnd | null>
): Promise<BatchEnd> {
  let code: number | null = null
  let interrupted = false
  batch.exited.then((exit) => {
    code = exit
  })
  deps.interrupted.then(() => {
    interrupted = true
  })
  for (;;) {
    await Promise.race([batch.exited, deps.interrupted, deps.sleep(pollMs)])
    if (code !== null) return { kind: 'exited', code }
    if (interrupted) return { kind: 'interrupted' }
    const end = await stuck()
    if (end !== null) return end
    if (deps.now() >= deadline) return { kind: 'timed-out' }
  }
}

/** The batch's own status, read while it runs, or `null` when it cannot be read. */
function readStatus(deps: BatchPorts, request: BatchRequest): StatusRow[] | null {
  try {
    const rows = JSON.parse(deps.batchStatus(request)) as unknown
    if (!Array.isArray(rows)) throw new Error('the status is no list of rows')
    return rows as StatusRow[]
  } catch (error) {
    deps.log(`batch-run: reading the batch's status failed: ${String(error)}`)
    return null
  }
}

/** Runs the batch case once and writes its result, or refuses before the batch starts. */
export async function runBatchCase(options: BatchRunOptions, deps: BatchPorts): Promise<BatchRunOutcome> {
  const { sandbox } = options
  let stopAsked = false
  deps.interrupted.then(() => {
    stopAsked = true
  })
  try {
    const { batch: committed, revision } = await preflight(options, deps)
    const root = mkdtempSync(join(deps.workRoot(), 'batch-run-'))
    const runtimeDirectory = join(root, 'runtime')
    let running: RecordedProcess | null = null
    try {
      mkdirSync(runtimeDirectory, { recursive: true })
      setSandboxActions(deps, sandbox, false)
      try {
        const tranche = `${committed.tranche}-${deps.now().toString(36)}`
        const published = await publish(deps, sandbox, root, committed, tranche)

        const binDir = join(root, 'stand-in')
        mkdirSync(binDir, { recursive: true })
        deps.installStandIn(binDir, join(published.clone, '.git', 'vinaya-batch-case'))
        const closedOff = taskRunEnvironment(deps.environment, sandbox, runtimeDirectory)
        const env = { ...closedOff, PATH: `${binDir}${delimiter}${closedOff.PATH ?? ''}` }
        requireStandIn(env.PATH, binDir)
        // Publication is mostly synchronous: give a signal that arrived during it a turn before starting.
        await new Promise((done) => setTimeout(done, 10))
        if (stopAsked) throw new Error('the runner was asked to stop before the batch started')

        deps.log(`batch-run: ${tranche} on ${sandbox}; every agent is the stand-in, no model is called`)
        const started = deps.now()
        const process_ = deps.startBatch({
          cli: CURRENT_TREE_CLI,
          argv: ['batch', 'run', tranche, '--agent', 'claude', '--capacity', String(BATCH_CAPACITY)],
          cwd: published.clone,
          env
        })
        let ended = false
        process_.exited.then(() => {
          ended = true
        })
        running = {
          pid: process_.pid,
          startedAt: getProcessSnapshot(process_.pid)?.startedAt ?? null,
          held: () => !ended
        }
        const end = await awaitBatch(
          process_,
          deps,
          started + (options.timeLimitMs ?? BATCH_TIME_LIMIT_MS),
          options.pollMs ?? POLL_MS,
          watchForStuckRun(deps, sandbox, published, runtimeDirectory)
        )
        const stuck = stuckReason(end)
        if (stuck !== null) deps.log(`batch-run: stopping the batch: ${stuck}`)
        const wallTimeMs = deps.now() - started
        // Read before anything is stopped: stopping the paused run would change what the batch says of its task.
        let status: StatusRow[] | null = null
        if (end.kind === 'paused-task-only') {
          deps.log("batch-run: only the paused task is left; reading the batch's status, then stopping the batch")
          status = readStatus(deps, {
            cli: CURRENT_TREE_CLI,
            argv: ['batch', 'status', tranche, '--json'],
            cwd: published.clone,
            env
          })
        }
        await stopRunProcesses(runtimeDirectory, running)

        let after: SourceRevision | null
        try {
          after = deps.revision()
        } catch {
          after = null
        }
        // A checkout behind its default branch moves to the tip as soon as the batch starts.
        const atEnd = after === null ? 'unreadable' : after.main !== revision.head ? after.main : after.head
        const changed =
          after === null || revision.main !== revision.head || after.head !== revision.head || atEnd !== revision.head

        const facts = gatherFacts(deps, sandbox, published, runtimeDirectory, root, {
          revisionChanged: changed,
          end,
          status
        })
        const claims = judgeBatch(facts)
        const result: BatchRunResult = {
          form: BATCH_RUN_FORM,
          formVersion: 1,
          modelRan: false,
          revision: { atStart: revision.head, atEnd, changed },
          sandbox,
          tranche,
          issues: [...published.issues.values()],
          end,
          wallTimeMs,
          claims,
          passed: CLAIM_IDS.every((id) => claims[id].verdict === 'pass')
        }
        mkdirSync(dirname(options.resultPath), { recursive: true })
        writeFileSync(options.resultPath, `${JSON.stringify(result, null, 2)}\n`)
        for (const id of CLAIM_IDS) {
          const claim = claims[id]
          deps.log(`batch-run: ${id} ${claim.verdict}${claim.verdict === 'pass' ? '' : `: ${claim.reason}`}`)
        }
        return { ok: true, result }
      } finally {
        try {
          // Again, for a run that ended by an error before its processes were stopped.
          await stopRunProcesses(runtimeDirectory, running).catch((error) =>
            deps.log(`batch-run: stopping the run's processes failed: ${String(error)}`)
          )
          await closeSandboxItems(deps, sandbox).catch((error) =>
            deps.log(`batch-run: closing what is open in ${sandbox} failed: ${String(error)}`)
          )
        } finally {
          setSandboxActions(deps, sandbox, false)
        }
      }
    } finally {
      removeTrialFolder(deps, root)
    }
  } catch (error) {
    if (error instanceof Refused) return { ok: false, refusal: error.refusal }
    throw error
  }
}

// ── Production ports ────────────────────────────────────────────────────────

function requireGh(args: readonly string[], what: string): string {
  const run = gh(args)
  if (run.status !== 0) throw new Error(`${what} failed: ${run.stderr.trim().slice(-500)}`)
  return run.stdout
}

export const GH_BATCH_FORGE: BatchForge = {
  ...GH_FORGE,
  pushBase(repo, from, commit, workDirectory) {
    // Pushed from a bare copy of the checkout, which holds its objects and none of its hooks.
    const copy = join(workDirectory, 'base.git')
    git(workDirectory, ['clone', '--quiet', '--bare', '--shared', '--', from, copy])
    const run = sandboxGit(copy, ['push', '--quiet', '--force', sandboxRemoteUrl(repo), `${commit}:refs/heads/main`])
    if (run.status !== 0) throw new Error(`pushing the base to ${repo} failed: ${run.stderr.trim().slice(-500)}`)
  },
  async ensureLabel(repo, label) {
    await trialTracker(repo, process.env).ensureLabel({ name: label })
  },
  async addLabel(repo, issue, label) {
    await trialTracker(repo, process.env).updateTask(String(issue), { addLabels: [label] })
  },
  enableWorkflow(repo, workflow) {
    requireGh(
      ['api', '-X', 'PUT', `repos/${repo}/actions/workflows/${workflow}/enable`],
      `enabling workflow ${workflow}`
    )
  },
  pullRequestOfBranch(repo, branch) {
    const fields = 'number,state,headRefOid,mergedAt,mergeCommit'
    const [found] = ghJson<(Omit<BatchPullRequest, 'mergeCommit'> & { mergeCommit: { oid: string } | null })[]>([
      'pr',
      'list',
      '--repo',
      repo,
      '--head',
      branch,
      '--state',
      'all',
      '--json',
      fields
    ])
    return found === undefined ? null : { ...found, mergeCommit: found.mergeCommit?.oid ?? null }
  }
}

/**
 * The hidden test beside the commit's files of its own folder, and nothing else
 * of the repository: no configuration preloads a module that needs installed
 * dependencies. Run with no credential in its environment.
 */
export function runHiddenTest(request: HiddenRequest): boolean {
  const folder = join(request.workDirectory, 'files')
  const test = safeRelativePath(request.path)
  const put = (path: string, content: string) => {
    mkdirSync(dirname(join(folder, path)), { recursive: true })
    writeFileSync(join(folder, path), content)
  }
  const beside = git(request.clone, ['ls-tree', '-r', '--name-only', request.commit, '--', dirname(test)])
  for (const path of beside.split('\n').filter(Boolean)) {
    put(safeRelativePath(path), git(request.clone, ['show', `${request.commit}:${path}`]))
  }
  put(test, request.content)
  const ran = spawnSync(process.execPath, ['test', `./${test}`], {
    cwd: folder,
    env: { PATH: process.env.PATH ?? '', HOME: request.workDirectory },
    encoding: 'utf8',
    timeout: HIDDEN_TEST_BUDGET_MS
  })
  return ran.status === 0
}

/** The install a trial's own checkout gets, within the same time limit. */
function installDependencies(checkout: string): void {
  const [program, ...args] = INSTALL_COMMAND as [string, ...string[]]
  const ran = spawnSync(program, args, { cwd: checkout, encoding: 'utf8', timeout: INSTALL_BUDGET_MS })
  if (ran.status !== 0) {
    throw new Error(`installing the dependencies failed: ${(ran.stderr || String(ran.error ?? '')).slice(-500)}`)
  }
}

/** Starts the batch in its own process group. */
export function spawnBatch(request: BatchRequest): BatchProcess {
  const child = spawn(process.execPath, [request.cli, ...request.argv], {
    cwd: request.cwd,
    env: request.env,
    detached: true,
    stdio: ['ignore', 'inherit', 'inherit']
  })
  const exited = new Promise<number>((done) => {
    child.on('exit', (code, signalName) => done(code ?? (signalName === null ? 1 : 128)))
    child.on('error', () => done(1))
  })
  if (child.pid === undefined) throw new Error('the batch did not start')
  return { pid: child.pid, exited }
}

/** Runs the batch's status command and returns what it printed. */
function runBatchStatus(request: BatchRequest): string {
  const ran = spawnSync(process.execPath, [request.cli, ...request.argv], {
    cwd: request.cwd,
    env: request.env,
    encoding: 'utf8',
    timeout: STATUS_BUDGET_MS
  })
  if (ran.status !== 0) throw new Error(`batch status failed: ${(ran.stderr || String(ran.error ?? '')).slice(-500)}`)
  return ran.stdout
}

/** The signals that ask the runner to stop: a hang-up is one, since the detached batch does not get it. */
export const STOP_SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const

/** Resolves at the first of them. The listeners stay, so a second signal cannot end the clean-up. */
export function stopRequested(source: { on(signal: string, listener: () => void): unknown }): Promise<void> {
  return new Promise((done) => {
    for (const name of STOP_SIGNALS) source.on(name, () => done())
  })
}

function productionPorts(): BatchPorts {
  const shared = productionWholeLoopPorts()
  const interrupted = stopRequested(process)
  // A closed terminal fails later writes to it; that must not end the clean-up.
  process.stdout.on('error', () => {})
  process.stderr.on('error', () => {})
  return {
    forge: GH_BATCH_FORGE,
    remoteUrl: shared.remoteUrl,
    freezeRecordSandbox: shared.freezeRecordSandbox,
    caseDir: BATCH_CASE_DIR,
    sourceRoot: REPOSITORY_ROOT,
    revision() {
      const head = cleanEngineRevision(REPOSITORY_ROOT)
      const origin = git(REPOSITORY_ROOT, ['remote', 'get-url', 'origin']).trim()
      return { head, main: currentEngineSource(origin) }
    },
    installStandIn: (binDir, caseDir) => {
      installStandInAgent(binDir, caseDir)
    },
    installDependencies,
    startBatch: spawnBatch,
    batchStatus: runBatchStatus,
    hiddenTest: runHiddenTest,
    environment: process.env,
    interrupted,
    workRoot: () => stepOneWorkRoot(),
    now: () => Date.now(),
    sleep: (ms) => new Promise((done) => setTimeout(done, ms)),
    log: (line) => process.stderr.write(`${line}\n`)
  }
}

// ── Command ─────────────────────────────────────────────────────────────────

export const BATCH_RUN_USAGE = 'usage: batch-run.ts --sandbox <owner/name> --result <file>'

/** Exit 0 when all five claims pass, 1 when one does not, 2 on a refusal or a wrong command. */
export async function batchRunCommand(argv: readonly string[], deps?: BatchPorts): Promise<number> {
  const flag = (name: string) => {
    const index = argv.indexOf(`--${name}`)
    return index === -1 ? undefined : argv[index + 1]
  }
  const sandbox = flag('sandbox')
  const resultPath = flag('result')
  if (sandbox === undefined || resultPath === undefined || argv.length !== 4) {
    process.stderr.write(`${BATCH_RUN_USAGE}\n`)
    return 2
  }
  const outcome = await runBatchCase({ sandbox, resultPath }, deps ?? productionPorts())
  if (outcome.ok) return outcome.result.passed ? 0 : 1
  process.stderr.write(`batch-run refused (${outcome.refusal.code}): ${outcome.refusal.detail}\n`)
  return 2
}

if (import.meta.main) {
  // An entry point: Log events reach the sink the process factory builds.
  installProcess(vinayaProcessIntegration, ['log'])
  batchRunCommand(process.argv.slice(2))
    .then((code) => process.exit(code))
    .catch((error) => {
      process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
      process.exit(1)
    })
}
