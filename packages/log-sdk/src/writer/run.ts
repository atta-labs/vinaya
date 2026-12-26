import type { TimeInput } from '@opentelemetry/api'
import { ATTRIBUTE_NAMES as A, EVENT_NAMES as E, SPAN_NAMES as S, spanName } from '../contract/catalogue.js'
import { type SpanParent, spanIdFor } from '../contract/ids.js'
import {
  emitEvent,
  endSpan,
  type InputVersions,
  runSpanRef,
  startSpan,
  type WriterCore,
  type Work
} from './attributes.js'
import type { OtelRecord } from '../reader/records.js'
import { latestOpenStart, timeInput } from '../reader/span-start.js'
import { copyRecords, endFromCopy, findOpenStart, knownPauseCause } from './carried.js'
import { LOG_RULING_KINDS, type LogRulingKind, PAUSE_CAUSES, type PauseCause } from '../contract/vocabulary.js'
import { writeWholeSpan } from './whole-span.js'

export type EndOptions = { errorType?: string; endTime?: TimeInput }

export type StartRun = {
  /** The process that runs the work; the span name carries it. */
  process?: string
  processVersion?: string
  work?: Work
  inputs?: InputVersions
  roundLimit?: number
  /** Each seat and, when known, the model it runs. */
  seats?: readonly { seat: string; model?: string }[]
  /** The run span's id, when the caller already holds one. */
  spanId?: string
  /** Defaults to `run`, so every process given the run id derives the same run span id. */
  key?: string
  startTime?: TimeInput
}

export type EndRun = {
  rounds?: number
  totalMs?: number
  timeToGreenMs?: number
  filesChanged?: number
  outcome?: 'ready' | 'stopped'
  errorType?: string
  endTime?: TimeInput
}

/** The stages the table lists; any other value is recorded as given. */
export type Stage =
  | (string & {})
  | 'develop'
  | 'local_checks'
  | 'review'
  | 'ready_push'
  | 'focused_checks'
  | 'change_opened'
  | 'waiting_on_ci'
  | 'waiting_for_merge'
  | 'paused_for_a_person'

export type StopRule =
  | 'approved'
  | 'round_limit'
  | 'no_progress'
  | 'escalated'
  | 'person_stop'
  | 'confidence'
  | 'fixed_finding_returned'
  | 'same_finding'
  | 'same_failure'
  | 'time_budget'

export type ExitKind = 'finished' | 'paused' | 'restarted' | 'error' | 'signal'

export type Pause = {
  key?: string
  round?: number
  why?: string
  /** The cause the pause reports; a value outside the closed list is left off. */
  cause?: PauseCause
  startTime?: TimeInput
}

/** The ruling kind when it is one of the closed list; anything else is left off, never thrown. */
function knownRulingKind(kind: string | undefined): LogRulingKind | undefined {
  return kind !== undefined && (LOG_RULING_KINDS as readonly string[]).includes(kind)
    ? (kind as LogRulingKind)
    : undefined
}
/** A cause a person or an operator session verified for a pause, kept beside the cause the pause reported. */
export type PauseVerified = {
  cause: PauseCause
  /** Who verified it: a person or an operator session. */
  verifier: string
  /** A short text of what showed the cause; bounded like every free-text attribute. */
  evidence?: string
  /** The pause the cause is for; with none, the latest open pause, or the run. */
  pause?: SpanParent
}
export type Resume = {
  /** The pause span `paused` returned; with none, the handle's latest open pause. */
  pause?: SpanParent
  by: 'person' | 'run'
  /** What a later process knows of the pause it resumes: when it began, its round and why. */
  startTime?: TimeInput
  round?: number
  why?: string
  /** The cause a later process knows of the pause it resumes. */
  cause?: PauseCause
  /** The kind of ruling that ended the pause; a value outside the closed list is left off. */
  rulingKind?: LogRulingKind
  endTime?: TimeInput
}

