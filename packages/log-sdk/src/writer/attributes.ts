import {
  ROOT_CONTEXT,
  type Span,
  SpanStatusCode,
  type TimeInput,
  type Tracer,
  TraceFlags,
  trace
} from '@opentelemetry/api'
import type { Logger } from '@opentelemetry/api-logs'
import {
  ALL_ATTRIBUTE_NAMES,
  ALL_EVENT_NAMES,
  ATTRIBUTE_NAMES,
  FORBIDDEN_CONTENT_ATTRIBUTES,
  isSpanName,
  type RecordProvenance,
  type RecordTrust
} from '../contract/catalogue.js'
import { redact } from '../contract/redact.js'
import { CUSTOM_TEXT_MAX_LENGTH, type CustomFieldValue } from '../contract/custom.js'
import { type RunIdGenerator, type SpanParent, spanIdFor } from '../contract/ids.js'
import type { PauseCause } from '../contract/vocabulary.js'

export type AttributeValue = string | number | boolean | string[] | number[] | boolean[] | undefined
export type Attrs = Record<string, AttributeValue>

/** `seat` is the seat of the agent the span belongs to; absent on a span that belongs to none. */
type OpenSpan = { span: Span; ref: SpanParent; seat?: string | undefined }

/** The work a run is for; each part is carried on every record once it is named. */
export type Work = {
  ref?: string | undefined
  title?: string | undefined
  change?: string | undefined
  commit?: string | undefined
  /** The tracker's name, such as `github`. */
  tracker?: string | undefined
  /** The task's address in its tracker. */
  url?: string | undefined
  /** The batch the task belongs to. */
  group?: string | undefined
  /** The larger goal the task serves. */
  milestone?: string | undefined
  /** The document paths the task was planned from. */
  sources?: string[] | undefined
  /** The project names the task names. */
  projects?: string[] | undefined
  /** The folder the session ran in, relative to the repository root: `.` at the root. */
  folder?: string | undefined
}

/** The versions of what the run was given; each is carried on every record once it is named. */
export type InputVersions = {
  brief?: string | number | undefined
  objectives?: string | number | undefined
  ruling?: string | number | undefined
  policy?: string | number | undefined
}

/** What the handle knows about the moment: the open round, the open agent's seat, the run's last stage. */
export type Moment = { round?: number; seat?: string; stage?: string }

/** The writer's shared state: one per `connect()`, handed to every writing function. */
export type WriterCore = {
  readonly enabled: boolean
  readonly runId: string
  readonly traceId: string
  readonly writerId: string
  readonly provenance: RecordProvenance
  readonly trust: RecordTrust
  readonly work: Work
  /** The workflow the run belongs to, carried on every record as `vinaya.workflow.name` when named. */
  readonly workflow?: string | undefined
  readonly inputs: InputVersions
  readonly moment: Moment
  /** The handle's clock, in milliseconds; the time of the last record written is kept in `lastWrite`. */
  readonly now: () => number
  lastWrite: number
  readonly home: string
  readonly idGenerator: RunIdGenerator
  readonly tracer: Tracer | undefined
  readonly logger: Logger | undefined
  readonly open: Map<string, OpenSpan>
  readonly current: { run?: SpanParent; round?: SpanParent; phase?: SpanParent; agent?: SpanParent }
  /**
   * Pauses open on this handle, by key: begun by it and not yet resumed, or begun by an earlier process of the run and
   * taken up when this one carried the run on (`carriedAt`, when it did). A carried pause the leg moves on from without
   * a resume is ended at `carriedAt`; once ended so, `endedOnCarry` keeps a later resume of it from ending it twice.
   */
  readonly pauses: Map<
    string,
    {
      ref: SpanParent
      startTime: TimeInput
      round?: number
      why?: string
      cause?: PauseCause
      carriedAt?: number
      endedOnCarry?: boolean
    }
  >
  seq: number
  /** The run's local copy: its folder and the name its files start with; `undefined` when nothing is copied. */
  readonly copy?: { folder(): string; prefix: string }
  /** How many events could not be written to the local copy. */
  readonly lostEvents: () => number
  report(error: unknown): void
}

/** Runs `fn`; a throw is reported once through the handle's error callback and `fallback` returned. */
export function guard<T>(core: Pick<WriterCore, 'report'>, fn: () => T, fallback: T): T {
  try {
    return fn()
  } catch (e) {
    core.report(e)
    return fallback
  }
}

