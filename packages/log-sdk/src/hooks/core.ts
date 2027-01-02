import { randomUUID } from 'node:crypto'
import {
  closeSync,
  fstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync
} from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { ATTRIBUTE_NAMES as A, SPAN_NAMES as S, spanName } from '../contract/catalogue.js'
import { type SpanParent, spanIdFor, traceIdFor } from '../contract/ids.js'
import { copyFolder } from '../local-copy/file-exporters.js'
import type { UsageRecorded } from '../writer/agent.js'
import type { Attrs, Work } from '../writer/attributes.js'
import { connectHookWriter, type LogHandle } from '../writer/connect.js'
import { resolveSettings } from '../writer/settings.js'
import { acquireHookLock } from './lock.js'
import {
  bindAgent,
  blocks,
  type Dispatch,
  readReview,
  reviewState,
  SEATS,
  seatFromReply,
  type SuperpowersState,
  superpowersState
} from './superpowers.js'
import {
  type GsdState,
  gsdState,
  gsdVersion,
  PHASE_KEY,
  phaseFile,
  phasesNamed,
  phasesWritten,
  readCodeReview,
  readVerification,
  type VerificationReading
} from './gsd.js'
import type { CheckedOut } from './branch.js'
import { openRegularFile } from './files.js'
import type { TranscriptProgress, TranscriptResult } from './transcript.js'

/** The workflow a Superpowers plan task's run belongs to: its process, whichever coding agent ran it. */
export const SUPERPOWERS_PROCESS = 'superpowers'

/** The workflow a GSD phase's run belongs to: its process, whichever coding agent ran it. */
export const GSD_PROCESS = 'gsd'

/** A work reference a session run can be marked with: one line of printable text, such as a repository's name and an Issue number. */
export const WORK_REF = /^[^\p{Cc}\p{Cf}\p{Zl}\p{Zp}]{1,200}$/u

/** A workflow name a session run can be marked with, such as `vibe` or `superpowers`. */
export const WORKFLOW = /^[A-Za-z0-9](?:[A-Za-z0-9._-]{0,62}[A-Za-z0-9])?$/

const stepKind = z.enum([
  'reading',
  'searching',
  'editing',
  'creating',
  'removing',
  'running tests',
  'type-checking',
  'git',
  'GitHub',
  'tool request',
  'skill',
  'fetching',
  'delegating',
  'reporting',
  'running',
  'writing',
  'checking',
  'publishing'
])

const count = z.number().int().nonnegative()
const stepDetails = z
  .object({
    tool: z.string(),
    callId: z.string(),
    kind: stepKind,
    target: z.string().optional(),
    linesAdded: count.optional(),
    linesRemoved: count.optional()
  })
  .strict()

const stepState = stepDetails.extend({ startTime: count })
const progressState = z
  .object({
    file: z.string(),
    offset: count,
    seen: z.array(z.string().length(32)).max(4096),
    inputTokens: count.optional(),
    outputTokens: count.optional(),
    cacheReadInputTokens: count.optional(),
    cacheCreationInputTokens: count.optional(),
    model: z.string().max(120).optional()
  })
  .strict()
const usageState = z
  .object({
    inputTokens: count,
    outputTokens: count,
    cacheReadInputTokens: count,
    unknownReason: z.string().max(80).optional()
  })
  .strict()
const agentState = z
  .object({
    id: z.string().optional(),
    seat: z.string(),
    model: z.string().optional(),
    startTime: count,
    steps: z.record(stepState),
    progress: progressState.optional(),
    usage: usageState.optional(),
    task: count.optional(),
    round: count.optional(),
    briefSeated: z.boolean().optional(),
    // A phase written before decimal phases were told apart is its whole number.
    phase: z.union([count, z.string().regex(PHASE_KEY)]).optional(),
    review: reviewState.optional()
  })
  .strict()

const markState = z.object({ workRef: z.string().regex(WORK_REF), workflow: z.string().regex(WORKFLOW) }).strict()

const sessionState = z
  .object({
    run: count.nullable().optional(),
    rootWritten: z.boolean().optional(),
    mainTranscriptOffset: count.optional(),
    branch: z.string().max(255).optional(),
    commit: z.string().max(64).optional(),
    startCommit: z.string().max(64).optional(),
    startedAt: count.optional(),
    superpowers: superpowersState.optional(),
    gsd: gsdState.optional(),
    mark: markState.optional(),
    agents: z.record(agentState)
  })
  .strict()
  .refine((state) => typeof state.run === 'number' || Object.keys(state.agents).length === 0)

type State = z.infer<typeof sessionState>
/** What `vinaya-log mark` gave a session's run: the work it is for and the workflow it belongs to. */
export type SessionMark = NonNullable<State['mark']>
type Agent = z.infer<typeof agentState>
export type StepDetails = z.infer<typeof stepDetails>
/** `folder` is the folder the session ran in, relative to the repository root: `.` at the root. */
type Location = { repoRoot: string; repository?: string; folder?: string }
type HookHost = { name: string; provider: string }

export function hookRunId(host: string, sessionId: string): string {
  return `${host}-${traceIdFor(sessionId)}`
}

function errno(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException).code
}

