import { readdir } from 'node:fs/promises'
import {
  agentSpanIdFor,
  ATTRIBUTE_NAMES as A,
  createFolderSource,
  createReader,
  EVENT_NAMES as E,
  narrate,
  type OtelRecord,
  type ReaderUpdate,
  SPAN_NAMES as S,
  spanIdFor
} from '@attalabs/vinaya-log-sdk'
import { isProgressLine } from '@harness/kernel/gates/ring0-hooks/pre-push/push-progress.js'
import { type AgentLineMark, renderNarratedUpdate } from '@harness/kernel/adapters/agents/agent-line.js'
import type { ActionKind } from '@harness/kernel/adapters/agents/claude-code/loop-narration-claude.js'
import { lookupRole, registeredRoles } from '@harness/kernel/log/roles.js'
import type { Role } from '@harness/kernel/log/schema.js'
import {
  createFollowRenderer,
  type DriverLogLine,
  type FollowViewOptions,
  isStage,
  parseDriverLogLine
} from './follow-view.js'

type RunReader = { pull: () => Promise<ReaderUpdate> }

/**
 * Follow each matching run from the beginning, keeping its reader across polls.
 *
 * A discovery lists the folder and reads each run not yet known to belong to the task. A run it finds
 * matching moves to the poll, which owns it from then on, together with the records of that first read.
 * A poll reads only the runs already matched, so it never waits for a discovery.
 */
export function readTaskRuns(
  folder: string,
  issue: number,
  home: string,
  makeReader: (runId: string) => RunReader = (runId) =>
    // A Log SDK writer numbers its records from 1; a converted earlier writer from 0 reads as early, not missing.
    createReader(createFolderSource({ folder, runId, home }), { home, patience: 1, firstSequence: 1 })
) {
  const undecided = new Map<string, { reader: RunReader; gaps: ReaderUpdate['gaps'] }>()
  const seen = new Set<string>()
  const matched: RunReader[] = []
  let handedOver: { run: RunReader; records: OtelRecord[]; gaps: ReaderUpdate['gaps'] }[] = []
  const discover = async (): Promise<void> => {
    const names = await readdir(folder).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return []
      throw error
    })
    for (const name of names) {
      const runId = /^([A-Za-z0-9][A-Za-z0-9._-]*)~[A-Za-z0-9._-]+~\d{12}\.(?:logs|traces)\.jsonl$/.exec(name)?.[1]
      if (!runId || runId.includes('..') || seen.has(runId)) continue
      seen.add(runId)
      undecided.set(runId, { reader: makeReader(runId), gaps: [] })
    }
    for (const [runId, run] of [...undecided]) {
      const update = await run.reader.pull()
      // A run's work reference is fixed. An empty or torn first write can be retried.
      const refs = update.records.map((record) => record.attributes[A.workRef]).filter((ref) => ref != null)
      if (refs.length === 0) {
        run.gaps.push(...update.gaps)
        continue
      }
      undecided.delete(runId)
      if (refs.includes(String(issue)))
        handedOver.push({ run: run.reader, records: update.records, gaps: [...run.gaps, ...update.gaps] })
    }
  }
  const poll = async (): Promise<Pick<ReaderUpdate, 'records' | 'gaps'> | null> => {
    const batches: OtelRecord[][] = []
    const gaps: ReaderUpdate['gaps'] = []
    const arrived = handedOver
    handedOver = []
    for (const hand of arrived) {
      matched.push(hand.run)
      if (hand.records.length > 0) batches.push(hand.records)
      gaps.push(...hand.gaps)
    }
    const fresh = new Set(arrived.map((hand) => hand.run))
    for (const run of matched) {
      if (fresh.has(run)) continue
      const update = await run.pull()
      if (update.records.length > 0) batches.push(update.records)
      gaps.push(...update.gaps)
    }
    return matched.length > 0 ? { records: mergeRuns(batches), gaps } : null
  }
  return {
    discover,
    poll,
    /** One discovery, then one poll. */
    async pull(): Promise<Pick<ReaderUpdate, 'records' | 'gaps'> | null> {
      await discover()
      return poll()
    }
  }
}

/** Interleave runs without undoing the SDK's per-run ordering. */
function mergeRuns(batches: OtelRecord[][]): OtelRecord[] {
  const positions = batches.map(() => 0)
  const output: OtelRecord[] = []
  for (;;) {
    let next: OtelRecord | undefined
    let from = 0
    for (const [i, batch] of batches.entries()) {
      const candidate = batch[positions[i] ?? 0]
      if (candidate && (!next || BigInt(candidate.time) < BigInt(next.time))) {
        next = candidate
        from = i
      }
    }
    if (!next) return output
    output.push(next)
    positions[from] = (positions[from] ?? 0) + 1
  }
}

