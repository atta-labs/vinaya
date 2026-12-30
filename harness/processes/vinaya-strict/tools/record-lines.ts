/**
 * The one translation of a Log record into a terminal line. The shell follower (`vinaya task status --follow`, in
 * `./follow-records.ts`) and Mission Control's record reading (`./mission-control/reading.ts`) both read every record
 * through `translateRecord`, so for the same records they show the same words and the same marks.
 *
 * It is pure: a record and what the translation remembers of the records before it (plain data, `RecordMemory`) in,
 * the line and the memory after it out. It reads no clock, no file and no network, and imports no Node built-in, so
 * the reading can bundle it. A step's words come from the agent line's own wording (`renderNarratedUpdate`); every
 * other record's words are the Log's narration (`narrate`).
 */

import { ATTRIBUTE_NAMES as A, EVENT_NAMES as E, SPAN_NAMES as S } from '@attalabs/vinaya-log-sdk/catalogue'
import { agentSpanIdFor, type OtelRecord } from '@attalabs/vinaya-log-sdk/reader'
import { narrate } from '@attalabs/vinaya-log-sdk/narration'
import { spanIdFor } from '@attalabs/vinaya-log-sdk/ids'
import { type AgentLineMark, renderNarratedUpdate } from '@harness/kernel/adapters/agents/agent-line'
import type { ActionKind } from '@harness/kernel/adapters/agents/claude-code/loop-narration-claude'
import { lookupRole, registeredRoles } from '@harness/kernel/log/roles'
import type { Role } from '@harness/kernel/log/schema'
// The seats a line is titled with are Vinaya's Log roles: registered on import, as every reader of this file needs.
import '../integration/log/log-roles'

// --- stages -----------------------------------------------------------------

/** The stages a version-2 run moves between, each with the words a reader sees. */
export const STAGES = {
  develop: 'develop',
  local_checks: 'local checks',
  review: 'review',
  ready_push: 'ready push',
  focused_checks: 'focused checks at ready',
  pr_opened: 'pull request opened',
  required_ci: 'waiting on required CI',
  waiting_merge: 'waiting for merge',
  paused_developer: 'paused for the Developer',
  paused_operator: 'paused for the Operator',
  paused_principal: 'paused for the Principal'
} as const

export type Stage = keyof typeof STAGES

/** Who must act on a paused stage. */
export const PAUSED_STAGE_ACTOR: Readonly<Partial<Record<Stage, string>>> = {
  paused_developer: 'the Developer',
  paused_operator: 'the Operator',
  paused_principal: 'the Principal'
}

export function isStage(value: unknown): value is Stage {
  return typeof value === 'string' && Object.hasOwn(STAGES, value)
}

/** A stage change's words: its round, its stage and, for a paused stage, the reason and who must act. */
export function stageWords(change: { round: number | string; stage: Stage; reason?: string }): string {
  const actor = PAUSED_STAGE_ACTOR[change.stage]
  const parts = [`Round ${change.round}`, STAGES[change.stage]]
  if (actor !== undefined) parts.push(change.reason ?? 'no reason recorded', `${actor} must act`)
  return parts.join(' · ')
}

/** How often a lasting stage is reported, in minutes. */
export const STILL_IN_STAGE_EVERY_MINUTES = 5

/** The words both the shell follower and the Brain use when a stage lasts. */
export function stillInStageWords(stage: Stage, round: number, minutes: number): string {
  return `Still in ${STAGES[stage]} (round ${round}) after ${minutes}m`
}

// --- the lines --------------------------------------------------------------

/** A record as the shell follower renders it: a primary line, or a run's reset. */
export type FollowLine =
  | {
      kind: 'primary'
      at: number
      meta: Record<string, string | true>
      mark: AgentLineMark
      label: string
      words: string
      role?: Role
      details?: string[]
      endsStage?: boolean
      run?: string
    }
  | { kind: 'reset'; run: string }

/**
 * A record as one terminal line: its recorded time (milliseconds), its mark, its seat (the seat's title, `Loop` for
 * the loop's own lines), its round (`null` when the record names none), its words and, for a failed step, the first
 * error line it recorded. Every text is escaped as the shell view escapes it.
 */
export type TerminalLine = {
  at: number
  mark: AgentLineMark
  seat: string
  round: number | null
  words: string
  detail: string | null
}

export type RecordTranslation = {
  /** The line the shell follower renders. */
  line: FollowLine
  /** For a step's start or finish, the step's own call id. */
  call?: string
  /** The same record as a terminal line; `null` for a record the terminal prints nothing for (a run's reset). */
  terminal: TerminalLine | null
}

/**
 * What the translation remembers of the records before: each run's agents with their seats, each run's id, the seat
 * of each open step, the confidence and check records a round end reads, and each run's newest pause reason.
 */
export type RecordMemory = {
  readonly agents: Readonly<Record<string, Readonly<Record<string, string>>>>
  readonly runIds: Readonly<Record<string, string>>
  readonly stepSeats: Readonly<Record<string, string>>
  readonly earlier: Readonly<Record<string, readonly OtelRecord[]>>
  readonly pauseReasons: Readonly<Record<string, string>>
}