function loadJson(path: string): unknown {
  let fd: number
  try {
    fd = openRegularFile(path)
  } catch (error) {
    if (errno(error) === 'ENOENT') return undefined
    throw error
  }
  try {
    if (fstatSync(fd).size > 512 * 1024) throw new Error('hook state too large')
    try {
      return JSON.parse(readFileSync(fd, 'utf8'))
    } catch {
      throw new Error('hook state is not valid JSON')
    }
  } finally {
    closeSync(fd)
  }
}

function load(path: string): State {
  return sessionState.parse(loadJson(path) ?? { agents: {} })
}

function save(path: string, data: string): void {
  const temporary = `${path}.${randomUUID()}.tmp`
  const fd = openSync(temporary, 'wx', 0o600)
  try {
    try {
      writeFileSync(fd, data)
    } finally {
      closeSync(fd)
    }
    renameSync(temporary, path)
  } catch (error) {
    unlinkSync(temporary)
    throw error
  }
}

/**
 * The hook state folder of the repository's Log folder (`.hook-state`), made when missing, and the settings it was
 * found from; `undefined` when the Log records nothing.
 */
export function hookStateFolder(
  location: Location
): { directory: string; resolved: Extract<ReturnType<typeof resolveSettings>, { ok: true }> } | undefined {
  const resolved = resolveSettings(location)
  if (!resolved.ok || resolved.settings.logs === false) return undefined
  const folder = copyFolder({ ...location, repository: location.repository, settings: resolved.settings })
  const directory = join(folder, '.hook-state')
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  if (realpathSync(directory) !== directory) throw new Error('unsafe hook state directory')
  return { directory, resolved }
}

/** How long a live session run that no hook has seen since is still counted live: a session that died says nothing. */
export const LIVE_FOR_MS = 24 * 60 * 60 * 1000

const liveRecord = z.object({ runs: z.record(z.object({ host: z.string().max(40), seenAt: count }).strict()) }).strict()
type LiveRecord = z.infer<typeof liveRecord>

function checkoutKey(repoRoot: string): string {
  let root = repoRoot
  try {
    root = realpathSync(repoRoot)
  } catch {}
  return traceIdFor(root)
}

/**
 * The checkout's record of its live session runs, kept in the hook state folder, one per checkout (worktrees of one
 * repository share the folder). The hooks write it under its own lock; runs no hook has seen for a day are dropped.
 */
async function noteLive(
  directory: string,
  repoRoot: string,
  runId: string,
  host: string,
  live: boolean
): Promise<void> {
  const key = checkoutKey(repoRoot)
  const path = join(directory, `live-${key}.json`)
  const release = await acquireHookLock(join(directory, `live-${key}.locks`), 400)
  try {
    const before = loadJson(path)
    const record: LiveRecord = liveRecord.safeParse(before).data ?? { runs: {} }
    const now = Date.now()
    for (const [id, entry] of Object.entries(record.runs)) if (now - entry.seenAt > LIVE_FOR_MS) delete record.runs[id]
    if (live) record.runs[runId] = { host, seenAt: now }
    else delete record.runs[runId]
    const after = JSON.stringify(record)
    if (after !== JSON.stringify(before)) save(path, after)
  } finally {
    release()
  }
}

/** The shape of a session run's id as `hookRunId` makes it: the host, a dash and thirty-two hex digits. */
export const HOOK_RUN_ID = /^(?:claude-code|codex)-[0-9a-f]{32}$/

/**
 * The session runs the checkout's record holds as live, seen within the last day. An entry not shaped as a session
 * run's id is never handed back: it would name a file outside the hook state folder.
 */
export function liveRuns(directory: string, repoRoot: string): string[] {
  const parsed = liveRecord.safeParse(loadJson(join(directory, `live-${checkoutKey(repoRoot)}.json`)))
  if (!parsed.success) return []
  const now = Date.now()
  return Object.entries(parsed.data.runs)
    .filter(([id, entry]) => HOOK_RUN_ID.test(id) && now - entry.seenAt <= LIVE_FOR_MS)
    .map(([id]) => id)
    .sort()
}

/**
 * The mark a session run's hook state holds, read from the Log folder `folder` (whose `.hook-state` the hooks keep);
 * `undefined` when the run is not a session run, has no state there, or was never marked. A write replaces the state
 * file whole, so a read needs no lock.
 */
export function sessionMarkOf(folder: string, runId: string): SessionMark | undefined {
  if (!HOOK_RUN_ID.test(runId)) return undefined
  try {
    const parsed = z
      .object({ mark: markState.optional() })
      .passthrough()
      .safeParse(loadJson(join(folder, '.hook-state', `${runId}.json`)))
    return parsed.success ? parsed.data.mark : undefined
  } catch {
    return undefined
  }
}

/** Why a session run could not be marked, said to the person who asked. */
export type MarkRefusal = { refused: string }

/**
 * Marks a session's run with a work reference and a workflow, under the hook lock the hooks take: every record its
 * hooks write after the mark carries them. Refused when the run has no state in this repository's hook state folder or
 * is not open.
 */