/** Two time-ordered line lists as one, each list keeping its own order; a line with no time stays where it is. */
function inTimeOrder(first: DriverLogLine[], second: DriverLogLine[]): DriverLogLine[] {
  const at = (line: DriverLogLine | undefined): number =>
    line !== undefined && 'at' in line ? line.at : Number.NEGATIVE_INFINITY
  const out: DriverLogLine[] = []
  let i = 0
  let j = 0
  while (i < first.length || j < second.length) {
    if (j >= second.length || (i < first.length && at(first[i]) <= at(second[j]))) out.push(first[i++] as DriverLogLine)
    else out.push(second[j++] as DriverLogLine)
  }
  return out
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
const timeOf = (record: OtelRecord): number => Number(BigInt(record.time) / 1_000_000n)
const spanNamed = (record: OtelRecord, name: string): boolean =>
  record.kind === 'span' && (record.name === name || record.name.startsWith(`${name} `))

type Primary = Extract<DriverLogLine, { kind: 'primary' }>
type Step = { call: string; line: Primary }
type Detail = { at: number; call?: string; label: string; text: string; poll: number }

function terminalText(text: string): string {
  return Array.from(text, (character) => {
    const code = character.codePointAt(0) ?? 0
    return code < 32 || (code >= 127 && code <= 159) || code === 0x2028 || code === 0x2029
      ? `\\u${code.toString(16).padStart(4, '0')}`
      : character
  }).join('')
}

function escapeRecordLine(line: DriverLogLine): DriverLogLine {
  if (line.kind === 'primary') {
    return {
      ...line,
      words: terminalText(line.words),
      label: terminalText(line.label),
      ...(line.details ? { details: line.details.map(terminalText) } : {}),
      ...(typeof line.meta.reason === 'string'
        ? { meta: { ...line.meta, reason: terminalText(line.meta.reason) } }
        : {})
    }
  }
  if (line.kind === 'runner' || line.kind === 'step-detail') return { ...line, text: terminalText(line.text) }
  return line
}

export function createRecordFollow(options: FollowViewOptions) {
  const renderer = createFollowRenderer(options)
  const seatNames = Object.fromEntries(
    registeredRoles().flatMap((name) => {
      const role = lookupRole(name)
      return role === undefined ? [] : [[name, role] as const]
    })
  )
  const agents = new Map<string, Map<string, string>>()
  const agentsRunIds = new Map<string, string>()
  const stepSeats = new Map<string, Role>()
  const earlier = new Map<string, OtelRecord[]>()
  const pauseReasons = new Map<string, string>()
  const previousSteps: Step[] = []
  let pending: Detail[] = []
  let owner: Primary | undefined
  let poll = 0
  // A runner that records no steps (the Engine today) still writes them to the driver log: those lines stand in
  // until a step record is seen. A live line waits one poll, so a step whose record is only late prints once.
  const titleRoles = new Map<string, Role>(
    registeredRoles().flatMap((name) => {
      const role = lookupRole(name)
      return role === undefined ? [] : [[role.title, name as Role] as const]
    })
  )
  let stepRecordsSeen = false
  let waitingSteps: { step: Step; poll: number }[] = []
  const recordedPushes = new Set<string>()
  let waitingProgress: Extract<DriverLogLine, { kind: 'runner' }>[] = []

  function driverStep(line: Primary): Step | undefined {
    const call = word(line.meta.call)
    const role = titleRoles.get(line.label)
    if (!call || !role) return undefined
    return { call, line: { ...line, role, details: [] } }
  }

  function seat(record: OtelRecord, call: string | undefined): Role | undefined {
    const a = record.attributes
    const direct = word(a[A.agentName]) ?? word(a[A.seat])
    if (direct !== undefined && lookupRole(direct)) return direct as Role
    if (record.parentSpanId !== null) {
      for (const [effect, role] of agents.get(record.traceId) ?? []) {
        const runId = agentsRunIds.get(record.traceId)
        if (runId && agentSpanIdFor(runId, effect) === record.parentSpanId) return role as Role
      }
    }
    const runAgents = agents.get(record.traceId)
    const runId = word(a[A.runId])
    if (runAgents && call && runId) {
      for (const [effect, role] of runAgents) {
        if (spanIdFor(runId, `step:${effect}:${call}`) === record.spanId) return role as Role
      }
    }
    return undefined
  }

  function translate(record: OtelRecord): { line: DriverLogLine; step?: Step } | undefined {
    const a = record.attributes
    const at = timeOf(record)
    const round = a[A.roundNumber] ?? a[A.round]
    // A reported record is never governed loop activity: no banner, no loop narration, no run reset, only a marked line.
    if (a[A.provenance] === 'reported') {
      return {
        line: {
          kind: 'primary',
          at,
          mark: 'working',
          label: 'Reported',
          words: `${record.name} (reported, not governed)`,
          meta: {}
        }
      }
    }
    if (record.name === E.runStarted || record.name === E.cancelled) {
      return { line: { kind: 'reset', run: record.traceId } }
    }
    if (record.name === E.pauseStarted) {
      const reason = word(a[A.pauseWhy])
      if (reason) pauseReasons.set(record.traceId, reason)
    }
    const stage = a[A.stageTo]
    if (record.name === E.stageChanged && isStage(stage) && typeof round === 'number') {
      const reason = word(a[A.pauseWhy]) ?? pauseReasons.get(record.traceId)
      return {
        line: {
          kind: 'primary',
          at,
          mark: 'round',
          label: 'Loop',
          words: '',
          run: record.traceId,
          meta: {
            stage,
            round: String(round),
            ...(stage.startsWith('paused_') && reason ? { reason } : {})
          }
        }
      }
    }
    if (record.name === E.stepStarted || spanNamed(record, S.step)) {
      const call = word(a[A.toolCallId])
      const recordedKind = word(a[A.stepKind])
      const subject = word(a[A.stepTarget]) ?? word(a[A.toolName])
      if (!call || !recordedKind || !subject) return undefined
      const kind = actionKinds.has(recordedKind) ? (recordedKind as ActionKind) : 'working'
      const key = `${record.traceId}/${record.spanId}`
      const role = seat(record, call) ?? stepSeats.get(key)
      if (record.kind === 'span') stepSeats.delete(key)
      else if (role) stepSeats.set(key, role)
      const errorType = word(a[A.errorType])
      const confidence = a[A.confidence]
      const failedCount = /^(\d+) failed$/.exec(word(a[A.stepErrorLine]) ?? '')?.[1]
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
              ...(kind === 'reporting' && typeof confidence === 'number' ? { confidence } : {})
            })
      const line: Primary = {
        kind: 'primary',
        at,
        label: (role && lookupRole(role)?.title) || 'Agent',
        mark: parts.mark,
        words: parts.words,
        meta: { call: `${record.traceId}/${call}` },
        details: [],
        ...(role ? { role } : {})
      }
      return { line, step: { call, line } }
    }
    const history = earlier.get(record.traceId) ?? []
    const narration = narrate(record, seatNames, history)
    if (record.name === E.confidenceStated || record.name === E.checkRead) {
      history.push(record)
      earlier.set(record.traceId, history)
    }
    if (!narration) return undefined
    return {
      line: {
        kind: 'primary',
        at,
        label: 'Loop',
        mark: marks[narration.kind],
        words: narration.text,
        meta: {},
        run: record.traceId,
        endsStage: record.name === E.exited
      }
    }
  }

  /** The driver log's step lines to show this poll: none once the run records its steps. */
  function driverSteps(raw: readonly string[], through: number, backlog: boolean): Step[] {
    for (const text of raw) {
      const line = parseDriverLogLine(text)
      if (line.kind !== 'primary' || line.at <= through) continue
      const step = driverStep(line)
      if (step) waitingSteps.push({ step, poll })
    }
    if (stepRecordsSeen) {
      waitingSteps = []
      return []
    }
    const ready = waitingSteps.filter((waiting) => backlog || waiting.poll < poll).map((waiting) => waiting.step)
    waitingSteps = waitingSteps.filter((waiting) => !(backlog || waiting.poll < poll))
    return ready
  }

  function attachDetails(raw: readonly string[], steps: Step[], through: number): DriverLogLine[] {
    if (!options.details) return []
    for (const text of raw) {
      const line = parseDriverLogLine(text)
      if (line.kind === 'primary') owner = line
      else if (line.kind === 'runner' || line.kind === 'untimed') owner = undefined
      else if (line.kind === 'detail' && owner) {
        // A detail the driver-log view already printed is not shown again; its full command never was.
        if (owner.at <= through && line.meta.command !== true) continue
        const call = word(line.meta.call) ?? word(owner.meta.call)
        pending.push({ at: owner.at, label: owner.label, text: line.text, poll, ...(call ? { call } : {}) })
      }
    }
    const trailing: DriverLogLine[] = []
    const candidates = [...previousSteps, ...steps]
    const fresh = new Set(steps)
    pending = pending.filter((detail) => {
      let match: Step | undefined
      let distance = Number.POSITIVE_INFINITY
      let latest: Step | undefined
      for (const candidate of candidates) {
        const { line } = candidate
        if (line.role !== undefined && line.label !== detail.label) continue
        const delta = Math.abs(line.at - detail.at)
        if (detail.call === candidate.call && delta <= distance) {
          distance = delta
          match = candidate
        }
        if (line.label === detail.label && line.at <= detail.at && (!latest || line.at >= latest.line.at))
          latest = candidate
      }
      // A detail of a driver-log step still waiting to print waits with it.
      if (!match && waitingSteps.some((waiting) => waiting.step.call === detail.call)) return true
      // Let the SDK catch up across one poll before using the seat fallback.
      const canFallback = detail.call === undefined || poll > detail.poll
      const target = match ?? (canFallback ? latest : undefined)
      if (!target) return true
      if (fresh.has(target)) target.line.details?.push(detail.text)
      else
        trailing.push({
          kind: 'step-detail',
          text: `${target.line.label} ${target.call}: ${detail.text}`,
          ...(target.line.role ? { role: target.line.role } : {})
        })
      return false
    })
    previousSteps.push(...steps)
    return trailing
  }

  return {
    /** `through` is the newest driver-log time already printed as narration: records at or before it are not printed again. */
    render(
      update: Pick<ReaderUpdate, 'records' | 'gaps'>,
      rawDetails: readonly string[],
      now: Date,
      backlog: boolean,
      through = Number.NEGATIVE_INFINITY
    ) {
      const lines: DriverLogLine[] = update.gaps.map((gap) => ({
        kind: 'runner',
        at: now.getTime(),
        text: `Log gap (${gap.kind}) at ${gap.place}: ${gap.detail}`
      }))
      const steps: Step[] = []
      for (const record of update.records) {
        if (record.attributes[A.provenance] === 'reported') continue
        if (record.name !== E.agentStarted && !spanNamed(record, S.agent)) continue
        const id = word(record.attributes[A.agentId])
        const role = seat(record, undefined)
        const runId = word(record.attributes[A.runId])
        if (runId) agentsRunIds.set(record.traceId, runId)
        if (!id || !role) continue
        const run = agents.get(record.traceId) ?? new Map()
        run.set(id, role)
        agents.set(record.traceId, run)
      }
      poll += 1
      const printed: DriverLogLine[] = []
      const narrated: DriverLogLine[] = []
      for (const record of update.records) {
        const pushId = word(record.attributes[A.changePushId])
        if (record.name === E.changePushProgress && record.attributes[A.provenance] !== 'reported' && pushId)
          recordedPushes.add(pushId)
        const translated = translate(record)
        if (!translated) continue
        if (translated.step) stepRecordsSeen = true
        if (timeOf(record) <= through) {
          printed.push(translated.line)
          continue
        }
        narrated.push(translated.line)
        if (translated.step) steps.push(translated.step)
      }
      // Lines the driver-log view already printed still feed the stage and open actions, but print nothing.
      if (printed.length > 0) renderer.render(printed.map(escapeRecordLine), now, true)
      const fromDriver = driverSteps(rawDetails, through, backlog)
      steps.push(...fromDriver)
      lines.push(
        ...inTimeOrder(
          narrated,
          fromDriver.map((step) => step.line)
        )
      )
      lines.unshift(...attachDetails(rawDetails, steps, through))
      // Prefer records for this push alone. A tagged line can reach this view just after a poll of the Log, so
      // let that poll catch up before printing the fallback. Untagged progress already uses the driver log.
      const progress: DriverLogLine[] = []
      const pendingProgress = waitingProgress
      waitingProgress = []
      for (const line of pendingProgress) {
        if (!line.pushId || !recordedPushes.has(line.pushId)) progress.push(line)
      }
      for (const text of rawDetails) {
        const line = parseDriverLogLine(text)
        if (line.kind !== 'runner' || line.at <= through || !isProgressLine(line.text)) continue
        if (!line.pushId) progress.push(line)
        else if (!recordedPushes.has(line.pushId)) waitingProgress.push(line)
      }
      if (progress.length > 0) {
        const trailing = lines.filter((line) => line.kind === 'step-detail')
        const timed = lines.filter((line) => line.kind !== 'step-detail')
        lines.splice(0, lines.length, ...trailing, ...inTimeOrder(timed, progress))
      }
      return renderer.render(lines.map(escapeRecordLine), now, backlog)
    },
    tick: renderer.tick
  }
}