/** The run is the root `invoke_workflow {process}` span. */
export function started(core: WriterCore, options: StartRun = {}): SpanParent {
  for (const key of ['ref', 'title', 'change', 'commit', 'tracker', 'url', 'group', 'milestone', 'folder'] as const) {
    const value = options.work?.[key]
    if (value !== undefined) core.work[key] = value
  }
  if (options.work?.sources !== undefined) core.work.sources = options.work.sources
  if (options.work?.projects !== undefined) core.work.projects = options.work.projects
  for (const key of ['brief', 'objectives', 'ruling', 'policy'] as const) {
    const value = options.inputs?.[key]
    if (value !== undefined) core.inputs[key] = value
  }
  const seats = options.seats
  const modelled = seats?.filter((s) => s.model !== undefined)
  const ref = startSpan(core, {
    name: spanName(S.run, options.process),
    startedEvent: E.runStarted,
    attrs: {
      [A.operationName]: 'invoke_workflow',
      [A.runId]: core.runId,
      [A.processName]: options.process,
      [A.processVersion]: options.processVersion,
      [A.roundLimit]: options.roundLimit,
      [A.runSeats]: seats?.map((s) => s.seat),
      [A.runSeatModels]:
        modelled === undefined || modelled.length === 0 ? undefined : modelled.map((s) => `${s.seat}=${s.model}`)
    },
    spanId: options.spanId,
    key: options.spanId === undefined ? (options.key ?? 'run') : undefined,
    startTime: options.startTime
  })
  core.current.run = ref
  return ref
}

/**
 * Ends each pause an earlier process left open and this carried-on leg moved on from without a resume: the run went on
 * when this process carried it on, so that is when the pause ended.
 */
export function endCarriedPauses(core: WriterCore): void {
  for (const pause of core.pauses.values()) {
    if (pause.carriedAt === undefined || pause.endedOnCarry === true) continue
    pause.endedOnCarry = true
    writeWholeSpan(core, S.pause, pause.ref, runSpanRef(core), pause.startTime, pause.carriedAt, {
      [A.roundNumber]: pause.round,
      [A.pauseWhy]: pause.why,
      [A.pauseCause]: pause.cause,
      [A.pauseBy]: 'run'
    })
  }
}

/**
 * What a run leaves open when it ends is ended with it: a pause no resume ended (`by` run) and the round no assessment
 * closed (outcome `stopped`), whether this process or an earlier one began them.
 */
function endWhatIsOpen(core: WriterCore, endTime: TimeInput): void {
  endCarriedPauses(core)
  const ended = new Set<string>()
  for (const [key, pause] of core.pauses) {
    core.pauses.delete(key)
    if (pause.endedOnCarry === true) continue
    ended.add(pause.ref.spanId)
    writeWholeSpan(core, S.pause, pause.ref, runSpanRef(core), pause.startTime, endTime, {
      [A.roundNumber]: pause.round,
      [A.pauseWhy]: pause.why,
      [A.pauseCause]: pause.cause,
      [A.pauseBy]: 'run'
    })
  }
  if (!core.enabled) return
  for (;;) {
    const start = findOpenStart(core, E.pauseStarted, (r) => !ended.has(r.spanId))
    if (start === undefined) break
    ended.add(start.spanId)
    endFromCopy(core, {
      event: E.pauseStarted,
      base: S.pause,
      start,
      parent: runSpanRef(core),
      attrs: { [A.pauseBy]: 'run' },
      endTime
    })
  }
  const round = core.current.round
  if (round !== undefined && core.open.has(round.spanId)) {
    endSpan(core, round, { [A.roundOutcome]: 'stopped' }, endTime)
  } else {
    const start = findOpenStart(core, E.roundStarted)
    if (start !== undefined)
      endFromCopy(core, {
        event: E.roundStarted,
        base: S.round,
        suffix: A.roundNumber,
        start,
        parent: runSpanRef(core),
        attrs: { [A.roundOutcome]: 'stopped' },
        endTime
      })
  }
  delete core.current.round
  delete core.moment.round
}