export async function markSessionRun(
  location: Location,
  runId: string,
  mark: SessionMark
): Promise<MarkRefusal | undefined> {
  if (!HOOK_RUN_ID.test(runId)) return { refused: `${runId.slice(0, 80)} is not a session run's id` }
  const found = hookStateFolder(location)
  if (found === undefined) return { refused: 'the Log records nothing here (logs are off or the settings are invalid)' }
  const path = join(found.directory, `${runId}.json`)
  const release = await acquireHookLock(join(found.directory, `${runId}.locks`), 1500)
  try {
    const before = loadJson(path)
    if (before === undefined) return { refused: `run ${runId} has no hook state here: its hooks have not recorded it` }
    const state = sessionState.parse(before)
    if (typeof state.run !== 'number') return { refused: `run ${runId} is not open: its session ended` }
    state.mark = markState.parse(mark)
    save(path, JSON.stringify(state))
    return undefined
  } finally {
    release()
  }
}

/**
 * Takes the mark off a session's run, under the hook lock the hooks take: the records its hooks write from then on
 * carry no work reference and no workflow, as in a run never marked. Only the mark given is taken off, so a session
 * marked with other work meanwhile keeps the new mark. The run need not be open: a Codex session's is closed between
 * turns. `false` when the run no longer holds that mark.
 */
export async function clearSessionMark(folder: string, runId: string, mark: SessionMark): Promise<boolean> {
  if (!HOOK_RUN_ID.test(runId)) return false
  const directory = join(folder, '.hook-state')
  const path = join(directory, `${runId}.json`)
  const release = await acquireHookLock(join(directory, `${runId}.locks`), 1500)
  try {
    const state = load(path)
    if (state.mark?.workRef !== mark.workRef || state.mark.workflow !== mark.workflow) return false
    delete state.mark
    save(path, JSON.stringify(state))
    return true
  } finally {
    release()
  }
}

/** How long after a marked session's forge sync was last started by its mark the mark starts the next one. */
export const MARK_CHECK_MS = 5 * 60 * 1000

/**
 * Whether the forge is due to be asked if a marked run's work ended, and notes that it is being asked: one empty file
 * whose time says when. Reads no forge and never throws: it costs a hook one look at
 * that file, and one small write when due.
 */
function markCheckDue(directory: string, runId: string): boolean {
  const path = join(directory, `${runId}.mark-checked`)
  try {
    if (Math.abs(Date.now() - statSync(path).mtimeMs) < MARK_CHECK_MS) return false
  } catch {}
  try {
    save(path, '')
    return true
  } catch {
    return false
  }
}

export async function withHookSession(
  runId: string,
  location: Location,
  host: HookHost,
  record: (session: HookSession, usage: UsageRecorded, model?: string) => void,
  options: {
    resume?: boolean
    end?: boolean
    agentId?: string | undefined
    transcript?: (offset: number, progress?: TranscriptProgress) => Promise<TranscriptResult>
    /** Whether the session's run is live in the checkout from this hook on (`true`) or no longer (`false`). */
    live?: boolean
  } = {}
): Promise<void> {
  const found = hookStateFolder(location)
  if (found === undefined) return
  const { directory, resolved } = found
  const path = join(directory, `${runId}.json`)
  const index = agentIndex(options.agentId)
  const shard = options.agentId === undefined ? undefined : join(directory, `${runId}.${traceIdFor(index)}.agent.json`)
  const readAgent = (state: State) => {
    if (shard === undefined) return state.agents.main
    const value = loadJson(shard)
    return value === undefined ? state.agents[index] : agentState.parse(value)
  }
  const lockPath = join(directory, `${runId}.locks`)
  const endDeadline = performance.now() + 850
  let beforeRead: Agent | undefined
  let result: TranscriptResult | undefined
  let release: () => void
  let state: State
  // Take a fresh snapshot once if another hook checkpointed this same agent.
  // Never keep the session lock while waiting on transcript I/O.
  for (let attempt = 0; ; attempt += 1) {
    const snapshot = options.transcript === undefined ? undefined : load(path)
    beforeRead = snapshot === undefined ? undefined : readAgent(snapshot)
    result =
      beforeRead === undefined
        ? undefined
        : await options.transcript?.(
            shard === undefined ? (snapshot?.mainTranscriptOffset ?? 0) : 0,
            beforeRead.progress
          )
    release = await acquireHookLock(lockPath, options.end ? Math.min(400, endDeadline - performance.now()) : 1500)
    try {
      state = load(path)
      const latest = readAgent(state)
      const changed = latest?.startTime === beforeRead?.startTime && !sameCheckpoint(latest, beforeRead)
      if (!options.end || attempt > 0 || !changed) break
    } catch (error) {
      release()
      throw error
    }
    release()
  }
  try {
    if (state.run === null && !options.resume && !(shard !== undefined && options.end)) return
    if (options.live !== undefined) {
      try {
        await noteLive(directory, location.repoRoot, runId, host.name, options.live)
      } catch {
        // The live record only helps `vinaya-log mark` find the run; a record it misses never stops the hook's own.
      }
    }
    const before = JSON.stringify(state)
    for (const [key, agent] of Object.entries(state.agents)) {
      if (key === 'main') continue
      const legacy = join(directory, `${runId}.${traceIdFor(key)}.agent.json`)
      if (loadJson(legacy) === undefined) save(legacy, JSON.stringify(agent))
      delete state.agents[key]
    }
    const current = readAgent(state)
    const beforeAgent = JSON.stringify(current)
    if (shard !== undefined && current !== undefined) state.agents[index] = current
    let failed = false
    const taskHandles: LogHandle[] = []
    // Every run this hook writes carries the folder its session ran in on every record.
    const { folder, ...where } = location
    const inFolder = folder === undefined ? {} : { folder }
    // A plan task is a run of its own, so its records go through a handle of its own.
    const openLog = (taskRunId: string, work: Work, workflow: string): LogHandle => {
      const opened = connectHookWriter(
        {
          ...where,
          runId: taskRunId,
          processName: host.name,
          work: { ...work, ...inFolder },
          workflow,
          onError: () => {
            failed = true
          }
        },
        resolved
      )
      taskHandles.push(opened)
      return opened
    }
    // A run `vinaya-log mark` marked carries its work reference and workflow on every record written after the mark.
    const mark = state.mark
    const handle = connectHookWriter(
      {
        ...where,
        runId,
        processName: host.name,
        work: { ...inFolder, ...(mark === undefined ? {} : { ref: mark.workRef }) },
        ...(mark === undefined ? {} : { workflow: mark.workflow }),
        onError: () => {
          failed = true
        }
      },
      resolved
    )
    try {
      if (handle.enabled && !failed) {
        const sameAgent = current !== undefined && current.startTime === beforeRead?.startTime
        const sameProgress = sameAgent && sameCheckpoint(current, beforeRead)
        if (result?.progress !== undefined && sameProgress && current !== undefined) current.progress = result.progress
        const usage =
          result !== undefined && sameProgress ? result.usage : { unknownReason: 'transcript_checkpoint_changed' }
        if (!options.end || beforeRead === undefined || sameAgent)
          record(
            new HookSession(
              handle,
              state,
              host,
              () => {
                if (failed) throw new Error('hook record could not be written')
              },
              openLog,
              () => state.mark !== undefined && markCheckDue(directory, runId)
            ),
            usage,
            result !== undefined && sameProgress ? result.model : undefined
          )
        if (shard === undefined && options.end && sameProgress && result?.offset !== undefined) {
          state.mainTranscriptOffset = result.offset
        }
      }
    } finally {
      await handle.shutdown()
      for (const opened of taskHandles) await opened.shutdown()
      if (shard !== undefined) {
        const afterAgent = JSON.stringify(state.agents[index])
        delete state.agents[index]
        if (afterAgent !== beforeAgent) {
          if (afterAgent === undefined) unlinkSync(shard)
          else save(shard, afterAgent)
        }
      }
      const after = JSON.stringify(state)
      if (after !== before) save(path, after)
    }
  } finally {
    release()
  }
}

