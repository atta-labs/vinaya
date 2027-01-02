/**
 * The Developer's turn of a vibe Issue, written to the Log when `vinaya vibe ship` sends the work: the person's agent
 * sessions are the Developer, so what a loop run records of its Developer is read from their records and written the
 * same way — a run with the Issue's facts, a round, the Developer's turn with its models, tokens and times, the local
 * checks that passed, and the lines changed. One ship is one round. What no record holds is left unrecorded.
 */

import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { runtimeDirForThisRepo } from '@harness/kernel/run-paths.js'
import { runRecorder } from '@harness/kernel/log/run-recorder.js'
import { type IssueStart, readIssueStartWithLabels, readTaskStart } from '../driver/developer-dispatch.js'
import type { TrackerSource } from '@harness/workflow/tools/task-contract/forge/task-tracker.js'
import { type CodingAgent, type DispatchSpan, readSessionWork, type SessionWork } from './vibe-session.js'

export type VibeWorkInput = {
  env: NodeJS.ProcessEnv
  /** The person's checkout. */
  cwd: string
  issue: number
  repository: string | undefined
  pullRequest: number | undefined
  /** The branch the work was done on, as the sessions recorded it. */
  branch: string
  /** The commit sent, and the merge base its change is counted from. */
  head: string
  base: string
  /** When the local checks of the commit ran; they passed, or nothing would be sent. */
  checks?: { startMs: number; endMs: number }
  /** When the Planner Vinaya dispatched was drafting: its session is not the person's. */
  dispatched?: readonly DispatchSpan[]
  /** The document paths the person's agent named with `--source`. */
  sources: readonly string[]
}

export type VibeWorkDeps = {
  runtimeDir: () => string
  now: () => number
  readWork: typeof readSessionWork
  readIssue: (issue: number) => Promise<IssueStart['start']>
  recorder: () => Pick<ReturnType<typeof runRecorder>, 'handle' | 'drain' | 'failed'>
}

/** The Issue's facts as the tracker holds them; none when it cannot be read. */
export function trackerIssueStart(source?: TrackerSource): VibeWorkDeps['readIssue'] {
  return async (issue) => (await readIssueStartWithLabels(issue, (n) => readTaskStart(n, source))).start
}

const LIVE: VibeWorkDeps = {
  runtimeDir: runtimeDirForThisRepo,
  now: () => Date.now(),
  readWork: readSessionWork,
  readIssue: trackerIssueStart(),
  recorder: runRecorder
}

/** The rounds already recorded of one Issue: the newest one, the commit it sent and when. */
type Rounds = { round: number; head: string; untilMs: number }

const PROVIDERS: Record<CodingAgent, string> = { 'claude-code': 'anthropic', codex: 'openai' }

function tryGit(cwd: string, args: readonly string[]): string | null {
  try {
    return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  } catch {
    return null
  }
}

/** The main checkout and every worktree of the repository. */
export function repositoryFolders(cwd: string): string[] {
  const listed = tryGit(cwd, ['worktree', 'list', '--porcelain']) ?? ''
  const folders = listed.split('\n').flatMap((line) => (line.startsWith('worktree ') ? [line.slice(9)] : []))
  const top = tryGit(cwd, ['rev-parse', '--show-toplevel'])
  return [...new Set([...folders, ...(top === null ? [] : [top])])]
}

/** How far back a branch with no reflog is read: without a bound, every session record on the machine would be. */
const UNDATED_BRANCH_MS = 30 * 24 * 60 * 60 * 1000

/** When the branch was created here, so an earlier branch of the same name adds nothing. */
export function branchSinceMs(cwd: string, branch: string, untilMs: number): number {
  const oldest = (tryGit(cwd, ['reflog', 'show', '--date=unix', '--format=%gd', `refs/heads/${branch}`]) ?? '')
    .split('\n')
    .at(-1)
  const seconds = /@\{(\d+)\}$/.exec(oldest ?? '')?.[1]
  // The reflog counts whole seconds.
  return seconds === undefined ? untilMs - UNDATED_BRANCH_MS : Number(seconds) * 1000 - 1000
}

function changeSize(cwd: string, base: string, head: string) {
  const rows = (tryGit(cwd, ['diff', '--numstat', '--no-renames', base, head, '--']) ?? '').split('\n').filter(Boolean)
  if (rows.length === 0) return {}
  const total = (column: number) => rows.reduce((sum, row) => sum + (Number(row.split('\t')[column]) || 0), 0)
  return { filesChanged: rows.length, linesAdded: total(0), linesRemoved: total(1) }
}

function roundsPath(deps: VibeWorkDeps, issue: number): string {
  return join(deps.runtimeDir(), 'vibe-ship', `issue-${issue}.rounds.json`)
}

function readRounds(path: string): Rounds | null {
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as Rounds
  } catch {
    return null
  }
}

/** What else the round holds, so a person can see that a named document or the checks were written. */
function alsoRecorded(checks: VibeWorkInput['checks'], sources: readonly string[]): string {
  const ran = checks === undefined ? 'No checks were recorded.' : 'Recorded the checks as passed.'
  return sources.length === 0 ? `${ran} No source document was recorded.` : `${ran} Sources: ${sources.join(', ')}.`
}