/** Cuts text to at most the cap, ending with `…` and never splitting a surrogate pair. */
function bound(text: string): string {
  if (text.length <= CUSTOM_TEXT_MAX_LENGTH) return text
  let end = CUSTOM_TEXT_MAX_LENGTH - 1
  const last = text.charCodeAt(end - 1)
  if (last >= 0xd800 && last <= 0xdbff) end -= 1
  return `${text.slice(0, end)}…`
}

/**
 * Checks names against the catalogue, drops content attributes and undefined values, redacts strings, then passes each
 * through `fit`, which caps it at 500 characters unless the caller keeps texts whole.
 */
export function sanitize(
  core: Pick<WriterCore, 'home'>,
  attrs: Attrs,
  fit: (text: string) => string = bound
): Record<string, Exclude<AttributeValue, undefined>> {
  const out: Record<string, Exclude<AttributeValue, undefined>> = {}
  for (const [name, value] of Object.entries(attrs)) {
    if (FORBIDDEN_CONTENT_ATTRIBUTES.includes(name)) continue
    if (!ALL_ATTRIBUTE_NAMES.includes(name)) throw new Error(`attribute "${name}" is not in the catalogue`)
    if (value === undefined) continue
    out[name] =
      typeof value === 'string'
        ? fit(redact(value, core.home))
        : Array.isArray(value)
          ? (value.map((v) => (typeof v === 'string' ? fit(redact(v, core.home)) : v)) as typeof value)
          : value
  }
  return out
}

function nextSeq(core: WriterCore): number {
  core.seq += 1
  return core.seq
}

function contextFor(ref: SpanParent | undefined) {
  if (ref === undefined) return ROOT_CONTEXT
  return trace.setSpanContext(ROOT_CONTEXT, {
    traceId: ref.traceId,
    spanId: ref.spanId,
    traceFlags: TraceFlags.SAMPLED
  })
}

/**
 * What every record carries, filled from the handle's own context and never passed per call. `seat` is the one kept
 * with the record's open span; with none, the seat of the moment.
 */
function contextStamps(core: WriterCore, seat: string | undefined): Attrs {
  const { work, inputs, moment } = core
  return {
    [ATTRIBUTE_NAMES.writerId]: core.writerId,
    [ATTRIBUTE_NAMES.provenance]: core.provenance,
    [ATTRIBUTE_NAMES.trust]: core.trust,
    [ATTRIBUTE_NAMES.workRef]: work.ref,
    [ATTRIBUTE_NAMES.workTitle]: work.title,
    [ATTRIBUTE_NAMES.workChange]: work.change,
    [ATTRIBUTE_NAMES.workCommit]: work.commit,
    [ATTRIBUTE_NAMES.workTracker]: work.tracker,
    [ATTRIBUTE_NAMES.workUrl]: work.url,
    [ATTRIBUTE_NAMES.workGroup]: work.group,
    [ATTRIBUTE_NAMES.workMilestone]: work.milestone,
    [ATTRIBUTE_NAMES.workSources]: work.sources,
    [ATTRIBUTE_NAMES.workProjects]: work.projects,
    [ATTRIBUTE_NAMES.workFolder]: work.folder,
    [ATTRIBUTE_NAMES.workflowName]: core.workflow,
    [ATTRIBUTE_NAMES.round]: moment.round,
    [ATTRIBUTE_NAMES.seat]: seat ?? moment.seat,
    [ATTRIBUTE_NAMES.inputBrief]: inputText(inputs.brief),
    [ATTRIBUTE_NAMES.inputObjectives]: inputText(inputs.objectives),
    [ATTRIBUTE_NAMES.inputRuling]: inputText(inputs.ruling),
    [ATTRIBUTE_NAMES.inputPolicy]: inputText(inputs.policy)
  }
}

function inputText(value: string | number | undefined): string | undefined {
  return value === undefined ? undefined : String(value)
}

function stamps(core: WriterCore, seq: number, seat: string | undefined): Attrs {
  core.lastWrite = core.now()
  return { [ATTRIBUTE_NAMES.seq]: seq, ...contextStamps(core, seat) }
}