function sameCheckpoint(a: Agent | undefined, b: Agent | undefined): boolean {
  return a?.progress?.file === b?.progress?.file && a?.progress?.offset === b?.progress?.offset
}

function agentIndex(id: string | undefined): string {
  return id === undefined ? 'main' : `subagent:${id}`
}

function agentKey(agent: Agent): string {
  return JSON.stringify(['agent', agent.id ?? null, agent.startTime])
}

function stepKey(agent: Agent, callId: string): string {
  return JSON.stringify(['step', agentKey(agent), callId])
}

class HookSession {
  constructor(
    private readonly log: LogHandle,
    private readonly state: State,
    private readonly host: HookHost,
    private readonly checkWrite: () => void,
    private readonly openLog: (runId: string, work: Work, workflow: string) => LogHandle,
    private readonly markDue: () => boolean
  ) {}

  private readonly taskLogs = new Map<number, LogHandle>()

  private ref(key: string, log: LogHandle = this.log): SpanParent {
    return { traceId: log.traceId, spanId: spanIdFor(log.runId, key) }
  }

  private end(
    name: string,
    key: string,
    parent: SpanParent | undefined,
    startTime: number,
    attributes: Attrs,
    log: LogHandle = this.log
  ): void {
    log.writeSpan(name, this.ref(key, log), parent, startTime, Math.max(startTime, Date.now()), attributes)
    this.checkWrite()
  }

  private superpowers(): SuperpowersState {
    this.state.superpowers ??= { pending: [], seats: {}, tasks: {} }
    return this.state.superpowers
  }

  /** The handle of a plan task's run, whose trace its agents and their steps share. */
  private taskLog(task: number): LogHandle | undefined {
    const known = this.taskLogs.get(task)
    if (known !== undefined) return known
    const open = this.state.superpowers?.tasks[task]
    if (open === undefined) return undefined
    const log = this.openLog(
      `${this.log.runId}-task-${task}`,
      { ref: `Task ${task}`, title: open.name },
      SUPERPOWERS_PROCESS
    )
    this.taskLogs.set(task, log)
    return log
  }

  private logOf(agent: Agent): LogHandle {
    if (agent.phase !== undefined) return this.phaseLog(String(agent.phase)) ?? this.log
    return (agent.task === undefined ? undefined : this.taskLog(agent.task)) ?? this.log
  }

  private parentOf(agent: Agent, log: LogHandle): SpanParent {
    return (agent.task !== undefined || agent.phase !== undefined) && agent.round !== undefined && log !== this.log
      ? this.ref(`round:${agent.round}`, log)
      : this.ref('run', log)
  }