export function emptyRecordMemory(): RecordMemory {
  return { agents: {}, runIds: {}, stepSeats: {}, earlier: {}, pauseReasons: {} }
}

const marks: Record<NonNullable<ReturnType<typeof narrate>>['kind'], AgentLineMark> = {
  starting: 'round',
  working: 'working',
  done: 'done',
  failed: 'failed',
  waiting: 'waiting',
  paused: 'waiting',
  blocked: 'waiting',
  information: 'working'
}
const actionKinds: ReadonlySet<string> = new Set([
  'reading',
  'searching',
  'editing',
  'creating',
  'removing',
  'running_tests',
  'type_checking',
  'git',
  'github',
  'tool_request',
  'skill',
  'fetching',
  'delegating',
  'reporting',
  'running',
  'checking',
  'publishing',
  'working'
])

const word = (value: unknown): string | undefined => (typeof value === 'string' && value !== '' ? value : undefined)
const count = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : undefined

/** The line counts a step's start recorded, in the live line's fields: an edit's two counts, a created file's one. */
function lineCounts(
  kind: ActionKind,
  added: unknown,
  removed: unknown
): { added?: number; removed?: number; lines?: number } {
  const a = count(added)
  const r = count(removed)
  if (kind === 'editing' && a !== undefined && r !== undefined) return { added: a, removed: r }
  if (kind === 'creating' && a !== undefined) return { lines: a }
  return {}
}
const timeOf = (record: OtelRecord): number => Number(BigInt(record.time) / 1_000_000n)
const own = <T>(table: Readonly<Record<string, T>>, key: string): T | undefined =>
  Object.hasOwn(table, key) ? table[key] : undefined

export const spanNamed = (record: OtelRecord, name: string): boolean =>
  record.kind === 'span' && (record.name === name || record.name.startsWith(`${name} `))

/** Text as the shell view prints it: every control character, and each line or paragraph separator, escaped. */
export function terminalText(text: string): string {
  return Array.from(text, (character) => {
    const code = character.codePointAt(0) ?? 0
    return code < 32 || (code >= 127 && code <= 159) || code === 0x2028 || code === 0x2029
      ? `\\u${code.toString(16).padStart(4, '0')}`
      : character
  }).join('')
}

function seatNames(): Record<string, NonNullable<ReturnType<typeof lookupRole>>> {
  return Object.fromEntries(
    registeredRoles().flatMap((name) => {
      const role = lookupRole(name)
      return role === undefined ? [] : [[name, role] as const]
    })
  )
}

/** The seat a record belongs to: its own recorded seat, else its parent agent's, else the agent whose step it is. */
function seatOf(memory: RecordMemory, record: OtelRecord, call: string | undefined): Role | undefined {
  const a = record.attributes
  const direct = word(a[A.agentName]) ?? word(a[A.seat])
  if (direct !== undefined && lookupRole(direct)) return direct as Role
  const runAgents = own(memory.agents, record.traceId)
  if (record.parentSpanId !== null) {
    for (const [effect, role] of Object.entries(runAgents ?? {})) {
      const runId = own(memory.runIds, record.traceId)
      if (runId && agentSpanIdFor(runId, effect) === record.parentSpanId) return role as Role
    }
  }
  const runId = word(a[A.runId])
  if (runAgents && call && runId) {
    for (const [effect, role] of Object.entries(runAgents)) {
      if (spanIdFor(runId, `step:${effect}:${call}`) === record.spanId) return role as Role
    }
  }
  return undefined
}

/** The memory after an agent's start or end: the agent's seat, and its run's id. Any other record changes nothing. */
export function rememberAgent(memory: RecordMemory, record: OtelRecord): RecordMemory {
  if (record.attributes[A.provenance] === 'reported') return memory
  if (record.name !== E.agentStarted && !spanNamed(record, S.agent)) return memory
  const id = word(record.attributes[A.agentId])
  const role = seatOf(memory, record, undefined)
  const runId = word(record.attributes[A.runId])
  let next = memory
  if (runId && own(next.runIds, record.traceId) !== runId) {
    next = { ...next, runIds: { ...next.runIds, [record.traceId]: runId } }
  }
  if (!id || !role) return next
  const run = own(next.agents, record.traceId) ?? {}
  if (own(run, id) === role) return next
  return { ...next, agents: { ...next.agents, [record.traceId]: { ...run, [id]: role } } }
}

type PrimaryLine = Extract<FollowLine, { kind: 'primary' }>

function terminalOf(line: PrimaryLine, round: number | null, words: string, detail?: string): TerminalLine {
  return {
    at: line.at,
    mark: line.mark,
    seat: terminalText(line.label),
    round,
    words: terminalText(words),
    detail: detail === undefined ? null : terminalText(detail)
  }
}

/**
 * One record as a line, with the memory after it; no translation for a record with no wording. Read every record of a
 * batch through `rememberAgent` before translating, so a step finds the agent it runs under.
 */