/** The seat kept with a span this handle holds open. */
function openSeat(core: WriterCore, ref: SpanParent | undefined): string | undefined {
  return ref === undefined ? undefined : core.open.get(ref.spanId)?.seat
}

/** The span a run-level moment belongs to: the run span, whose id every process derives alike. */
export function runSpanRef(core: WriterCore): SpanParent {
  return core.current.run ?? { traceId: core.traceId, spanId: spanIdFor(core.runId, 'run') }
}

/** Emits one named event as an OpenTelemetry log record, stamped with seq, writer id, provenance and event id. */
export function emitEvent(
  core: WriterCore,
  name: string,
  attrs: Attrs,
  ref?: SpanParent,
  time?: TimeInput,
  customFields?: Record<string, CustomFieldValue>
): void {
  if (!core.enabled || core.logger === undefined) return
  if (customFields === undefined && !ALL_EVENT_NAMES.includes(name)) {
    throw new Error(`event "${name}" is not in the catalogue`)
  }
  const own =
    customFields === undefined
      ? sanitize(core, attrs)
      : Object.fromEntries(
          Object.entries(customFields).map(([key, value]) => [
            key,
            typeof value === 'string' ? redact(value, core.home) : value
          ])
        )
  // A team's own declared event is reported whatever the handle was opened with;
  // every other record keeps the handle's provenance.
  emitStamped(
    core,
    core.logger,
    name,
    own,
    ref,
    time,
    customFields === undefined ? {} : { [ATTRIBUTE_NAMES.provenance]: 'reported' }
  )
}

/** Stamps attributes already fit to be written and emits them. Returns the record's event id. */
function emitStamped(
  core: WriterCore,
  logger: Logger,
  name: string,
  own: Record<string, Exclude<AttributeValue, undefined>>,
  ref?: SpanParent,
  time?: TimeInput,
  over: Attrs = {}
): string {
  const seq = nextSeq(core)
  const eventId = `${core.writerId}:${seq}`
  const stamped = sanitize(core, {
    ...stamps(core, seq, openSeat(core, ref)),
    ...over,
    [ATTRIBUTE_NAMES.eventId]: eventId
  })
  logger.emit({
    eventName: name,
    timestamp: time ?? Date.now(),
    attributes: { ...own, ...stamped },
    context: contextFor(ref)
  })
  return eventId
}

/**
 * The most bytes the attributes of a record with whole texts may take as JSON. The Log server refuses a record over
 * 1 MiB with its resource and scope; the 64 KiB left are for those and for the stamps.
 */
const WHOLE_TEXT_MAX_BYTES = (1024 - 64) * 1024

/**
 * Emits one named event whose own texts are redacted and kept whole, never cut. An event too large for the Log server
 * throws and is not written. Returns the event id of the record, or `undefined` when none reached the local copy.
 */
export function emitWholeEvent(core: WriterCore, name: string, attrs: Attrs, ref?: SpanParent): string | undefined {
  if (!core.enabled || core.logger === undefined) return undefined
  if (!ALL_EVENT_NAMES.includes(name)) throw new Error(`event "${name}" is not in the catalogue`)
  const own = sanitize(core, attrs, (text) => text)
  const bytes = Buffer.byteLength(JSON.stringify(own))
  if (bytes > WHOLE_TEXT_MAX_BYTES) {
    throw new Error(`event "${name}" was not recorded: ${bytes} bytes is over the limit of ${WHOLE_TEXT_MAX_BYTES}`)
  }
  const lost = core.lostEvents()
  const eventId = emitStamped(core, core.logger, name, own, ref)
  return core.lostEvents() === lost ? eventId : undefined
}

/**
 * A value as JSON text, each string in it redacted. The text is redacted again as one string when it is written, sent
 * and read, and a pattern could then match across two neighbouring strings and break the JSON. When one would, white
 * space and `@` are written as JSON escapes, which no such pattern matches and which parse to the same value.
 */