  /** A dispatch from the main thread waits for its agent; a plan task's first implementer dispatch opens the task's run. */
  dispatched(callId: string, dispatch: Dispatch | undefined): void {
    const state = this.superpowers()
    let task = dispatch?.task
    let role = dispatch?.role
    if (dispatch?.role === SEATS.implementer && task !== undefined && dispatch.name !== undefined) {
      if (state.tasks[task] === undefined) this.openTask(task, dispatch.name)
    } else if (role !== undefined) {
      if (task === undefined) {
        const open = Object.entries(state.tasks).filter(([, entry]) => entry.ended !== true)
        // A review that names no task belongs to the one task open; with more, nothing is guessed.
        if (open.length === 1 && open[0] !== undefined) task = Number(open[0][0])
      }
      if (task === undefined || state.tasks[task] === undefined || state.tasks[task]?.ended === true) {
        role = undefined
        task = undefined
      }
    }
    state.pending = state.pending.filter((entry) => entry.callId !== callId)
    state.pending.push({
      callId,
      ...(role === undefined ? {} : { role }),
      ...(task === undefined ? {} : { task })
    })
    if (state.pending.length > 16) state.pending.shift()
  }

  /** The dispatch's call is over; whatever agent it started has been seated or never will be. */
  dispatchEnded(callId: string): void {
    const state = this.state.superpowers
    if (state !== undefined) state.pending = state.pending.filter((entry) => entry.callId !== callId)
  }

  /** The Superpowers version the session loaded a skill from: every plan task run after it carries it. */
  noteSuperpowersVersion(version: string | undefined): void {
    if (version !== undefined) this.superpowers().version = version
  }

  private openTask(task: number, name: string, startTime = Date.now()): void {
    const state = this.superpowers()
    state.tasks[task] = { name, startTime, round: 1, roundStart: startTime }
    const log = this.taskLog(task)
    if (log === undefined) return
    log.run.started({
      process: SUPERPOWERS_PROCESS,
      work: { ref: `Task ${task}`, title: name },
      startTime,
      ...(state.version === undefined ? {} : { processVersion: state.version })
    })
    this.checkWrite()
    log.round.started({ number: 1, key: 'round:1', startTime })
    this.checkWrite()
  }

  /** Keeps what a reviewer's hand-back message came to, for the verdict its stop will carry. */
  noteReply(id: string | undefined, reply: string | undefined): void {
    const agent = this.state.agents[agentIndex(id)]
    if (agent === undefined || agent.task === undefined || agent.seat === SEATS.implementer) return
    const role = agent.seat === SEATS.rereviewer ? SEATS.rereviewer : SEATS.reviewer
    const reading = readReview(reply, role)
    if (reading.verdict !== 'unknown') agent.review = reading
  }

  /** A task review's verdict ends its round; an approval ends the round green and the task's run ready. */
  concludeReview(id: string | undefined, reply: string | undefined): void {
    const agent = this.state.agents[agentIndex(id)]
    if (agent === undefined || agent.task === undefined) return
    if (agent.seat !== SEATS.reviewer && agent.seat !== SEATS.rereviewer) return
    const task = this.state.superpowers?.tasks[agent.task]
    const log = this.taskLog(agent.task)
    if (task === undefined || log === undefined || task.ended === true) return
    const fromReply = readReview(reply, agent.seat)
    const reading = fromReply.verdict === 'unknown' && agent.review !== undefined ? agent.review : fromReply
    log.review.verdicts({
      parent: this.ref(`round:${task.round}`, log),
      seats: [{ seat: agent.seat, verdict: reading.verdict }],
      blockingCount: reading.severities.filter(blocks).length,
      findings: reading.severities.map((severity, index) => ({
        id: String(index + 1),
        severity,
        place: '',
        blocking: blocks(severity),
        seat: agent.seat
      }))
    })
    this.checkWrite()
    if (reading.verdict === 'unknown') return
    const now = Math.max(task.roundStart, Date.now())
    const root = this.ref('run', log)
    const approved = reading.verdict === 'approve'
    this.end(
      spanName(S.round, task.round),
      `round:${task.round}`,
      root,
      task.roundStart,
      { [A.roundNumber]: task.round, [A.roundOutcome]: approved ? 'green' : 'changes_requested' },
      log
    )
    if (approved) {
      log.run.stopRuleMet({ rule: 'approved' })
      this.checkWrite()
      this.end(
        spanName(S.run, SUPERPOWERS_PROCESS),
        'run',
        undefined,
        task.startTime,
        {
          [A.operationName]: 'invoke_workflow',
          [A.runId]: log.runId,
          [A.processName]: SUPERPOWERS_PROCESS,
          [A.runRounds]: task.round,
          [A.runOutcome]: 'ready',
          [A.runTimeToGreenMs]: Math.max(0, now - task.startTime)
        },
        log
      )
      task.ended = true
      return
    }
    task.round += 1
    task.roundStart = now
    log.round.started({ number: task.round, key: `round:${task.round}`, startTime: now })
    this.checkWrite()
  }

  /**
   * Seats a subagent in the plan task whose brief its tool call names, when no dispatch seated it: the task's run is
   * opened by its first agent, at that agent's start.
   */
  bindBrief(id: string | undefined, brief: { task: number; name: string } | undefined): void {
    if (id === undefined || brief === undefined) return
    const agent = this.state.agents[agentIndex(id)]
    if (agent === undefined || agent.task !== undefined) return
    const state = this.superpowers()
    if (state.tasks[brief.task] === undefined) this.openTask(brief.task, brief.name, agent.startTime)
    const task = state.tasks[brief.task]
    if (task === undefined || task.ended === true) return
    agent.task = brief.task
    agent.round = task.round
    agent.briefSeated = true
  }