function summary(round: number, works: readonly SessionWork[]): string {
  if (works.length === 0) {
    return `Recorded round ${round} on the Log. No session record of this branch was found on this machine, so the model, tokens and time of the work are not recorded.`
  }
  const each = works.map((work) => {
    const tokens =
      work.inputTokens === undefined
        ? 'tokens not recorded'
        : `${work.inputTokens} input and ${work.outputTokens} output tokens`
    const span = `${new Date(work.startMs).toISOString()} to ${new Date(work.endMs).toISOString()}`
    return `${work.agent} (${work.models.join(', ') || 'model not recorded'}, ${tokens}, ${span})`
  })
  return `Recorded round ${round} on the Log, with the work of ${each.join(' and ')}.`
}

/**
 * Writes one round of a vibe Issue's work and returns the line that says what was recorded. A commit already recorded is
 * not written again. A failure is said and never stops the ship.
 */
export async function recordVibeWork(input: VibeWorkInput, deps: VibeWorkDeps = LIVE): Promise<string> {
  let restore: (() => void) | undefined
  try {
    const path = roundsPath(deps, input.issue)
    const before = readRounds(path)
    if (before?.head === input.head) return `The work of ${input.head} is already recorded on the Log.`
    const now = deps.now()
    const sinceMs = before?.untilMs ?? branchSinceMs(input.cwd, input.branch, deps.now())
    const works = deps.readWork(input.env, {
      branch: input.branch,
      roots: repositoryFolders(input.cwd),
      sinceMs,
      untilMs: now,
      ...(input.dispatched === undefined ? {} : { dispatched: input.dispatched })
    })
    const round = (before?.round ?? 0) + 1
    const workRef = input.repository === undefined ? String(input.issue) : `${input.repository}#${input.issue}`
    const { title, tracker, url, milestone, projects, sources: planned = [] } = await deps.readIssue(input.issue)
    const sources = [...new Set([...planned, ...input.sources])]

    const keys = ['VINAYA_WORK_REF', 'VINAYA_FLOW'] as const
    const previous = keys.map((key) => [key, process.env[key]] as const)
    restore = () => {
      for (const [key, value] of previous) {
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
      }
    }
    Object.assign(process.env, { VINAYA_WORK_REF: workRef, VINAYA_FLOW: 'vibe' })

    const recorder = deps.recorder()
    const log = recorder.handle(`vibe-work-${input.issue}-${input.head.slice(0, 16)}`, input.repository, workRef)
    if (log === undefined) return 'The Log records nothing here, so the work is not recorded.'

    const startTime = works[0]?.startMs ?? input.checks?.startMs ?? now
    const model = works.at(-1)?.model
    log.run.started({
      process: 'vibe',
      work: {
        ref: workRef,
        ...(title === undefined ? {} : { title }),
        ...(tracker === undefined ? {} : { tracker }),
        ...(url === undefined ? {} : { url }),
        ...(milestone === undefined ? {} : { milestone }),
        ...(projects === undefined ? {} : { projects }),
        ...(sources.length === 0 ? {} : { sources }),
        ...(input.pullRequest === undefined ? {} : { change: String(input.pullRequest) }),
        commit: input.head
      },
      seats: [{ seat: 'developer', ...(model === undefined ? {} : { model }) }],
      startTime
    })
    log.round.started({ number: round, key: `round:${round}`, startTime })
    for (const work of works) {
      const agent = log.agent.sent({
        seat: 'developer',
        provider: PROVIDERS[work.agent],
        codingAgent: work.agent,
        ...(work.model === undefined ? {} : { model: work.model }),
        round,
        key: `agent:developer:${work.agent}`,
        startTime: work.startMs
      })
      log.usage.recorded({
        agent,
        ...(work.inputTokens === undefined
          ? { unknownReason: 'a session records no usage' }
          : {
              inputTokens: work.inputTokens,
              outputTokens: work.outputTokens as number,
              cacheReadInputTokens: work.cacheReadInputTokens as number,
              costUnknownReason: 'the session records no cost'
            })
      })
      log.agent.returned({
        agent,
        outcome: round === 1 ? 'change opened' : 'round pushed',
        // Every model the agent worked with, the list the summary's reader splits.
        ...(work.models.length === 0 ? {} : { responseModel: work.models.join(', ') }),
        endTime: work.endMs
      })
    }
    if (input.checks !== undefined) {
      log.checks.local({ passed: true, startTime: input.checks.startMs, endTime: input.checks.endMs })
      log.checks.read({ round, green: true })
    }
    // The round ends when it is shipped: a review of it can only follow.
    log.round.ended({ ...changeSize(input.cwd, input.base, input.head), endTime: now })
    // No outcome: the review's run says how the round ends.
    log.run.ended({ endTime: now })
    await recorder.drain()
    if (recorder.failed())
      return `The Log did not take the work of ${input.head}; shipping the commit again records it.`
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, `${JSON.stringify({ round, head: input.head, untilMs: now } satisfies Rounds)}\n`)
    return `${summary(round, works)} ${alsoRecorded(input.checks, sources)}`
  } catch (error) {
    return `The work could not be recorded on the Log; the ship goes on: ${error instanceof Error ? error.message : String(error)}`
  } finally {
    restore?.()
  }
}