export function translateRecord(
  memory: RecordMemory,
  record: OtelRecord
): { memory: RecordMemory; translation?: RecordTranslation } {
  const a = record.attributes
  const at = timeOf(record)
  const round = a[A.roundNumber] ?? a[A.round]
  const roundNumber = typeof round === 'number' && Number.isInteger(round) ? round : null
  // A reported record is never governed loop activity: no banner, no loop narration, no run reset, only a marked line.
  if (a[A.provenance] === 'reported') {
    const line: PrimaryLine = {
      kind: 'primary',
      at,
      mark: 'working',
      label: 'Reported',
      words: `${record.name} (reported, not governed)`,
      meta: {}
    }
    return { memory, translation: { line, terminal: terminalOf(line, roundNumber, line.words) } }
  }
  if (record.name === E.runStarted || record.name === E.cancelled) {
    return { memory, translation: { line: { kind: 'reset', run: record.traceId }, terminal: null } }
  }
  let next = memory
  if (record.name === E.pauseStarted) {
    const reason = word(a[A.pauseWhy])
    if (reason) next = { ...next, pauseReasons: { ...next.pauseReasons, [record.traceId]: reason } }
  }
  const stage = a[A.stageTo]
  if (record.name === E.stageChanged && isStage(stage) && typeof round === 'number') {
    const reason = word(a[A.pauseWhy]) ?? own(next.pauseReasons, record.traceId)
    const kept: { reason: string } | Record<string, never> = stage.startsWith('paused_') && reason ? { reason } : {}
    const line: PrimaryLine = {
      kind: 'primary',
      at,
      mark: 'round',
      label: 'Loop',
      words: '',
      run: record.traceId,
      meta: { stage, round: String(round), ...kept }
    }
    // The follower's banner, without the typical stage length it reads from its own machine's driver logs.
    const banner = `━━ ${stageWords({ round, stage, ...kept })} ━━`
    return { memory: next, translation: { line, terminal: terminalOf(line, roundNumber, banner) } }
  }
  if (record.name === E.stepStarted || spanNamed(record, S.step)) {
    const call = word(a[A.toolCallId])
    const recordedKind = word(a[A.stepKind])
    const subject = word(a[A.stepTarget]) ?? word(a[A.toolName])
    if (!call || !recordedKind || !subject) return { memory: next }
    const kind = actionKinds.has(recordedKind) ? (recordedKind as ActionKind) : 'working'
    const key = `${record.traceId}/${record.spanId}`
    const role = seatOf(next, record, call) ?? (own(next.stepSeats, key) as Role | undefined)
    if (record.kind === 'span') {
      if (Object.hasOwn(next.stepSeats, key)) {
        const { [key]: _closed, ...open } = next.stepSeats
        next = { ...next, stepSeats: open }
      }
    } else if (role) next = { ...next, stepSeats: { ...next.stepSeats, [key]: role } }
    const errorType = word(a[A.errorType])
    const confidence = a[A.confidence]
    const errorLine = word(a[A.stepErrorLine])
    const failedCount = /^(\d+) failed$/.exec(errorLine ?? '')?.[1]
    const parts =
      record.kind === 'span'
        ? renderNarratedUpdate({
            type: 'result',
            id: call,
            kind,
            subject,
            ok: errorType === undefined,
            durationMs: Number(BigInt(record.time) - BigInt(record.startTime ?? record.time)) / 1_000_000,
            ...(failedCount !== undefined ? { failedTests: Number(failedCount) } : {})
          })
        : renderNarratedUpdate({
            type: 'action',
            id: call,
            kind,
            subject,
            at,
            ...lineCounts(kind, a[A.stepLinesAdded], a[A.stepLinesRemoved]),
            ...(kind === 'reporting' && typeof confidence === 'number' ? { confidence } : {})
          })
    const line: PrimaryLine = {
      kind: 'primary',
      at,
      label: (role && lookupRole(role)?.title) || 'Agent',
      mark: parts.mark,
      words: parts.words,
      meta: { call: `${record.traceId}/${call}` },
      details: [],
      ...(role ? { role } : {})
    }
    // A failed step's first error line rides beneath it on the terminal; the follower's own line is unchanged.
    const exitCode = a[A.stepExitCode]
    const exit = typeof exitCode === 'number' && Number.isInteger(exitCode) ? `exit ${exitCode}` : undefined
    const failure = [exit, errorLine].filter((part) => part !== undefined).join(' · ')
    const detail = record.kind === 'span' && errorType !== undefined && failure !== '' ? failure : undefined
    return { memory: next, translation: { line, call, terminal: terminalOf(line, roundNumber, line.words, detail) } }
  }
  const history = own(next.earlier, record.traceId) ?? []
  const narration = narrate(record, seatNames(), history)
  if (record.name === E.confidenceStated || record.name === E.checkRead) {
    next = { ...next, earlier: { ...next.earlier, [record.traceId]: [...history, record] } }
  }
  if (!narration) return { memory: next }
  const line: PrimaryLine = {
    kind: 'primary',
    at,
    label: 'Loop',
    mark: marks[narration.kind],
    words: narration.text,
    meta: {},
    run: record.traceId,
    endsStage: record.name === E.exited
  }
  return { memory: next, translation: { line, terminal: terminalOf(line, roundNumber, line.words) } }
}