export function ended(core: WriterCore, options: EndRun = {}): void {
  endWhatIsOpen(core, options.endTime ?? core.now())
  const ref = core.current.run
  const attrs = {
    [A.runRounds]: options.rounds,
    [A.runTotalMs]: options.totalMs,
    [A.runTimeToGreenMs]: options.timeToGreenMs,
    [A.runFilesChanged]: options.filesChanged,
    [A.runOutcome]: options.outcome
  }
  if (ref !== undefined && (!core.enabled || core.open.has(ref.spanId))) {
    endSpan(core, ref, attrs, options.endTime, options.errorType)
    return
  }
  if (!core.enabled) throw new Error('no run is open')
  // Another process started this run: the span is written whole, from the start in the local copy.
  const spanId = ref?.spanId ?? spanIdFor(core.runId, 'run')
  endFromCopy(core, {
    event: E.runStarted,
    base: S.run,
    suffix: A.processName,
    accept: (r) => r.spanId === spanId,
    parent: undefined,
    attrs,
    endTime: options.endTime,
    errorType: options.errorType
  })
  // The run is written; a second end must not find it open again.
  delete core.current.run
}

/** A run no runner ended, closed by the sweep from the run's own records. */
export type SweptRun = {
  /** The run's records, read from wherever the sweep found them: the Log server or the local copy. */
  records: readonly OtelRecord[]
  outcome: 'ready' | 'stopped'
  /** The rule that closed it, in words: carried as `vinaya.reason`. */
  rule: string
  endTime: TimeInput
}

/**
 * Closes a run no runner ended, from its records alone: each pause and round still open is ended at `endTime` (the
 * pause by `run`, the round `stopped`), then the run span is written whole with the outcome, `vinaya.actor` `sweep` and
 * the rule as `vinaya.reason`. `false` when the records hold no open run start, so a run already ended is never
 * written again.
 */
export function swept(core: WriterCore, sweep: SweptRun): boolean {
  if (!core.enabled) return false
  const records = sweep.records
  const spanId = spanIdFor(core.runId, 'run')
  const start = latestOpenStart(records, E.runStarted, core.traceId, (r) => r.spanId === spanId)
  if (start === undefined) return false
  const parent = { traceId: start.traceId, spanId: start.spanId }
  const by = { [A.actor]: 'sweep', [A.reason]: sweep.rule }
  for (const [event, base, suffix, attrs] of [
    [E.pauseStarted, S.pause, undefined, { [A.pauseBy]: 'run' }],
    [E.roundStarted, S.round, A.roundNumber, { [A.roundOutcome]: 'stopped' }]
  ] as const) {
    const done = new Set<string>()
    for (;;) {
      const open = latestOpenStart(records, event, core.traceId, (r) => !done.has(r.spanId))
      if (open === undefined) break
      done.add(open.spanId)
      endFromCopy(core, {
        event,
        base,
        ...(suffix === undefined ? {} : { suffix }),
        start: open,
        parent,
        attrs: { ...attrs, ...by },
        endTime: sweep.endTime
      })
    }
  }
  endFromCopy(core, {
    event: E.runStarted,
    base: S.run,
    suffix: A.processName,
    start,
    parent: undefined,
    attrs: { [A.runOutcome]: sweep.outcome, ...by },
    endTime: sweep.endTime
  })
  return true
}

/** The run is alive: the open round and phase, as an event on the run span. */
export function alive(core: WriterCore): void {
  emitEvent(core, E.alive, { [A.roundNumber]: core.moment.round, [A.phaseName]: core.moment.stage }, runSpanRef(core))
}

export function stageChanged(core: WriterCore, change: { from?: Stage; to: Stage; round?: number }): void {
  emitEvent(
    core,
    E.stageChanged,
    { [A.stageFrom]: change.from, [A.stageTo]: change.to, [A.roundNumber]: change.round },
    runSpanRef(core)
  )
  core.moment.stage = change.to
}

/** A round's first pause is keyed by the round alone; each later one adds its place in the round. */
function pauseKey(round: number | undefined, place: number): string {
  const first = round === undefined ? 'pause' : `pause:round:${round}`
  return place === 1 ? first : `${first}:${place}`
}

type HeldPause = NonNullable<ReturnType<WriterCore['pauses']['get']>>

/**
 * The span id of a pause of a round. The places already taken are read from the starts in the run's local copy, which
 * holds those of every process of the run, and from the pauses this handle holds. A pause still open with the same why
 * and cause is this one written again, returned as `open`; otherwise the id is that of the first place never taken.
 */
