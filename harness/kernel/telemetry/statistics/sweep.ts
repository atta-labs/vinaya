/**
 * The sweep (`harness/kernel/telemetry/statistics.md`): closes the runs no runner ended. A run is left open when its
 * process stopped before writing the end — paused and exited, killed, or replaced by a later run of the same task. The
 * sweep reads each open run's records, decides by the rules below, and writes the end from those records through the
 * Log, marked as written by the sweep (`vinaya.actor` `sweep`) with its rule (`vinaya.reason`). It never writes over a
 * run a runner ended, and never closes a run active in the last hour (unless a new run of its task is starting in its
 * place) or paused for a ruling with nothing else settled.
 *
 * The rules, first match wins:
 * 1. its pull request merged: `ready`;
 * 2. its pull request closed unmerged: `stopped`;
 * 3. a later run of the same work started: `stopped`, continued as that run;
 * 4. its Issue closed: `stopped`;
 * 5. paused, waiting for a ruling: left open;
 * 6. exited and quiet for seven days: `stopped`.
 *
 * The forge and the Log handle arrive as arguments, so a test proves every rule with no network.
 */

import { execFile } from 'node:child_process'
import { EVENT_NAMES as E } from '@attalabs/vinaya-log-sdk/catalogue'
import { latestOpenStart, type OtelRecord } from '@attalabs/vinaya-log-sdk/reader'
import type { SweptRun } from '@attalabs/vinaya-log-sdk/writer'
import { ghRunnerIn } from '../../adapters/code-host/github/forge-read'
import { resolveTracker } from '../../adapters/tracker/resolve-tracker'
import type { Task } from '../../adapters/tracker/tracker'
import { type CollectServer, readRunRecords } from './collect'
import { createStatisticsStore } from './store'
import { adviceRecord, runWork, type RunSummary } from './summary'

/** How long a run that exited stays quiet before the sweep closes it. */
export const QUIET_MS = 7 * 24 * 60 * 60 * 1000
/** A run with a record this recent may still be running: the sweep leaves it. */
export const ACTIVE_MS = 60 * 60 * 1000

export type PullRequestState = 'open' | 'merged' | 'closed'

/**
 * What the forge says now; `null` when it could not be read, which leaves the run open for a later sweep. A read may
 * answer later: the live forge runs `gh` without blocking, so a runner sweeping beside its own task keeps running.
 */
export type SweepForge = {
  pullRequest(number: number): Promise<PullRequestState | null> | PullRequestState | null
  issue(workRef: string): Promise<'open' | 'closed' | null> | 'open' | 'closed' | null
}

/** An open run as the sweep sees it. */
export type OpenRun = {
  runId: string
  workRef: string | null
  /** When its last record was written, in milliseconds. */
  lastAt: number
  pullRequest: number | null
  /** The pull request's state its own records hold. */
  pullRequestState: PullRequestState | null
  /** A pause it began has no end. */
  paused: boolean
  /** A process of it exited. */
  exited: boolean
}

export type SweepDecision = { close: true; outcome: SweptRun['outcome']; rule: string } | { close: false; why: string }

/** The rules, applied to one open run. `newer` is the run id of a later run of the same work, when one started. */
export async function decideSweep(
  run: OpenRun,
  context: {
    newer: string | null
    forge: SweepForge
    now: number
    /** The run `newer` is starting now in its place: the task-start close, where recent activity is that run's past. */
    replacing?: boolean
  }
): Promise<SweepDecision> {
  if (context.replacing !== true && context.now - run.lastAt < ACTIVE_MS)
    return { close: false, why: 'active in the last hour' }
  const settled = run.pullRequestState === 'merged' || run.pullRequestState === 'closed'
  const read = settled || run.pullRequest === null ? undefined : await context.forge.pullRequest(run.pullRequest)
  // A forge that could not be read settles nothing: the run waits for a sweep that can read it.
  if (read === null) return { close: false, why: 'its pull request could not be read from the forge' }
  const state = read ?? run.pullRequestState
  if (state === 'merged') return { close: true, outcome: 'ready', rule: 'pull request merged' }
  if (state === 'closed') return { close: true, outcome: 'stopped', rule: 'pull request closed' }
  if (context.newer !== null) return { close: true, outcome: 'stopped', rule: `continued as run ${context.newer}` }
  const issue = run.workRef === null ? undefined : await context.forge.issue(run.workRef)
  if (issue === 'closed') return { close: true, outcome: 'stopped', rule: 'issue closed' }
  if (issue === null && ISSUE_REF.test(run.workRef ?? ''))
    return { close: false, why: 'its Issue could not be read from the forge' }
  if (run.paused) return { close: false, why: 'paused, waiting for a ruling' }
  if (run.exited && context.now - run.lastAt >= QUIET_MS)
    return { close: true, outcome: 'stopped', rule: 'quiet for seven days after it exited' }
  return { close: false, why: run.exited ? 'exited less than seven days ago' : 'no exit recorded' }
}