export function redactedJson(core: Pick<WriterCore, 'home'>, value: unknown): string {
  const text = JSON.stringify(redact(value, core.home))
  if (redact(text, core.home) === text) return text
  return text.replace(/[\s@]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`)
}

export type StartSpanInput = {
  name: string
  startedEvent: string
  attrs: Attrs
  parent?: SpanParent | undefined
  /** The id the caller supplies for this span. */
  spanId?: string | undefined
  /** A key both processes name alike; the id is derived from the run id and it. */
  key?: string | undefined
  startTime?: TimeInput | undefined
  /** Whether the span's own start also emits its started event. */
  emitStarted?: boolean
  /** The seat of the agent this span is; with none, the seat of the open span it starts under. */
  seat?: string | undefined
}

/** Starts a span through the tracer, the id generator choosing its id, and emits its started event. */
export function startSpan(core: WriterCore, input: StartSpanInput): SpanParent {
  const spanId = input.spanId ?? (input.key !== undefined ? spanIdFor(core.runId, input.key) : undefined)
  if (!core.enabled || core.tracer === undefined) {
    return { traceId: core.traceId, spanId: spanId ?? '0000000000000000' }
  }
  if (!isSpanName(input.name)) throw new Error(`span "${input.name}" is not in the catalogue`)
  const seat = input.seat ?? openSeat(core, input.parent)
  const attrs = sanitize(core, { ...contextStamps(core, seat), ...input.attrs })
  core.lastWrite = core.now()
  // One start time for the span and its started event. Left to themselves the span takes the tracer's performance
  // clock and the event the wall clock; the two drift apart, and a started event later than its own span's start reads
  // as a span still open (`latestOpenStart`), so a round already ended would be ended again.
  const startTime = input.startTime ?? Date.now()
  if (spanId !== undefined) core.idGenerator.useNextSpanId(spanId)
  let span: Span
  try {
    span = core.tracer.startSpan(
      redact(input.name, core.home),
      { attributes: attrs, startTime },
      contextFor(input.parent)
    )
  } finally {
    // A start that failed before consuming the id must not leak it to the next span.
    if (spanId !== undefined) core.idGenerator.useNextSpanId(undefined)
  }
  const ctx = span.spanContext()
  const ref = { traceId: ctx.traceId, spanId: ctx.spanId }
  core.open.set(ref.spanId, { span, ref, seat })
  if (input.emitStarted !== false) {
    emitEvent(
      core,
      input.startedEvent,
      {
        ...input.attrs,
        [ATTRIBUTE_NAMES.runId]: core.runId,
        [ATTRIBUTE_NAMES.parentSpanId]: input.parent?.spanId
      },
      ref,
      startTime
    )
  }
  return ref
}

/** Stamps the span, then ends it; the sequence number is taken here, so a started event is always lower. */
export function endSpan(
  core: WriterCore,
  ref: SpanParent,
  attrs: Attrs = {},
  endTime?: TimeInput,
  errorType?: string
): void {
  if (!core.enabled) return
  const open = core.open.get(ref.spanId)
  if (open === undefined) throw new Error(`span ${ref.spanId} is not open`)
  core.open.delete(ref.spanId)
  const all = sanitize(core, {
    ...attrs,
    ...stamps(core, nextSeq(core), open.seat),
    [ATTRIBUTE_NAMES.errorType]: errorType
  })
  open.span.setAttributes(all)
  if (errorType !== undefined) open.span.setStatus({ code: SpanStatusCode.ERROR })
  open.span.end(endTime)
  for (const k of ['run', 'round', 'phase', 'agent'] as const) {
    if (core.current[k]?.spanId === ref.spanId) {
      delete core.current[k]
      if (k === 'round') delete core.moment.round
      if (k === 'agent') delete core.moment.seat
    }
  }
}

/** Sets attributes on a span that is still open. */
export function setOpenAttributes(core: WriterCore, ref: SpanParent, attrs: Attrs): void {
  if (!core.enabled) return
  const open = core.open.get(ref.spanId)
  if (open === undefined) throw new Error(`span ${ref.spanId} is not open`)
  open.span.setAttributes(sanitize(core, attrs))
}

/** Writes one span whole under a random id: it starts and ends in this call, at the times given or now. */
export function wholeSpan(
  core: WriterCore,
  name: string,
  parent: SpanParent | undefined,
  attrs: Attrs,
  times: { startTime?: TimeInput | undefined; endTime?: TimeInput | undefined; errorType?: string | undefined } = {}
): SpanParent {
  const ref = startSpan(core, {
    name,
    startedEvent: '',
    attrs,
    parent,
    startTime: times.startTime,
    emitStarted: false
  })
  endSpan(core, ref, {}, times.endTime, times.errorType)
  return ref
}