function placedPause(
  core: WriterCore,
  round: number | undefined,
  why: string | undefined,
  cause: PauseCause | undefined
): { spanId: string; open?: HeldPause } {
  const records = copyRecords(core)
  for (let place = 1; ; place += 1) {
    const spanId = spanIdFor(core.runId, pauseKey(round, place))
    const held = core.pauses.get(spanId)
    const recorded = records.some((r) => r.kind === 'started' && r.name === E.pauseStarted && r.spanId === spanId)
    if (held === undefined && !recorded) return { spanId }
    if (held?.endedOnCarry === true) continue
    const start = latestOpenStart(records, E.pauseStarted, core.traceId, (r) => r.spanId === spanId)
    if (recorded && start === undefined) continue
    const openWhy = held === undefined ? start?.attributes[A.pauseWhy] : held.why
    const openCause = held === undefined ? start?.attributes[A.pauseCause] : held.cause
    if (openWhy !== why || openCause !== cause) continue
    if (held !== undefined) return { spanId, open: held }
    return {
      spanId,
      open: {
        ref: { traceId: core.traceId, spanId },
        startTime: timeInput((start as OtelRecord).time),
        ...(round === undefined ? {} : { round }),
        ...(why === undefined ? {} : { why }),
        ...(cause === undefined ? {} : { cause })
      }
    }
  }
}

/**
 * A paused run is a `vinaya.pause` span under the run; this begins it and the resume ends it, perhaps in a later process.
 * Each pause of a round has its own id; the same pause written again before it ended writes nothing more. A caller that
 * names its own key keeps it.
 */
export function paused(core: WriterCore, options: Pause = {}): SpanParent {
  const round = options.round ?? core.moment.round
  const cause = knownPauseCause(options.cause)
  const placed =
    options.key === undefined
      ? placedPause(core, round, options.why, cause)
      : { spanId: spanIdFor(core.runId, options.key) }
  const ref = { traceId: core.traceId, spanId: placed.spanId }
  if (placed.open !== undefined) {
    // Set again, so it reads as the latest open pause.
    core.pauses.delete(ref.spanId)
    core.pauses.set(ref.spanId, placed.open)
    return ref
  }
  const startTime = options.startTime ?? core.now()
  emitEvent(
    core,
    E.pauseStarted,
    { [A.roundNumber]: round, [A.pauseWhy]: options.why, [A.pauseCause]: cause },
    ref,
    startTime
  )
  core.pauses.set(ref.spanId, {
    ref,
    startTime,
    ...(round === undefined ? {} : { round }),
    ...(options.why === undefined ? {} : { why: options.why }),
    ...(cause === undefined ? {} : { cause })
  })
  return ref
}

/**
 * Records one `vinaya.pause.verified` event with the verified cause, the verifier and the evidence. It is its own
 * record: the pause start record is never changed or replaced.
 */
export function pauseVerified(core: WriterCore, d: PauseVerified): void {
  if (!(PAUSE_CAUSES as readonly string[]).includes(d.cause)) {
    throw new Error(`pause cause "${d.cause}" is not one of: ${PAUSE_CAUSES.join(', ')}`)
  }
  const latest = [...core.pauses.values()].at(-1)
  emitEvent(
    core,
    E.pauseVerified,
    { [A.pauseCause]: d.cause, [A.pauseVerifier]: d.verifier, [A.pauseEvidence]: d.evidence },
    d.pause ?? latest?.ref ?? runSpanRef(core)
  )
}

