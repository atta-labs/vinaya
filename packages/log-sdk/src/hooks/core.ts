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
const agentState = z
  .object({
    id: z.string().optional(),
    seat: z.string(),
    model: z.string().optional(),
    startTime: count,
    steps: z.record(stepState)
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

function load(path: string): State {
  let fd: number
  try {
    fd = openRegularFile(path)
  } catch (error) {
    if (errno(error) === 'ENOENT') return { agents: {} }
    throw error
  }
  try {
    return sessionState.parse(JSON.parse(readFileSync(fd, 'utf8')))
  } finally {
    closeSync(fd)
  }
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
  record: (session: HookSession) => void | Promise<void>,
  options: { resume?: boolean; end?: boolean } = {}
): Promise<void> {
  const resolved = resolveSettings(location)
  if (!resolved.ok || resolved.settings.logs === false) return
  const folder = copyFolder({ ...location, repository: location.repository, settings: resolved.settings })
  const directory = join(folder, '.hook-state')
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  if (realpathSync(directory) !== directory) throw new Error('unsafe hook state directory')
  const path = join(directory, `${runId}.json`)
  const release = await acquireHookLock(join(directory, `${runId}.locks`), options.end ? 300 : 1500)
  try {
    const state = load(path)
    if (state.run === null && !options.resume) return
    const before = JSON.stringify(state)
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
        await record(
          new HookSession(handle, state, host, () => {
            if (failed) throw new Error('hook record could not be written')
          })
        )
      }
    } finally {
      await handle.shutdown()
      const after = JSON.stringify(state)
      if (after !== before) save(path, after)
    }
  } finally {
    release()
  }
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
    if (agent === undefined || agent.steps[index] !== undefined || Object.keys(agent.steps).length >= 256) return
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

  endStep(id: string | undefined, tool: string, callId: string, errorType?: string, exitCode?: number): void {
    const agent = this.state.agents[agentIndex(id)]
    const index = `call:${callId}`
    const step = agent?.steps[index]
    if (agent === undefined || step === undefined || step.tool !== tool) return
    this.end(spanName(S.step, step.tool), stepKey(agent, step.callId), this.ref(agentKey(agent)), step.startTime, {
      [A.operationName]: 'execute_tool',
      [A.toolName]: step.tool,
      [A.toolCallId]: step.callId,
      [A.stepKind]: step.kind,
      [A.stepTarget]: step.target,
      [A.stepLinesAdded]: step.linesAdded,
      [A.stepLinesRemoved]: step.linesRemoved,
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

  async endRun(readMain: (offset: number) => Promise<{ usage: UsageRecorded; offset?: number }>): Promise<void> {
    const startTime = this.state.run
    if (typeof startTime !== 'number') return
    if (this.state.agents.main !== undefined) {
      const result = await readMain(this.state.mainTranscriptOffset ?? 0)
      this.endAgent(undefined, result.usage)
      if (result.offset !== undefined) this.state.mainTranscriptOffset = result.offset
    }
    for (const agent of Object.values(this.state.agents)) {
      this.endAgent(agent.id, { unknownReason: 'missing_subagent_stop' })
    }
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
