import { randomUUID } from 'node:crypto'
import {
  closeSync,
  constants,
  fstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync
} from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { ATTRIBUTE_NAMES as A, SPAN_NAMES as S, spanName } from '../contract/catalogue.js'
import { type SpanParent, spanIdFor, traceIdFor } from '../contract/ids.js'
import { copyFolder } from '../local-copy/file-exporters.js'
import type { UsageRecorded } from '../writer/agent.js'
import type { Attrs } from '../writer/attributes.js'
import { connectHookWriter, type LogHandle } from '../writer/connect.js'
import { resolveSettings } from '../writer/settings.js'
import { acquireHookLock } from './lock.js'
import type { TranscriptProgress, TranscriptResult } from './transcript.js'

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
    cacheReadInputTokens: count.optional()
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
    usage: usageState.optional()
  })
  .strict()

const sessionState = z
  .object({
    run: count.nullable().optional(),
    rootWritten: z.boolean().optional(),
    mainTranscriptOffset: count.optional(),
    agents: z.record(agentState)
  })
  .strict()
  .refine((state) => typeof state.run === 'number' || Object.keys(state.agents).length === 0)

type State = z.infer<typeof sessionState>
type Agent = z.infer<typeof agentState>
export type StepDetails = z.infer<typeof stepDetails>
type Location = { repoRoot: string; repository?: string }
type HookHost = { name: string; provider: string }

export function hookRunId(host: string, sessionId: string): string {
  return `${host}-${traceIdFor(sessionId)}`
}

function errno(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException).code
}

export function openRegularFile(path: string): number {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW)
  try {
    if (!fstatSync(fd).isFile()) throw new Error('expected a regular file')
    return fd
  } catch (error) {
    closeSync(fd)
    throw error
  }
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
    return JSON.parse(readFileSync(fd, 'utf8'))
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

export async function withHookSession(
  runId: string,
  location: Location,
  host: HookHost,
  record: (session: HookSession, usage: UsageRecorded) => void,
  options: {
    resume?: boolean
    end?: boolean
    agentId?: string | undefined
    transcript?: (offset: number, progress?: TranscriptProgress) => Promise<TranscriptResult>
  } = {}
): Promise<void> {
  const resolved = resolveSettings(location)
  if (!resolved.ok || resolved.settings.logs === false) return
  const folder = copyFolder({ ...location, repository: location.repository, settings: resolved.settings })
  const directory = join(folder, '.hook-state')
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  if (realpathSync(directory) !== directory) throw new Error('unsafe hook state directory')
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
    const handle = connectHookWriter(
      {
        ...location,
        runId,
        processName: host.name,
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
            new HookSession(handle, state, host, () => {
              if (failed) throw new Error('hook record could not be written')
            }),
            usage
          )
        if (shard === undefined && options.end && sameProgress && result?.offset !== undefined) {
          state.mainTranscriptOffset = result.offset
        }
      }
    } finally {
      await handle.shutdown()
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
    private readonly checkWrite: () => void
  ) {}

  private ref(key: string): SpanParent {
    return { traceId: this.log.traceId, spanId: spanIdFor(this.log.runId, key) }
  }

  private end(name: string, key: string, parent: SpanParent | undefined, startTime: number, attributes: Attrs): void {
    this.log.writeSpan(name, this.ref(key), parent, startTime, Math.max(startTime, Date.now()), attributes)
    this.checkWrite()
  }

  startAgent(id: string | undefined, seat: string, model?: string): void {
    const index = agentIndex(id)
    if (this.state.agents[index] !== undefined) return
    const startTime = Date.now()
    if (this.state.run === null) {
      this.state.run = startTime
      this.state.rootWritten = true
    } else if (this.state.run === undefined) {
      this.log.run.started({ process: this.host.name, startTime })
      this.checkWrite()
      this.state.run = startTime
    }
    const agent = { id, seat, model, startTime, steps: {} }
    this.log.agent.sent({
      seat,
      ...(id === undefined ? {} : { id }),
      ...(model === undefined ? {} : { model }),
      provider: this.host.provider,
      codingAgent: this.host.name,
      key: agentKey(agent),
      parent: this.ref('run'),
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
    this.log.agent.stepStarted({
      tool,
      callId,
      kind,
      startTime,
      ...(target === undefined ? {} : { target }),
      ...(linesAdded === undefined ? {} : { linesAdded }),
      ...(linesRemoved === undefined ? {} : { linesRemoved }),
      key: stepKey(agent, callId),
      parent: this.ref(agentKey(agent))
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
    this.end(spanName(S.step, tool), stepKey(agent, callId), this.ref(agentKey(agent)), startTime, {
      [A.operationName]: 'execute_tool',
      [A.toolName]: tool,
      [A.toolCallId]: callId,
      [A.stepKind]: details.kind,
      [A.stepTarget]: details.target,
      [A.stepLinesAdded]: details.linesAdded,
      [A.stepLinesRemoved]: details.linesRemoved,
      [A.errorType]: errorType,
      [A.stepExitCode]: exitCode
    })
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

  endAgent(id: string | undefined, tokens: UsageRecorded): void {
    const index = agentIndex(id)
    const agent = this.state.agents[index]
    if (agent === undefined) return
    this.end(spanName(S.agent, agent.seat), agentKey(agent), this.ref('run'), agent.startTime, {
      [A.operationName]: 'invoke_agent',
      [A.agentId]: agent.id,
      [A.agentName]: agent.seat,
      [A.providerName]: this.host.provider,
      [A.codingAgent]: this.host.name,
      [A.requestModel]: agent.model,
      [A.usageInputTokens]: tokens.inputTokens,
      [A.usageOutputTokens]: tokens.outputTokens,
      [A.usageCacheReadInputTokens]: tokens.cacheReadInputTokens,
      [A.usageUnknownReason]: tokens.unknownReason,
      [A.usageCostUnknownReason]: tokens.costUnknownReason
    })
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

  endRun(usage: UsageRecorded): void {
    const startTime = this.state.run
    if (typeof startTime !== 'number') return
    this.endAgent(undefined, usage)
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