/**
 * The open run its records describe, or `null` when they hold no open run start. Its last record is the last one a
 * process of the run wrote: a writer that wrote only forge facts is left out, so a sync just run is not activity, and
 * no record of the Advisor counts, whoever wrote it.
 */
export function openRunOf(records: readonly OtelRecord[], summary: RunSummary): OpenRun | null {
  if (!summary.runId.known) return null
  const start = latestOpenStart(records, E.runStarted, summary.traceId)
  if (start === undefined) return null
  const own = records.filter((r) => r.traceId === summary.traceId)
  const runWriters = new Set(own.filter(runWork).map((r) => r.writerId))
  let last = 0n
  for (const record of own)
    if (runWriters.has(record.writerId) && !adviceRecord(record) && BigInt(record.time) > last)
      last = BigInt(record.time)
  return {
    runId: summary.runId.value,
    workRef: summary.workRef.known ? summary.workRef.value : null,
    lastAt: Number(last / 1_000_000n),
    pullRequest: summary.pullRequestNumber.known ? summary.pullRequestNumber.value : null,
    pullRequestState: summary.pullRequestState.known ? summary.pullRequestState.value : null,
    paused: latestOpenStart(records, E.pauseStarted, summary.traceId) !== undefined,
    exited: records.some((r) => r.kind === 'event' && r.name === E.exited && r.traceId === summary.traceId)
  }
}

/** The handle the sweep writes one run's end through. */
export type SweepHandle = { swept(sweep: SweptRun): boolean; shutdown(): Promise<void> }

export type SweepOptions = {
  /** The statistics store, collected just before: its unfinished summaries are the open runs. */
  storeDir: string
  /** The Log's local-copy folder. */
  folder: string
  server?: CollectServer
  forge: SweepForge
  open(runId: string, workRef: string | null): SweepHandle
  now?: () => number
  /** Only the open runs of one work, which the run `current` now carries on: the task-start close. */
  only?: { workRef: string; current: string }
  /** A run never closed, whatever the rules say: the run the caller itself is, still going. */
  spare?: string
  /** Decide and report, write nothing. */
  dryRun?: boolean
}

export type SweepReport = {
  closed: { runId: string; workRef: string | null; outcome: string; rule: string }[]
  left: { runId: string; why: string }[]
  failed: { runId: string; message: string }[]
  /** What sending the written ends to the Log server did, in words; absent when nothing was sent. */
  delivery?: string
}

const startedMs = (summary: RunSummary): number | null =>
  summary.startedAt.known ? Date.parse(summary.startedAt.value) : null

/** A work reference that names one task: an Issue number. `Task 3` or `Phase 2` is shared by every plan. */
const ISSUE_REF = /^#?\d+$/

/**
 * The run id of the latest run of the same work and process started after this one, if any. Only a work reference
 * naming one task (an Issue number) ties two runs together: a Superpowers `Task 3` of one plan is not a later run of
 * another plan's `Task 3`.
 */