  /** A brief-seated agent's seat, from what its hand-back reads as; a dispatch-seated agent keeps its seat. */
  seatByReply(id: string | undefined, reply: string | undefined): void {
    const agent = this.state.agents[agentIndex(id)]
    if (agent?.briefSeated === true) agent.seat = seatFromReply(reply)
  }

  private readonly phaseLogs = new Map<string, LogHandle>()

  private gsd(): GsdState {
    this.state.gsd ??= { phases: {} }
    return this.state.gsd
  }

  /** The handle of a GSD phase's run, whose trace its agents and their steps share. */
  private phaseLog(phase: string): LogHandle | undefined {
    const known = this.phaseLogs.get(phase)
    if (known !== undefined) return known
    const open = this.state.gsd?.phases[phase]
    if (open === undefined) return undefined
    const log = this.openLog(
      `${this.log.runId}-phase-${phase}`,
      { ref: `Phase ${phase}`, title: open.name },
      GSD_PROCESS
    )
    this.phaseLogs.set(phase, log)
    return log
  }

  private openPhase(phase: string, dir: string, name: string, repoRoot: string, startTime: number): void {
    // What the phase's files already said before this run is not this run's verdict.
    const verification = phaseFile(repoRoot, dir, 'VERIFICATION')?.digest
    const review = phaseFile(repoRoot, dir, 'REVIEW')?.digest
    this.gsd().phases[phase] = {
      dir,
      name,
      startTime,
      round: 1,
      roundStart: startTime,
      ...(verification === undefined ? {} : { verification }),
      ...(review === undefined ? {} : { review })
    }
    const log = this.phaseLog(phase)
    if (log === undefined) return
    const version = gsdVersion(repoRoot)
    log.run.started({
      process: GSD_PROCESS,
      work: { ref: `Phase ${phase}`, title: name },
      startTime,
      ...(version === undefined ? {} : { processVersion: version })
    })
    this.checkWrite()
    log.round.started({ number: 1, key: 'round:1', startTime })
    this.checkWrite()
  }

  /**
   * A tool call that names a GSD phase's folder: the phase's run opens at the first call that writes in it, a GSD
   * agent working in exactly one open phase is seated in it, and once the call is done the phase's review and
   * verification files are read again. Reading a phase that is not open, as for context, opens nothing.
   */
  gsdTouched(id: string | undefined, tool: string, input: unknown, repoRoot: string, done: boolean): void {
    const named = phasesNamed(input)
    if (named.length === 0) return
    const written = phasesWritten(tool, input)
    const agent = this.state.agents[agentIndex(id)]
    const isOpen = (phase: string) => {
      const open = this.state.gsd?.phases[phase]
      return open !== undefined && open.ended !== true
    }
    for (const found of named) {
      if (this.state.gsd?.phases[found.phase] === undefined) {
        if (!written.has(found.phase)) continue
        // A subagent's phase starts with the agent; the main thread's with the write that opens it, not the session.
        const startTime = id === undefined ? Date.now() : (agent?.startTime ?? Date.now())
        this.openPhase(found.phase, found.dir, found.name, repoRoot, startTime)
      }
      const phase = this.state.gsd?.phases[found.phase]
      if (phase === undefined || phase.ended === true) continue
      if (
        id !== undefined &&
        agent !== undefined &&
        agent.phase === undefined &&
        agent.task === undefined &&
        agent.seat.startsWith('gsd-') &&
        named.filter((other) => isOpen(other.phase)).length === 1
      ) {
        agent.phase = found.phase
        agent.round = phase.round
      }
      if (done) this.gsdRead(found.phase, repoRoot)
    }
  }

  /** Reads every open phase's review and verification again: an agent's or a turn's end may follow a write. */
  gsdScan(repoRoot: string): void {
    for (const key of Object.keys(this.state.gsd?.phases ?? {})) this.gsdRead(key, repoRoot)
  }

  private gsdRead(number: string, repoRoot: string): void {
    const phase = this.state.gsd?.phases[number]
    if (phase === undefined || phase.ended === true) return
    const log = this.phaseLog(number)
    if (log === undefined) return
    const review = phaseFile(repoRoot, phase.dir, 'REVIEW')
    if (review !== undefined && review.digest !== phase.review) {
      phase.review = review.digest
      const reading = readCodeReview(review)
      if (reading !== undefined) {
        const seat = 'gsd-code-reviewer'
        log.review.verdicts({
          parent: this.ref(`round:${phase.round}`, log),
          seats: [{ seat, verdict: reading.verdict }],
          blockingCount: reading.severities.filter(blocks).length,
          findings: reading.severities.map((severity, index) => ({
            id: String(index + 1),
            severity,
            place: '',
            blocking: blocks(severity),
            seat
          }))
        })
        this.checkWrite()
      }
    }
    const verification = phaseFile(repoRoot, phase.dir, 'VERIFICATION')
    if (verification !== undefined && verification.digest !== phase.verification) {
      phase.verification = verification.digest
      const reading = readVerification(verification)
      if (reading !== undefined) this.endPhaseRound(phase, log, reading)
    }
  }