/** Ends the pause span, whole: its start was taken by `paused`, or is given by a later process. */
export function resumed(core: WriterCore, options: Resume): void {
  const latest = [...core.pauses.values()].at(-1)
  // A carried pause this leg already ended when it moved on: the resume names the same pause, ended once.
  if (options.pause === undefined && latest?.endedOnCarry === true) {
    core.pauses.delete(latest.ref.spanId)
    return
  }
  let ref = options.pause ?? latest?.ref
  if (ref === undefined) {
    // A later process: the latest pause left open in the local copy.
    const start = findOpenStart(core, E.pauseStarted)
    if (start === undefined) throw new Error('no pause is open')
    ref = { traceId: start.traceId, spanId: start.spanId }
  }
  const known = core.pauses.get(ref.spanId)
  const rulingKind = knownRulingKind(options.rulingKind)
  const startTime = options.startTime ?? known?.startTime
  if (startTime === undefined) {
    const spanId = ref.spanId
    endFromCopy(core, {
      event: E.pauseStarted,
      base: S.pause,
      accept: (r) => r.spanId === spanId,
      parent: runSpanRef(core),
      attrs: {
        [A.roundNumber]: options.round,
        [A.pauseWhy]: options.why,
        [A.pauseCause]: knownPauseCause(options.cause),
        [A.rulingKind]: rulingKind,
        [A.pauseBy]: options.by
      },
      endTime: options.endTime
    })
    return
  }
  core.pauses.delete(ref.spanId)
  writeWholeSpan(core, S.pause, ref, runSpanRef(core), startTime, options.endTime ?? core.now(), {
    [A.roundNumber]: options.round ?? known?.round,
    [A.pauseWhy]: options.why ?? known?.why,
    [A.pauseCause]: knownPauseCause(options.cause) ?? known?.cause,
    [A.rulingKind]: rulingKind,
    [A.pauseBy]: options.by
  })
}

export function cancelled(core: WriterCore, detail: { round?: number; by?: string } = {}): void {
  emitEvent(
    core,
    E.cancelled,
    { [A.roundNumber]: detail.round ?? core.moment.round, [A.actor]: detail.by },
    runSpanRef(core)
  )
}

export function retried(core: WriterCore, detail: { failed?: string; tries?: number; recovered?: boolean } = {}): void {
  emitEvent(
    core,
    E.retried,
    { [A.retryFailed]: detail.failed, [A.retryTries]: detail.tries, [A.retryRecovered]: detail.recovered },
    runSpanRef(core)
  )
}

export function stopRuleMet(core: WriterCore, detail: { rule: StopRule }): void {
  emitEvent(core, E.stopRuleMet, { [A.rule]: detail.rule }, runSpanRef(core))
}

export function exited(core: WriterCore, detail: { kind: ExitKind; code?: number; errorType?: string }): void {
  emitEvent(
    core,
    E.exited,
    { [A.exitKind]: detail.kind, [A.exitCode]: detail.code, [A.errorType]: detail.errorType },
    runSpanRef(core)
  )
}

export const HEARTBEAT_MS = 2 * 60 * 1000

/** The timers a handle uses; a test supplies its own, so no real time passes. */
export type Timers = {
  now(): number
  setTimeout(fn: () => void, ms: number): unknown
  clearTimeout(timer: unknown): void
}

export const SYSTEM_TIMERS: Timers = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
  clearTimeout: (timer) => globalThis.clearTimeout(timer as ReturnType<typeof globalThis.setTimeout>)
}

/**
 * Sends `alive` whenever the open run has written no record for two minutes.
 * The timer never keeps the process alive and a failure never reaches the caller.
 */
export function createHeartbeat(core: WriterCore, timers: Timers) {
  let timer: unknown
  const stop = (): void => {
    if (timer !== undefined) timers.clearTimeout(timer)
    timer = undefined
  }
  const arm = (): void => {
    stop()
    const wait = Math.max(0, HEARTBEAT_MS - (core.now() - core.lastWrite))
    timer = timers.setTimeout(tick, wait)
    const handle = timer as { unref?: () => void } | undefined
    if (typeof handle === 'object' && handle !== null && typeof handle.unref === 'function') handle.unref()
  }
  function tick(): void {
    timer = undefined
    try {
      if (core.current.run === undefined) return
      if (core.now() - core.lastWrite >= HEARTBEAT_MS) alive(core)
      arm()
    } catch (e) {
      core.report(e)
      // One failure must not end the heartbeat for the rest of the run.
      try {
        if (core.current.run !== undefined) arm()
      } catch (again) {
        core.report(again)
      }
    }
  }
  return {
    start(): void {
      core.lastWrite = core.now()
      arm()
    },
    stop
  }
}