export function newerRun(summary: RunSummary, all: readonly RunSummary[]): string | null {
  const at = startedMs(summary)
  if (at === null || !summary.workRef.known || !ISSUE_REF.test(summary.workRef.value)) return null
  let best: { runId: string; at: number } | null = null
  for (const other of all) {
    const otherAt = startedMs(other)
    if (otherAt === null || otherAt <= at || !other.runId.known || !other.workRef.known) continue
    if (other.workRef.value !== summary.workRef.value) continue
    if (other.processName.known !== summary.processName.known) continue
    if (other.processName.known && summary.processName.known && other.processName.value !== summary.processName.value)
      continue
    if (best === null || otherAt > best.at) best = { runId: other.runId.value, at: otherAt }
  }
  return best?.runId ?? null
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** Closes the open runs the rules settle; reports each one closed, left and failed. */
export async function sweepOpenRuns(options: SweepOptions): Promise<SweepReport> {
  const store = createStatisticsStore(options.storeDir)
  const now = (options.now ?? Date.now)()
  const all: RunSummary[] = []
  for (const traceId of await store.traceIds()) {
    const summary = await store.get(traceId)
    if (summary !== null) all.push(summary)
  }
  const report: SweepReport = { closed: [], left: [], failed: [] }
  for (const summary of all) {
    if (summary.finished || !summary.runId.known) continue
    const runId = summary.runId.value
    if (runId === options.spare) continue
    const only = options.only
    if (
      only !== undefined &&
      (!summary.workRef.known || summary.workRef.value !== only.workRef || runId === only.current)
    )
      continue
    try {
      const records = await readRunRecords(
        { folder: options.folder, ...(options.server === undefined ? {} : { server: options.server }) },
        runId
      )
      const open = openRunOf(records, summary)
      if (open === null) {
        report.left.push({ runId, why: 'no open run start in its records' })
        continue
      }
      const newer = only !== undefined ? only.current : newerRun(summary, all)
      const decision = await decideSweep(open, { newer, forge: options.forge, now, replacing: only !== undefined })
      if (!decision.close) {
        report.left.push({ runId, why: decision.why })
        continue
      }
      if (options.dryRun !== true) {
        const handle = options.open(runId, open.workRef)
        const written = handle.swept({
          records,
          outcome: decision.outcome,
          rule: decision.rule,
          endTime: new Date(open.lastAt)
        })
        await handle.shutdown()
        if (!written) {
          report.failed.push({ runId, message: 'the Log handle wrote no end' })
          continue
        }
      }
      report.closed.push({ runId, workRef: open.workRef, outcome: decision.outcome, rule: decision.rule })
    } catch (error) {
      report.failed.push({ runId, message: message(error) })
    }
  }
  return report
}

/** Runs `gh` with the given arguments: standard output on success, `undefined` on any failure. */
export type SweepGh = (args: readonly string[]) => Promise<string | undefined> | string | undefined

function stateOf(output: string | undefined): string | null {
  if (output === undefined) return null
  try {
    const state = (JSON.parse(output) as { state?: unknown }).state
    return typeof state === 'string' ? state.toLowerCase() : null
  } catch {
    return null
  }
}

const SWEEP_READ_TIMEOUT_MS = 15_000

/**
 * A forge reader that runs `command` (by default `gh`) without blocking: its output when it exits 0, else
 * `undefined`. The Engine runner sweeps beside its own task, so a read never holds the runner's event loop while the
 * task's own children run; a read that takes more than `timeoutMs` is killed and reads as `undefined`, which leaves
 * the run open.
 */
export function asyncGh(command = 'gh', prefix: readonly string[] = [], timeoutMs = SWEEP_READ_TIMEOUT_MS): SweepGh {
  return (args) =>
    new Promise((done) => {
      execFile(
        command,
        [...prefix, ...args],
        { encoding: 'utf8', timeout: timeoutMs, killSignal: 'SIGKILL' },
        (error, stdout) => done(error === null ? stdout : undefined)
      )
    })
}

type SweepTaskReader = (number: string, signal: AbortSignal) => Promise<Pick<Task, 'state'> | null>

/** Read pull requests through the code host and task state through the tracker. */
export function ghSweepForge(
  gh: SweepGh,
  repository: string,
  readTask: SweepTaskReader = (number, signal) =>
    resolveTracker(repository, { runner: ghRunnerIn({ signal }) }).getTask(number),
  timeoutMs = SWEEP_READ_TIMEOUT_MS
): SweepForge {
  return {
    async pullRequest(number) {
      const state = stateOf(await gh(['pr', 'view', String(number), '--repo', repository, '--json', 'state']))
      return state === 'open' || state === 'merged' || state === 'closed' ? state : null
    },
    async issue(workRef) {
      const number = /^#?(\d+)$/.exec(workRef)?.[1]
      if (number === undefined) return null
      const abort = new AbortController()
      let timer: ReturnType<typeof setTimeout> | undefined
      const deadline = new Promise<null>((resolve) => {
        timer = setTimeout(() => {
          resolve(null)
          abort.abort()
        }, timeoutMs)
      })
      try {
        const task = await Promise.race([readTask(number.replace(/^0+(?=\d)/, ''), abort.signal), deadline])
        return task?.state ?? null
      } catch {
        return null
      } finally {
        clearTimeout(timer)
      }
    }
  }
}