  /** A verification ends the phase's round: passed ends the phase green, gaps found go round again, a person ends it. */
  private endPhaseRound(phase: GsdState['phases'][string], log: LogHandle, reading: VerificationReading): void {
    log.review.verdicts({
      parent: this.ref(`round:${phase.round}`, log),
      seats: [{ seat: 'gsd-verifier', verdict: reading.verdict }],
      blockingCount: 0,
      findings: []
    })
    this.checkWrite()
    const now = Math.max(phase.roundStart, Date.now())
    this.end(
      spanName(S.round, phase.round),
      `round:${phase.round}`,
      this.ref('run', log),
      phase.roundStart,
      { [A.roundNumber]: phase.round, [A.roundOutcome]: reading.outcome },
      log
    )
    if (reading.outcome === 'changes_requested') {
      phase.round += 1
      phase.roundStart = now
      log.round.started({ number: phase.round, key: `round:${phase.round}`, startTime: now })
      this.checkWrite()
      return
    }
    const green = reading.outcome === 'green'
    log.run.stopRuleMet({ rule: green ? 'approved' : 'escalated' })
    this.checkWrite()
    this.end(
      spanName(S.run, GSD_PROCESS),
      'run',
      undefined,
      phase.startTime,
      {
        [A.operationName]: 'invoke_workflow',
        [A.runId]: log.runId,
        [A.processName]: GSD_PROCESS,
        [A.runRounds]: phase.round,
        [A.runOutcome]: green ? 'ready' : 'escalated',
        ...(green ? { [A.runTimeToGreenMs]: Math.max(0, now - phase.startTime) } : {})
      },
      log
    )
    phase.ended = true
  }

  startAgent(id: string | undefined, seat: string, model?: string): void {
    const index = agentIndex(id)
    if (this.state.agents[index] !== undefined) return
    const bound =
      id === undefined || this.state.superpowers === undefined ? undefined : bindAgent(this.state.superpowers, id)
    const task = bound === undefined ? undefined : this.state.superpowers?.tasks[bound.task]
    if (bound !== undefined && task !== undefined && task.ended !== true) seat = bound.role
    const routed = bound !== undefined && task !== undefined && task.ended !== true
    const startTime = Date.now()
    if (this.state.run === null) {
      this.state.run = startTime
      this.state.rootWritten = true
    } else if (this.state.run === undefined) {
      this.log.run.started({ process: this.host.name, startTime })
      this.checkWrite()
      this.state.run = startTime
    }
    const agent: Agent = {
      id,
      seat,
      model,
      startTime,
      steps: {},
      ...(routed && bound !== undefined && task !== undefined ? { task: bound.task, round: task.round } : {})
    }
    const log = this.logOf(agent)
    log.agent.sent({
      seat,
      ...(id === undefined ? {} : { id }),
      ...(model === undefined ? {} : { model }),
      ...(agent.round === undefined ? {} : { round: agent.round }),
      provider: this.host.provider,
      codingAgent: this.host.name,
      key: agentKey(agent),
      parent: this.parentOf(agent, log),
      startTime
    })
    this.checkWrite()
    this.state.agents[index] = agent
  }

  startStep(id: string | undefined, details: StepDetails): void {
    const agent = this.state.agents[agentIndex(id)]
    const index = `call:${details.callId}`
    if (agent === undefined || agent.steps[index] !== undefined) return
    const pending = Object.keys(agent.steps)
    if (pending.length >= 256 && pending[0] !== undefined) delete agent.steps[pending[0]]
    const startTime = Date.now()
    const { tool, callId, kind, target, linesAdded, linesRemoved } = details
    const log = this.logOf(agent)
    log.agent.stepStarted({
      tool,
      callId,
      kind,
      startTime,
      ...(target === undefined ? {} : { target }),
      ...(linesAdded === undefined ? {} : { linesAdded }),
      ...(linesRemoved === undefined ? {} : { linesRemoved }),
      key: stepKey(agent, callId),
      parent: this.ref(agentKey(agent), log)
    })
    this.checkWrite()
    agent.steps[index] = { ...details, startTime }
  }

  endStep(
    id: string | undefined,
    details: StepDetails,
    errorType?: string,
    exitCode?: number,
    duration?: number
  ): void {
    const { tool, callId } = details
    const agent = this.state.agents[agentIndex(id)]
    const index = `call:${callId}`
    const step = agent?.steps[index]
    if (agent === undefined || (step !== undefined && step.tool !== tool)) return
    const startTime = step?.startTime ?? Math.max(agent.startTime, Date.now() - (duration ?? 0))
    const log = this.logOf(agent)
    this.end(
      spanName(S.step, tool),
      stepKey(agent, callId),
      this.ref(agentKey(agent), log),
      startTime,
      {
        [A.operationName]: 'execute_tool',
        [A.toolName]: tool,
        [A.toolCallId]: callId,
        [A.stepKind]: details.kind,
        [A.stepTarget]: details.target,
        [A.stepLinesAdded]: details.linesAdded,
        [A.stepLinesRemoved]: details.linesRemoved,
        [A.errorType]: errorType,
        [A.stepExitCode]: exitCode
      },
      log
    )
    delete agent.steps[index]
  }

  clearSteps(id: string | undefined, calls?: ReadonlyArray<string>): void {
    const agent = this.state.agents[agentIndex(id)]
    if (!agent) return
    if (calls === undefined) {
      agent.steps = {}
    } else {
      for (const call of calls) delete agent.steps[`call:${call}`]
    }
  }

  /** Ends the agent's span; `model` names the model when the agent's start did not. */
  endAgent(id: string | undefined, tokens: UsageRecorded, model?: string): void {
    const index = agentIndex(id)
    const agent = this.state.agents[index]
    if (agent === undefined) return
    const log = this.logOf(agent)
    this.end(
      spanName(S.agent, agent.seat),
      agentKey(agent),
      this.parentOf(agent, log),
      agent.startTime,
      {
        [A.operationName]: 'invoke_agent',
        [A.agentId]: agent.id,
        [A.agentName]: agent.seat,
        [A.providerName]: this.host.provider,
        [A.codingAgent]: this.host.name,
        [A.requestModel]: agent.model ?? model,
        [A.usageInputTokens]: tokens.inputTokens,
        [A.usageOutputTokens]: tokens.outputTokens,
        [A.usageCacheReadInputTokens]: tokens.cacheReadInputTokens,
        [A.usageUnknownReason]: tokens.unknownReason,
        [A.usageCostUnknownReason]: tokens.costUnknownReason
      },
      log
    )
    delete this.state.agents[index]
  }

  /** Adds one model request's tokens to the agent; a request without usage leaves the agent's usage unknown. */
  addUsage(id: string | undefined, tokens: { input: number; output: number; cached: number } | undefined): void {
    const agent = this.state.agents[agentIndex(id)]
    if (agent === undefined) return
    const total = agent.usage ?? { inputTokens: 0, outputTokens: 0, cacheReadInputTokens: 0 }
    if (tokens === undefined) {
      total.unknownReason = 'usage_not_reported'
    } else {
      total.inputTokens += tokens.input
      total.outputTokens += tokens.output
      total.cacheReadInputTokens += tokens.cached
    }
    agent.usage = total
  }

  /** The usage an agent summed over its model requests, or a reason when none was reported. */
  summedUsage(id: string | undefined): UsageRecorded {
    const usage = this.state.agents[agentIndex(id)]?.usage
    if (usage === undefined) return { unknownReason: 'no_model_requests' }
    if (usage.unknownReason !== undefined) return { unknownReason: usage.unknownReason }
    return {
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
      cacheReadInputTokens: usage.cacheReadInputTokens,
      costUnknownReason: 'not_reported'
    }
  }

  /**
   * When the session began and the commit checked out then: work is saved once the session has moved past it. Only
   * the session's first start says so. A later start (a resume, a compaction, a Codex prompt) may come after the
   * session's own commit, so it never takes the head it reads as the start: a start that read no commit (a detached
   * head, or git too slow to answer) leaves the session with no start commit, never with its own work as one. A state
   * an earlier version wrote with a run but no start time began at its run's start.
   */
  noteStart(checked: CheckedOut | undefined): void {
    if (this.state.startedAt !== undefined) return
    if (this.state.run === undefined) {
      this.state.startedAt = Date.now()
      if (checked !== undefined) this.state.startCommit = checked.commit
    } else if (typeof this.state.run === 'number') {
      this.state.startedAt = this.state.run
    }
  }

  /**
   * Records the branch and commit checked out when a turn ends, once each time they change, when the commit is the
   * session's own work (`vinaya.change.saved` says work was saved): made by this repository's git user since the
   * session began (a Codex session starts a run each turn, so a turn's own start is not the session's), past the
   * commit it began on when its start read one, on a branch other than the default one. A pull, or a checkout of
   * someone else's pull request, moves the head but saves nothing. The pull request a run worked in is found later
   * from the branch, or from the commit.
   */
  noteBranch(checked: CheckedOut | undefined): boolean {
    if (checked === undefined || typeof this.state.run !== 'number') return false
    if (checked.commit === this.state.startCommit || checked.defaultBranch === true) return false
    // A minute of slack: git stores whole seconds and clocks of one machine still drift a little.
    const since = this.state.startedAt ?? this.state.run
    if (checked.own === undefined || checked.own.committedAt < since - 60_000) return false
    if (this.state.branch === checked.branch && this.state.commit === checked.commit) return false
    this.log.change.saved({ branch: checked.branch, commit: checked.commit })
    this.checkWrite()
    this.state.branch = checked.branch
    this.state.commit = checked.commit
    return true
  }

  /** The branch this run last recorded, if any. */
  get branch(): string | undefined {
    return this.state.branch
  }

  /** Whether this run is marked and the forge is due to be asked if its work ended; asked for, it is not due again for a while. */
  markCheckDue(): boolean {
    return this.markDue()
  }

  endRun(usage: UsageRecorded, model?: string): void {
    const startTime = this.state.run
    if (typeof startTime !== 'number') return
    this.endAgent(undefined, usage, model)
    if (!this.state.rootWritten) {
      this.end(spanName(S.run, this.host.name), 'run', undefined, startTime, {
        [A.operationName]: 'invoke_workflow',
        [A.runId]: this.log.runId,
        [A.processName]: this.host.name
      })
      this.state.rootWritten = true
    }
    this.state.run = null
  }
}
