/**
 * One run's OpenTelemetry records become one run summary
 * (`harness/kernel/telemetry/statistics.md`). A pure function: no I/O and no
 * clock. Every figure the records do not hold reads unknown with a short
 * reason, never zero. Event, span and attribute names come from the Log SDK's
 * catalogue, so a rename fails the typecheck rather than reading unknown.
 */

import { ATTRIBUTE_NAMES as A, EVENT_NAMES as E, SPAN_NAMES as S } from '@attalabs/vinaya-log-sdk/catalogue'
import { identityOf, type OtelRecord } from '@attalabs/vinaya-log-sdk/reader'

/** A figure the records hold, or unknown with the reason they do not. */
export type Figure<T> = { readonly known: true; readonly value: T } | { readonly known: false; readonly reason: string }

export const known = <T>(value: T): Figure<T> => ({ known: true, value })
export const unknown = <T = never>(reason: string): Figure<T> => ({ known: false, reason })

/** A span's own interval, in milliseconds since the epoch. */
export type Interval = { readonly startMs: number; readonly endMs: number }

/** A time total over spans: each interval added together, and how many were counted. */
export type TimeTotal = { readonly summedMs: number; readonly intervals: number; readonly unfinished: number }

export type SeatSummary = {
  readonly seat: string
  /** The models the run start named for the seat and each agent span requested, distinct. */
  readonly models: readonly string[]
  /** The seat's agent spans' lengths added together. */
  readonly agentTimeMs: Figure<number>
  /** Each ended agent span's start and end, so the clock time while any seat worked can be counted. */
  readonly intervals: readonly Interval[]
  /** Agent spans started with no ended span. */
  readonly unfinishedSpans: number
  readonly inputTokens: Figure<number>
  readonly outputTokens: Figure<number>
  readonly cacheReadTokens: Figure<number>
  readonly cost: Figure<number>
  /** The cost kinds recorded (`exact`, `estimated`), distinct. */
  readonly costKinds: readonly string[]
  /**
   * Agent spans whose usage was unknown for any reason but a usage limit, and agent spans whose cost was unknown.
   */
  readonly unknownUsageSpans: number
  /**
   * Agent spans cut off by the coding agent's usage limit (`error.type` `usage_limit`) that reported no usage: their
   * tokens were never reported, so they are counted here and not in `unknownUsageSpans`. A summary built before the
   * count was kept has none, read as zero.
   */
  readonly usageLimitedSpans?: number
  readonly unknownCostSpans: number
  /** Each distinct reason a usage or a cost was unknown. */
  readonly unknownReasons: readonly string[]
}

export type Counts = Readonly<Record<string, number>>

export type RoundSummary = {
  readonly number: number
  readonly outcome: Figure<string>
  readonly filesChanged: Figure<number>
  readonly linesAdded: Figure<number>
  readonly linesRemoved: Figure<number>
  readonly timeMs: Figure<number>
  /** Each seat's review verdict. */
  readonly verdicts: Figure<Readonly<Record<string, string>>>
  readonly findings: Figure<{
    readonly total: number
    readonly bySeverity: Counts
    readonly blocking: number
    readonly notBlocking: number
    /** Findings per seat that raised them, with how many of those block; a finding with no seat is under `unrecorded`. */
    readonly bySeat: Readonly<Record<string, { readonly total: number; readonly blocking: number }>>
  }>
  /**
   * The category of each finding counted in `findings`, one entry per finding, a missing one `unknown`. Unknown when
   * the round recorded no finding severities. Optional: a summary built before the field existed has none.
   */
  readonly findingCategories?: Figure<readonly string[]>
  /** The confidence last stated in the round, 0 to 100. */
  readonly confidence: Figure<number>
  /** Whether the extra turn was spent. */
  readonly extraTurnSpent: Figure<boolean>
  readonly comparison: Figure<{
    readonly open: readonly string[]
    readonly resolved: readonly string[]
    readonly new: readonly string[]
    readonly recurring: readonly string[]
    /** Absent for a comparison that recorded no durable identities. */
    readonly identities?: FindingIdentities
  }>
}

/** A comparison by durable finding identity, against the previous reviewed round; blocking findings only. */
export type FindingIdentities = {
  readonly open: readonly string[]
  readonly carried: readonly string[]
  readonly new: readonly string[]
  readonly resolved: readonly string[]
  readonly reopened: readonly string[]
}

export type NotPassed = {
  readonly name: string
  readonly version: string | null
  readonly result: string
  readonly round: number | null
  /** Where the run that judged the check happened (`write` for the forge write path); null when the event recorded none. */
  readonly where?: string | null
}

/**
 * The version of how `summarizeRun` builds a summary. Raise it whenever a summary built from the same records would
 * read differently: collecting reads every stored summary of an older version again, whole, from the Log server.
 * A summary stored before versions were kept has none and counts as older than every version.
 */
export const SUMMARY_VERSION = 21

/** The version a stored summary was built with: none recorded reads as zero, older than every version. */
export const summaryVersionOf = (summary: RunSummary): number =>
  typeof summary.summaryVersion === 'number' && Number.isInteger(summary.summaryVersion) ? summary.summaryVersion : 0

/** The summary stamped with the version it is built with now, as the store keeps it. */
export const withSummaryVersion = (summary: RunSummary): RunSummary => ({ ...summary, summaryVersion: SUMMARY_VERSION })

/** One pause, in the order the run started them. A why the records do not hold reads `unknown`. */
export type PauseEntry = {
  readonly why: string
  /**
   * The cause the run reported when it paused; never replaced by a verified one. `unrecorded` when the pause's records
   * name none; `unknown` is a cause the run recorded as such.
   */
  readonly cause: string
  /** The cause a verification record named for this pause; `null` when none exists. */
  readonly verifiedCause: string | null
  readonly startedAt?: Figure<string>
  /** The recorded round used to connect a pause to its repeats. */
  readonly round?: number
  /** When the pause ended and who ended it (`person` or `run`). Optional: older summaries have none. */
  readonly end?: Figure<{ readonly at: string; readonly by: string }>
  /**
   * The ruling kind that ended the pause, `unknown` for a ruling that names none; `null` when no ruling ended it;
   * unknown when its end was not recorded. Optional: older summaries have none.
   */
  readonly ruling?: Figure<string | null>
  /**
   * Whether it is an earlier pause come back: same round, why and cause, and the run itself ended the one before.
   * Optional: older summaries have none.
   */
  readonly raisedAgain?: boolean
}

export type SecurityVerdict = {
  readonly at: Figure<string>
  readonly approved: boolean
  readonly blocking: number
}

export type ReviewSummary = {
  readonly at: Figure<string>
  readonly allApproved: boolean
  readonly blocking: number
  readonly blockingKinds: readonly string[]
}

/** What one check judged: coding-agent tool calls and check runs, how many it refused or did not pass, and why. */
export type CheckJudged = {
  /** Tool calls the check judged; unknown when the run recorded no judged-tool event. */
  readonly toolCalls: Figure<number>
  /** Tool calls the check refused. */
  readonly toolRefused: Figure<number>
  /** The refusal reasons with their counts. */
  readonly refusalReasons: Figure<Counts>
  /** Check runs that ran the check, from the names the run's check spans list; runs of the forge write path are not counted. */
  readonly checkRuns: Figure<number>
  /** Check runs where it did not pass, from the not-passed events; results of the forge write path are not counted. */
  readonly notPassed: Figure<number>
  /** Check runs of the forge write path that ran the check, from the names their check spans list. */
  readonly writeRuns?: Figure<number>
  /** Times the forge write path refused a body because the check did not pass: the not-passed events whose where is `write`. */
  readonly writeRefused?: Figure<number>
}

export type CiReading = { readonly commit: string; readonly atMs: number; readonly failed: readonly string[] }

/** One failing test file a red round test blocked on, with how its runs alone at the round's head ended. */
export type SendBackTestSummary = {
  readonly file: string
  /** Whether the task had changed the file; null when the record does not say. */
  readonly changed: boolean | null
  readonly runs: number
  readonly passed: number
  readonly failed: number
}

/** One record of a round sent back, with its cause. */
export type SendBackSummary = {
  readonly at: Figure<string>
  /** The round that was sent back. */
  readonly round: number | null
  /** One of the Log's send-back causes. */
  readonly cause: string
  /** The failing test files of a red round test that blocked, ten at most. */
  readonly tests: readonly SendBackTestSummary[]
  /** How many more files blocked than the record names. */
  readonly testsOmitted: number
}

/** One session a record of the Advisor describes. A figure the record does not hold is unknown, never zero. */
export type AdviceSession = {
  /** Whether the session's own record was read: the answer's for the Advisor, the check's for the checking agent. */
  readonly recorded: boolean
  readonly agent: Figure<string>
  readonly model: Figure<string>
  readonly durationMs: Figure<number>
  readonly inputTokens: Figure<number>
  readonly outputTokens: Figure<number>
  readonly cacheReadTokens: Figure<number>
}

/** What the records of the Advisor say of one question of a pause. */
export type AdviceQuestion = {
  readonly round: number | null
  /** The key of the pause's question. */
  readonly key: string
  readonly asked: boolean
  /** Why the Advisor was not asked: a short code. Unknown when it was asked, or the record names no reason. */
  readonly notAskedReason: Figure<string>
  /** The answer's outcome, the check's outcome and the newest decision on the advice. */
  readonly answer: Figure<string>
  readonly check: Figure<string>
  readonly decision: Figure<string>
  readonly advisor: AdviceSession
  readonly checker: AdviceSession
}

export type RunSummary = {
  /**
   * One entry per question of a pause that a record of the Advisor names; absent when none does. No other figure of
   * the summary reads those records.
   */
  readonly advice?: readonly AdviceQuestion[]
  /**
   * The `SUMMARY_VERSION` the summary was built with, stamped when collecting stores it. A summary stored before
   * versions were kept has none.
   */
  readonly summaryVersion?: number
  readonly runId: Figure<string>
  readonly traceId: string
  readonly workRef: Figure<string>
  readonly startedAt: Figure<string>
  /** Unknown while the run span has not ended. */
  readonly endedAt: Figure<string>
  /** False while the run span has not ended; the ended figures are then unknown. */
  readonly finished: boolean
  /** Present when no runner wrote the run's end and the sweep closed it: the rule it closed it by. */
  readonly sweptBecause?: string
  readonly outcome: Figure<string>
  /** The error word the run's last exit names (`error.type`, such as `review_failed`); absent when it names none. */
  readonly exitError?: string
  readonly stopRule: Figure<string>
  /**
   * Every stop rule the run met, distinct: a run stopped and taken up again keeps its earlier stops here, while
   * `stopRule` holds the last. Optional: older summaries have none.
   */
  readonly stopRulesMet?: readonly string[]
  readonly rounds: Figure<number>
  readonly totalMs: Figure<number>
  readonly timeToGreenMs: Figure<number>
  /** Pauses the run started. */
  readonly pauses: number
  /** Time waited on a person, from the pause spans. */
  readonly waitedMs: Figure<number>
  readonly seats: readonly SeatSummary[]
  /**
   * Each stretch of `STRETCH_MS` or more in which the run's own processes wrote no record, in time order. Unknown for a
   * run whose records hold no sign of life. Optional: older summaries have none.
   */
  readonly stretches?: Figure<readonly Interval[]>
  /** The clock time while any seat's agent span was open, overlap counted once. */
  readonly agentClockMs: Figure<number>
  readonly roundSummaries: readonly RoundSummary[]
  readonly reviews?: readonly ReviewSummary[]
  readonly securityVerdicts?: readonly SecurityVerdict[]
  /** One entry per record of a round sent back, in time order. Optional: older summaries have none. */
  readonly sendBacks?: readonly SendBackSummary[]
  readonly approvedAt?: Figure<string>
  readonly publishedAt?: Figure<string>
  readonly mergedAt?: Figure<string>
  readonly checks: Figure<{
    readonly ran: Figure<number>
    readonly passed: Figure<number>
    readonly skipped: Figure<number>
    readonly failed: Figure<number>
  }>
  readonly failedNames: Figure<readonly string[]>
  readonly notPassed: readonly NotPassed[]
  /** The failed names the run's `ci` check spans carry, distinct; absent reads as none. A name here is a CI check, never a local one. */
  readonly ciFailedNames?: readonly string[]
  /**
   * The CI results the run recorded with the commit they were read on, one per `ci` check span that names its commit,
   * in time order: the check names that had failed at that reading. Optional: older summaries have none.
   */
  readonly ciReadings?: readonly CiReading[]
  readonly checkTimeMs: Figure<Readonly<Record<string, TimeTotal>>>
  readonly phaseTimeMs: Figure<Readonly<Record<string, TimeTotal>>>
  /** The process the run start names (`vinaya.process.name`): the process for a Vinaya run, the host for a hook run. */
  readonly processName: Figure<string>
  /** Present when a test file wrote the run (`service.name` names one): the file. Such a run is no work of the repository. */
  readonly testFile?: string
  readonly processVersion: Figure<string>
  readonly flowVersion: Figure<string>
  /** The loop's id, the engine that drove it with its version, and the Vinaya release; absent in a summary stored before they were kept. */
  readonly flowId?: Figure<string>
  readonly engine?: Figure<string>
  readonly cliVersion?: Figure<string>
  readonly processDigest: Figure<string>
  /**
   * The workflow the run belongs to: the name its records carry (`vinaya.workflow.name`, the latest when two differ),
   * else a governed run's flow id, else `vinaya-loop`, else `session`. A summary stored before the field existed has
   * none; the questions group it under `unrecorded`.
   */
  readonly workflow?: string
  /** The project names the run's records carry (`vinaya.work.projects`); unknown when they carry none. */
  readonly projects?: Figure<readonly string[]>
  /** The folder the run's session ran in, relative to the repository root (`vinaya.work.folder`); unknown when none is recorded. */
  readonly folder?: Figure<string>
  /** The work group the run start names (`vinaya.work.group`), the tranche the run belongs to. Optional: older summaries have none. */
  readonly workGroup?: Figure<string>
  /** The host the run ran on (`host.id`). Optional: older summaries have none. */
  readonly hostId?: Figure<string>
  /** The digest of the settings the run ran with (`vinaya.settings.digest`). Optional: older summaries have none. */
  readonly settingsDigest?: Figure<string>
  /** One entry per pause, in order; unknown when the run recorded no pause. Optional: older summaries have none. */
  readonly pauseEntries?: Figure<readonly PauseEntry[]>
  /** The ruling kind of each resume by a ruling, in order, a missing one `unknown`; unknown when no resume was by a ruling. */
  readonly rulingKinds?: Figure<readonly string[]>
  /** The category of each review finding, in the order the verdict records list them, a missing one `unknown`. */
  readonly findingCategories?: Figure<readonly string[]>
  /** Per check name, what it judged. Tool figures are unknown when the run recorded no judged-tool event. */
  readonly checkJudged?: Figure<Readonly<Record<string, CheckJudged>>>
  readonly pullRequestNumber: Figure<number>
  readonly pullRequestState: Figure<'open' | 'merged' | 'closed'>
  /** Revert and incident events recorded for the run; zero means none were recorded. */
  readonly reverts: number
  readonly incidents: number
}

type Attrs = OtelRecord['attributes']

function num(attrs: Attrs, key: string): number | null {
  const value = attrs[key]
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function str(attrs: Attrs, key: string): string | null {
  const value = attrs[key]
  return typeof value === 'string' && value !== '' ? value : null
}

function bool(attrs: Attrs, key: string): boolean | null {
  const value = attrs[key]
  return typeof value === 'boolean' ? value : null
}

function list(attrs: Attrs, key: string): unknown[] | null {
  const value = attrs[key]
  return Array.isArray(value) ? value : null
}

function strings(attrs: Attrs, key: string): string[] | null {
  const value = list(attrs, key)
  return value === null ? null : value.filter((v): v is string => typeof v === 'string')
}

function figureOf<T>(value: T | null, reason: string): Figure<T> {
  return value === null ? unknown(reason) : known(value)
}

const hasName = (record: OtelRecord, base: string): boolean =>
  record.name === base || record.name.startsWith(`${base} `)

const isSpan = (record: OtelRecord, base: string): boolean => record.kind === 'span' && hasName(record, base)
const isEvent = (record: OtelRecord, name: string): boolean => record.kind !== 'span' && record.name === name

function ns(value: string | null): bigint | null {
  if (value === null || !/^\d+$/.test(value)) return null
  const parsed = BigInt(value)
  return parsed === 0n ? null : parsed
}

function ms(value: bigint): number {
  return Number(value / 1_000_000n)
}

/** A span's interval, when it ended and its times read in order. */
function intervalOf(record: OtelRecord): Interval | null {
  if (record.kind !== 'span') return null
  const start = ns(record.startTime)
  const end = ns(record.time)
  if (start === null || end === null || end < start) return null
  return { startMs: ms(start), endMs: ms(end) }
}

const isoOf = (value: bigint): string => new Date(ms(value)).toISOString()

const timeOf = (value: string | null, reason: string): Figure<string> => {
  const time = ns(value)
  return time === null ? unknown(reason) : known(isoOf(time))
}

function byTime(a: OtelRecord, b: OtelRecord): number {
  const left = ns(a.time) ?? 0n
  const right = ns(b.time) ?? 0n
  return left < right ? -1 : left > right ? 1 : 0
}

export function clockOf(intervals: readonly Interval[]): number {
  const sorted = [...intervals].sort((a, b) => a.startMs - b.startMs)
  let total = 0
  let reach = Number.NEGATIVE_INFINITY
  for (const { startMs, endMs } of sorted) {
    if (endMs <= reach) continue
    total += endMs - Math.max(startMs, reach)
    reach = endMs
  }
  return total
}

function distinct(values: readonly string[]): string[] {
  return [...new Set(values)].sort()
}

function totals(spans: readonly OtelRecord[], keyOf: (record: OtelRecord) => string): Record<string, TimeTotal> {
  const out: Record<string, { summedMs: number; intervals: number; unfinished: number }> = Object.create(null)
  for (const span of spans) {
    const key = keyOf(span)
    const entry = out[key] ?? { summedMs: 0, intervals: 0, unfinished: 0 }
    out[key] = entry
    const interval = intervalOf(span)
    if (interval === null) entry.unfinished += 1
    else {
      entry.summedMs += interval.endMs - interval.startMs
      entry.intervals += 1
    }
  }
  return out
}

function totalOf(records: readonly OtelRecord[], key: string, what: string): Figure<number> {
  const total = summedCount(records, key)
  return total === null ? unknown(`no checks span recorded ${what}`) : known(total)
}

function summedCount(records: readonly OtelRecord[], key: string): number | null {
  let total: number | null = null
  for (const record of records) {
    const value = num(record.attributes, key)
    if (value !== null) total = (total ?? 0) + value
  }
  return total
}

/** The seat an agent span sits in: its agent name, else its seat stamp, else the tail of its name. */
function seatOfAgent(record: OtelRecord): string {
  const named = str(record.attributes, A.agentName) ?? str(record.attributes, A.seat)
  if (named !== null) return named
  const rest = record.name.slice(S.agent.length).trim()
  return rest === '' ? 'unrecorded' : rest
}

function seatModels(attrs: Attrs): Map<string, string> {
  const out = new Map<string, string>()
  for (const entry of strings(attrs, A.runSeatModels) ?? []) {
    const at = entry.indexOf('=')
    if (at > 0) out.set(entry.slice(0, at), entry.slice(at + 1))
  }
  return out
}

/** The `error.type` an agent span records when the coding agent stopped on its usage limit. */
export const USAGE_LIMIT_ERROR = 'usage_limit'

function summarizeSeats(
  records: readonly OtelRecord[],
  runAttrs: Attrs
): { seats: SeatSummary[]; intervals: Interval[] } {
  const spans = records.filter((r) => isSpan(r, S.agent))
  const startedOnly = records.filter(
    (r) => r.kind === 'started' && r.name === E.agentStarted && !spans.some((s) => s.spanId === r.spanId)
  )
  // A usage event for a span another writer started fills what the span itself lacks.
  const usageEvents = records.filter((r) => isEvent(r, E.usageRecorded))
  const named = new Map<string, string>(seatModels(runAttrs))
  const seatNames = new Set<string>([...(strings(runAttrs, A.runSeats) ?? []), ...named.keys()])
  for (const r of [...spans, ...startedOnly]) seatNames.add(seatOfAgent(r))

  const codingAgents = new Set<string>(
    [...spans, ...startedOnly].map((r) => str(r.attributes, A.codingAgent)).filter((v): v is string => v !== null)
  )
  const namedIn = (value: string | null | undefined): string[] =>
    (value ?? '')
      .split(',')
      .map((m) => m.trim())
      .filter((m) => m !== '' && !codingAgents.has(m))
  const reportedFor = new Map<string, Set<string>>()
  for (const span of spans) {
    const asked = str(span.attributes, A.requestModel)
    const [reported, ...more] = namedIn(str(span.attributes, A.responseModel))
    if (asked !== null && reported !== undefined && more.length === 0)
      reportedFor.set(asked, (reportedFor.get(asked) ?? new Set()).add(reported))
  }
  // A name two turns reported as different exact models says nothing about a third: it stays as asked.
  const exact = (asked: string): string => {
    const reported = [...(reportedFor.get(asked) ?? [])]
    return reported.length === 1 ? (reported[0] as string) : asked
  }
  const seats: SeatSummary[] = []
  const all: Interval[] = []
  for (const seat of [...seatNames].sort()) {
    const mine = spans.filter((r) => seatOfAgent(r) === seat)
    const open = startedOnly.filter((r) => seatOfAgent(r) === seat).length
    const fromStart = named.get(seat)
    const intervals: Interval[] = []
    let timed = 0
    let sum = 0
    let unfinished = open
    const tokens = { input: [] as number[], output: [] as number[], cache: [] as number[], cost: [] as number[] }
    const kinds: string[] = []
    const reasons: string[] = []
    let unknownUsage = 0
    let usageLimited = 0
    let unknownCost = 0
    // Per turn, what the agent reported, else what it was asked to run; the run start only when no turn names one.
    // A turn that reported none (cut off, or an agent that reports no model) still ran on the model it was asked for,
    // whatever the seat's other turns reported. One turn may report several models, comma-separated.
    // A value equal to a coding agent this run's agent spans record is a vendor, not a model.
    // A name asked for (`opus`) that another turn of the run reported as one exact model is that model.
    const own = [...mine, ...startedOnly.filter((r) => seatOfAgent(r) === seat)]
    const ofTurns = own.flatMap((r) => {
      const reported = namedIn(str(r.attributes, A.responseModel))
      if (reported.length > 0) return reported
      return namedIn(str(r.attributes, A.requestModel)).map(exact)
    })
    const models = new Set<string>(ofTurns.length > 0 ? ofTurns : namedIn(fromStart))
    for (const span of mine) {
      const interval = intervalOf(span)
      if (interval === null) unfinished += 1
      else {
        intervals.push(interval)
        sum += interval.endMs - interval.startMs
        timed += 1
      }
      const extra = usageEvents.filter((e) => e.traceId === span.traceId && e.spanId === span.spanId).sort(byTime)
      const read = (key: string): { attrs: Attrs; value: number | null } => {
        const own = num(span.attributes, key)
        if (own !== null) return { attrs: span.attributes, value: own }
        for (const e of extra) {
          const value = num(e.attributes, key)
          if (value !== null) return { attrs: e.attributes, value }
        }
        return { attrs: span.attributes, value: null }
      }
      const text = (key: string): string | null =>
        str(span.attributes, key) ?? extra.map((e) => str(e.attributes, key)).find((v) => v != null) ?? null
      const recordedInput = read(A.usageInputTokens).value
      const output = read(A.usageOutputTokens).value
      const cache = read(A.usageCacheReadInputTokens).value
      // Input includes the cache read, so an input below its own cache read was written by a writer that left the
      // cache read out: it is added back, and every turn's input then means the same.
      const input =
        recordedInput !== null && cache !== null && recordedInput < cache ? recordedInput + cache : recordedInput
      const cost = read(A.usageCost).value
      const usageReason = text(A.usageUnknownReason)
      if (input === null && output === null && cache === null) {
        // A turn the coding agent's usage limit cut off reported no tokens: counted apart, never as zero.
        if (str(span.attributes, A.errorType) === USAGE_LIMIT_ERROR) usageLimited += 1
        else {
          unknownUsage += 1
          reasons.push(usageReason ?? 'no usage recorded')
        }
      } else {
        if (input !== null) tokens.input.push(input)
        if (output !== null) tokens.output.push(output)
        if (cache !== null) tokens.cache.push(cache)
      }
      if (cost === null) {
        unknownCost += 1
        reasons.push(text(A.usageCostUnknownReason) ?? usageReason ?? 'no cost recorded')
      } else {
        tokens.cost.push(cost)
        const kind = text(A.usageCostKind)
        if (kind !== null) kinds.push(kind)
      }
    }
    const reasonNone = (what: string): string =>
      mine.length === 0
        ? 'no agent span for the seat'
        : usageLimited > 0 && what !== 'cost'
          ? `no ${what} recorded; ${usageLimited} agent span(s) cut off by a usage limit never reported theirs`
          : `no ${what} recorded`
    const total = (values: number[], what: string): Figure<number> =>
      values.length === 0 ? unknown(reasonNone(what)) : known(values.reduce((a, b) => a + b, 0))
    all.push(...intervals)
    seats.push({
      seat,
      models: distinct([...models]),
      agentTimeMs:
        timed === 0
          ? unknown(mine.length === 0 && open === 0 ? 'no agent span for the seat' : 'no agent span ended')
          : known(sum),
      intervals,
      unfinishedSpans: unfinished,
      inputTokens: total(tokens.input, 'input tokens'),
      outputTokens: total(tokens.output, 'output tokens'),
      cacheReadTokens: total(tokens.cache, 'cache-read tokens'),
      cost: total(tokens.cost, 'cost'),
      costKinds: distinct(kinds),
      unknownUsageSpans: unknownUsage,
      usageLimitedSpans: usageLimited,
      unknownCostSpans: unknownCost,
      unknownReasons: distinct(reasons)
    })
  }
  return { seats, intervals: all }
}

/** A verdict word that passes a change. */
const PASSING_VERDICTS: ReadonlySet<string> = new Set(['approve', 'APPROVE', 'PASS'])

/** Whether the run recorded that it ended ready: its approved stop, or a run span ending ready. */
const recordedReady = (records: readonly OtelRecord[]): boolean =>
  records.some(
    (r) =>
      (isEvent(r, E.stopRuleMet) && str(r.attributes, A.rule) === 'approved') ||
      (isSpan(r, S.run) && str(r.attributes, A.runOutcome) === 'ready')
  )

function summarizeRounds(records: readonly OtelRecord[]): RoundSummary[] {
  const spans = records.filter((r) => isSpan(r, S.round))
  const started = records.filter((r) => r.kind === 'started' && r.name === E.roundStarted)
  const roundSpanIds = new Map<string, number>()
  const numbers = new Set<number>()
  for (const r of [...spans, ...started]) {
    const n = num(r.attributes, A.roundNumber)
    if (n === null) continue
    numbers.add(n)
    roundSpanIds.set(`${r.traceId}:${r.spanId}`, n)
  }
  const agentSpanRounds = new Map<string, number>()
  for (const r of records) {
    if (!(isSpan(r, S.agent) || (r.kind === 'started' && r.name === E.agentStarted))) continue
    const n = num(r.attributes, A.roundNumber)
    if (n !== null) agentSpanRounds.set(`${r.traceId}:${r.spanId}`, n)
  }
  const roundOf = (r: OtelRecord): number | null =>
    roundSpanIds.get(`${r.traceId}:${r.spanId}`) ??
    agentSpanRounds.get(`${r.traceId}:${r.spanId}`) ??
    num(r.attributes, A.roundNumber) ??
    num(r.attributes, A.round)
  const inRound = (name: string, n: number): OtelRecord[] =>
    records.filter((r) => isEvent(r, name) && roundOf(r) === n).sort(byTime)

  const ready = recordedReady(records)
  // A round named only by a turn is still the newest one.
  const lastRound = highestRoundNamed(records) ?? Math.max(...numbers)
  return [...numbers]
    .sort((a, b) => a - b)
    .map((n): RoundSummary => {
      // A reopened round closes more than once: its result is its newest close's.
      // A resume closes what it finds open as stopped: with no turn since the earlier close, that result stands.
      const turns = records.filter(
        (r) => ((r.kind === 'started' && r.name === E.agentStarted) || isSpan(r, S.agent)) && roundOf(r) === n
      )
      const closes: OtelRecord[] = []
      for (const close of spans.filter((r) => num(r.attributes, A.roundNumber) === n).sort(byTime)) {
        const before = closes.at(-1)
        const idle =
          before !== undefined &&
          str(close.attributes, A.roundOutcome) === 'stopped' &&
          !turns.some((t) => {
            const at = ns(t.startTime ?? t.time) ?? 0n
            return at > (ns(before.time) ?? 0n) && at < (ns(close.time) ?? 0n)
          })
        if (!idle) closes.push(close)
      }
      const span = closes.at(-1)
      const attrs = span?.attributes ?? {}
      const finished = span !== undefined && intervalOf(span) !== null
      const closedNs = span === undefined ? null : ns(span.time)
      const ended = (key: string, what: string): Figure<number> =>
        figureOf(num(attrs, key), span === undefined ? 'round span not ended' : `no ${what} recorded`)
      const laterTurns = closedNs === null ? [] : turns.filter((r) => (ns(r.startTime ?? r.time) ?? 0n) > closedNs)
      // A review recorded with no round after this round's close, before any later round began, belongs to it: work
      // carried on past a close is recorded with no round number.
      const laterRoundAt = records.reduce<bigint | null>((first, r) => {
        const at = (roundOf(r) ?? 0) > n ? ns(r.startTime ?? r.time) : null
        return at !== null && (first === null || at < first) ? at : first
      }, null)
      const carriedOn =
        closedNs === null
          ? []
          : records.filter((r) => {
              if (!isEvent(r, E.reviewVerdicts) || roundOf(r) !== null) return false
              const at = ns(r.time) ?? 0n
              return at > closedNs && (laterRoundAt === null || at < laterRoundAt)
            })
      // Each seat's latest verdict in the round counts; an event whose seats all gave a later verdict is replaced.
      const verdictEvents = [...inRound(E.reviewVerdicts, n), ...carriedOn].sort(byTime)
      const latestFor = new Map<string, number>()
      verdictEvents.forEach((event, index) => {
        for (const seat of strings(event.attributes, A.seats) ?? []) latestFor.set(seat, index)
      })
      const current = verdictEvents.filter((event, index) => {
        const seats = strings(event.attributes, A.seats) ?? []
        return seats.length === 0
          ? index === verdictEvents.length - 1
          : seats.some((seat) => latestFor.get(seat) === index)
      })
      let verdicts: RoundSummary['verdicts'] = unknown('no review verdicts recorded for the round')
      let findings: RoundSummary['findings'] = unknown('no review verdicts recorded for the round')
      let findingCategories: Figure<readonly string[]> = unknown('no review verdicts recorded for the round')
      if (current.length > 0) {
        const map: Record<string, string> = Object.create(null)
        for (const event of current) {
          const index = verdictEvents.indexOf(event)
          const given = strings(event.attributes, A.verdicts) ?? []
          for (const [i, seat] of (strings(event.attributes, A.seats) ?? []).entries()) {
            const verdict = given[i]
            if (verdict !== undefined && latestFor.get(seat) === index) map[seat] = verdict
          }
        }
        verdicts = known(map)
        const recorded = current.filter((event) => strings(event.attributes, A.findingSeverities) !== null)
        if (recorded.length === 0) {
          findings = unknown('no finding severities recorded for the round')
          findingCategories = unknown('no finding severities recorded for the round')
        } else {
          const categoryList: string[] = []
          const bySeverity: Record<string, number> = Object.create(null)
          const bySeat: Record<string, { total: number; blocking: number }> = Object.create(null)
          let total = 0
          let blockingCount = 0
          for (const event of recorded) {
            const index = verdictEvents.indexOf(event)
            const severities = strings(event.attributes, A.findingSeverities) ?? []
            const blocking = list(event.attributes, A.findingBlocking)
            const categories = strings(event.attributes, A.findingCategories)
            const findingSeats = strings(event.attributes, A.findingSeats)
            severities.forEach((severity, i) => {
              // A finding of a seat that gave a later verdict in the round is replaced with that verdict.
              const of = findingSeats?.[i]
              if (of && latestFor.has(of) && latestFor.get(of) !== index) return
              categoryList.push(categories?.[i] || UNKNOWN_VALUE)
              total += 1
              bySeverity[severity] = (bySeverity[severity] ?? 0) + 1
              const blocks = blocking?.[i] === true
              if (blocks) blockingCount += 1
              const seat = findingSeats?.[i] ? (findingSeats[i] as string) : 'unrecorded'
              const entry = bySeat[seat] ?? { total: 0, blocking: 0 }
              bySeat[seat] = entry
              entry.total += 1
              if (blocks) entry.blocking += 1
            })
          }
          findings = known({ total, bySeverity, blocking: blockingCount, notBlocking: total - blockingCount, bySeat })
          findingCategories = known(categoryList)
        }
      }

      // Work after the newest close leaves the round without a result, until the run records that it ended ready:
      // then the newest round, every verdict of it passing, is green and ends with its last turn.
      const closedGreen = str(attrs, A.roundOutcome) === 'green'
      const given = verdicts.known ? Object.values(verdicts.value) : []
      const allPass = given.every((v) => PASSING_VERDICTS.has(v))
      // A round closed green stays green unless a later review of it did not pass; another turns green only as the
      // newest round, every verdict of it passing.
      const passed = finished && ready && allPass && (closedGreen || (n === lastRound && given.length > 0))
      const open = !passed && laterTurns.length > 0
      // A round closed once, or closed green with no review after, runs for its close's own interval. One closed again,
      // or found green later, runs from its first close's start to its last turn.
      const carriedToGreen = passed && (!closedGreen || carriedOn.length > 0)
      const starts = closes.flatMap((r) => {
        const at = ns(r.startTime)
        return at === null ? [] : [ms(at)]
      })
      const ends = [
        ...(closedNs === null ? [] : [closedNs]),
        ...(carriedToGreen ? laterTurns.filter((r) => isSpan(r, S.agent)).map((r) => ns(r.time) ?? 0n) : [])
      ]
      const interval = span === undefined ? null : intervalOf(span)
      const lasted: Figure<number> =
        interval === null
          ? unknown('round span not ended')
          : open
            ? unknown('round reopened, not closed again')
            : known(Math.max(...ends.map((at) => ms(at))) - Math.min(...starts))

      const confidences = inRound(E.confidenceStated, n)
      const stated = confidences.map((e) => num(e.attributes, A.confidence)).filter((v): v is number => v !== null)
      const flags = confidences
        .map((e) => bool(e.attributes, A.confidenceAfterExtraTurn))
        .filter((v): v is boolean => v !== null)
      const compared = inRound(E.findingsCompared, n).at(-1)

      return {
        number: n,
        outcome: passed
          ? known('green')
          : open
            ? unknown('round reopened, not closed again')
            : figureOf(str(attrs, A.roundOutcome), finished ? 'no round outcome recorded' : 'round span not ended'),
        filesChanged: ended(A.roundFilesChanged, 'files changed'),
        linesAdded: ended(A.roundLinesAdded, 'lines added'),
        linesRemoved: ended(A.roundLinesRemoved, 'lines removed'),
        timeMs: lasted,
        verdicts,
        findings,
        findingCategories,
        confidence:
          stated.length === 0
            ? unknown('no confidence stated in the round')
            : known(stated[stated.length - 1] as number),
        extraTurnSpent:
          flags.length === 0
            ? unknown('no confidence statement says whether the extra turn was spent')
            : known(flags.includes(true)),
        comparison:
          compared === undefined
            ? unknown('no findings comparison recorded for the round')
            : known({
                open: strings(compared.attributes, A.findingsOpen) ?? [],
                resolved: strings(compared.attributes, A.findingsResolved) ?? [],
                new: strings(compared.attributes, A.findingsNew) ?? [],
                recurring: strings(compared.attributes, A.findingsRecurring) ?? [],
                ...identitiesOf(compared.attributes)
              })
      }
    })
}

/** The durable finding identities a comparison recorded; nothing at all for one that recorded none. */
function identitiesOf(attributes: Attrs): { identities?: FindingIdentities } {
  const open = strings(attributes, A.findingsOpenIds)
  return open === null
    ? {}
    : {
        identities: {
          open,
          carried: strings(attributes, A.findingsCarriedIds) ?? [],
          new: strings(attributes, A.findingsNewIds) ?? [],
          resolved: strings(attributes, A.findingsResolvedIds) ?? [],
          reopened: strings(attributes, A.findingsReopenedIds) ?? []
        }
      }
}

function pullRequestNumber(records: readonly OtelRecord[]): Figure<number> {
  const opened = records.filter((r) => isEvent(r, E.changeOpened)).sort(byTime)
  const id = opened
    .map((r) => r.attributes[A.change])
    .filter((v) => v !== undefined && v !== null)
    .at(-1)
  if (id === undefined) return unknown('no change opened event recorded')
  const digits = typeof id === 'number' ? String(id) : typeof id === 'string' ? (/\d+/.exec(id)?.[0] ?? '') : ''
  return digits === '' ? unknown('the opened change names no number') : known(Number(digits))
}

/**
 * A fact the forge sync writes into a run from what GitHub says: its pull request and CI. A writer that wrote only
 * these is the sync, never the run's own process, and its records' times say when the sync ran.
 */
export function forgeFact(record: OtelRecord): boolean {
  return (
    record.name.startsWith('vinaya.change.') || record.name.startsWith('vinaya.checks') || record.name === E.stopRuleMet
  )
}

/**
 * A record of a use of the Advisor or of the decision on its advice. It is no work of the run: it may be written long
 * after the run's last record, by the run's own writer or by another, and its tokens are not the run's.
 */
export function adviceRecord(record: OtelRecord): boolean {
  return record.name.startsWith('vinaya.advice.')
}

function sessionOf(record: OtelRecord | undefined, absent: string): AdviceSession {
  const attrs = record?.attributes ?? {}
  const why = (what: string): string => (record === undefined ? absent : `no ${what} recorded`)
  return {
    recorded: record !== undefined,
    agent: figureOf(str(attrs, A.codingAgent), why('agent')),
    model: figureOf(str(attrs, A.requestModel), why('model')),
    durationMs: figureOf(num(attrs, A.adviceDurationMs), why('duration')),
    inputTokens: figureOf(num(attrs, A.adviceInputTokens), why('input tokens')),
    outputTokens: figureOf(num(attrs, A.adviceOutputTokens), why('output tokens')),
    cacheReadTokens: figureOf(num(attrs, A.adviceCacheReadInputTokens), why('cache-read tokens'))
  }
}

/** The pause's question a record of the Advisor names, or `null` when it names none. */
function adviceQuestionOf(record: OtelRecord): string | null {
  const key = str(record.attributes, A.questionKey)
  return key === null
    ? null
    : JSON.stringify([num(record.attributes, A.adviceIssue), num(record.attributes, A.roundNumber), key])
}

/**
 * One entry per question of a pause, in the order of its first record. The records of one advice are joined by its id,
 * a record read twice counts once and of several of one kind the newest counts. A not-asked record is joined by its
 * pause's question and says nothing once an advice on that question is recorded.
 */
function adviceOf(records: readonly OtelRecord[]): AdviceQuestion[] {
  const unique = [...new Map(records.map((r) => [identityOf(r), r])).values()].sort(byTime)
  const idOf = (r: OtelRecord): string | null => str(r.attributes, A.adviceId)
  const byId = new Map<string, OtelRecord[]>()
  for (const r of unique) {
    const id = idOf(r)
    if (id !== null && r.name !== E.adviceNotAsked) byId.set(id, [...(byId.get(id) ?? []), r])
  }
  const questions = new Map<string, OtelRecord[]>()
  for (const r of unique) {
    const question = adviceQuestionOf(r)
    if (question !== null) questions.set(question, [...(questions.get(question) ?? []), r])
  }
  return [...questions.values()].flatMap((mine): AdviceQuestion[] => {
    const newest = mine.filter((r) => r.name !== E.adviceNotAsked && idOf(r) !== null).at(-1)
    const advice = newest === undefined ? [] : (byId.get(idOf(newest) as string) as OtelRecord[])
    const notAsked = mine.filter((r) => r.name === E.adviceNotAsked).at(-1)
    const named = newest ?? notAsked
    if (named === undefined) return []
    const asked = newest !== undefined
    const of = (name: string): OtelRecord | undefined => advice.filter((r) => r.name === name).at(-1)
    const answered = of(E.adviceAnswered)
    const checked = of(E.adviceChecked)
    const decided = of(E.adviceDecided)
    const figure = (record: OtelRecord | undefined, key: string, none: string, unnamed: string): Figure<string> =>
      !asked
        ? unknown('the Advisor was not asked')
        : record === undefined
          ? unknown(none)
          : figureOf(str(record.attributes, key), unnamed)
    const absent = (none: string): string => (asked ? none : 'the Advisor was not asked')
    return [
      {
        round: num(named.attributes, A.roundNumber),
        key: str(named.attributes, A.questionKey) as string,
        asked,
        notAskedReason: asked
          ? unknown('the Advisor was asked')
          : figureOf(str(named.attributes, A.reason), 'no reason recorded'),
        answer: figure(answered, A.adviceOutcome, 'no answer recorded', 'no outcome recorded'),
        check: figure(checked, A.adviceOutcome, 'no check recorded', 'no outcome recorded'),
        decision: figure(decided, A.adviceDecision, 'no decision recorded', 'no decision recorded'),
        advisor: sessionOf(answered, absent('no answer recorded')),
        checker: sessionOf(checked, absent('no check recorded'))
      }
    ]
  })
}

/** What a process of the run wrote in doing the run's work: neither a forge fact nor a record of the Advisor. */
export function runWork(record: OtelRecord): boolean {
  return !forgeFact(record) && !adviceRecord(record)
}

/** The writers of a run's own processes: every writer that wrote some of the run's work. */
function runWritersOf(records: readonly OtelRecord[]): Set<string | null> {
  return new Set(records.filter(runWork).map((r) => r.writerId))
}

/** The shortest silence of a run's own processes that is kept as a stretch. */
export const STRETCH_MS = 10 * 60 * 1000

/**
 * The stretches without a record: from one record of the run's own writers to the next, `STRETCH_MS` or more apart.
 * Only a process that keeps a run open writes signs of life, so without one among them a silence says nothing and the
 * stretches are unknown. Facts the forge sync writes are left out, as is every time after the run's end. A span's
 * start and end both show the run writing. A stretch never reaches past the last record.
 */
export function stretchesOf(records: readonly OtelRecord[]): Figure<readonly Interval[]> {
  const writers = runWritersOf(records)
  const own = records.filter((r) => writers.has(r.writerId) && runWork(r))
  let end: bigint | null = null
  for (const r of records) {
    if (!isSpan(r, S.run) || r.parentSpanId !== null) continue
    const at = ns(r.time)
    if (at !== null && (end === null || at > end)) end = at
  }
  const within = (at: bigint | null): at is bigint => at !== null && (end === null || at <= end)
  if (!own.some((r) => isEvent(r, E.alive) && within(ns(r.time))))
    return unknown('no sign of life recorded, so a silence says nothing')
  const times = own
    .flatMap((r) => (r.kind === 'span' ? [ns(r.startTime), ns(r.time)] : [ns(r.time)]))
    .filter(within)
    .map(ms)
    .sort((a, b) => a - b)
  return known(
    times.slice(1).flatMap((next, i) => {
      const previous = times[i] as number
      return next - previous >= STRETCH_MS ? [{ startMs: previous, endMs: next }] : []
    })
  )
}

/** The highest round number any of a run's records names, by its round number or its round stamp; `null` for none. */
function highestRoundNamed(records: readonly OtelRecord[]): number | null {
  let highest: number | null = null
  for (const r of records) {
    for (const n of [num(r.attributes, A.roundNumber), num(r.attributes, A.round)]) {
      if (n !== null && Number.isInteger(n) && n >= 1 && (highest === null || n > highest)) highest = n
    }
  }
  return highest
}

const UNKNOWN_VALUE = 'unknown'

/** A value no record names, told apart from one recorded as `unknown`. */
const UNRECORDED = 'unrecorded'

type RecordedPause = {
  /** The trace and span id, which the pauses of one round of an older run share. */
  readonly key: string
  readonly at: bigint
  readonly start: OtelRecord | null
  /** The span that ended this pause; `null` when the records hold none for it. */
  readonly span: OtelRecord | null
  /** It has no end of its own, though another pause under its id has one: the end was lost. */
  readonly endLost: boolean
}

/**
 * The run's pauses in the order they started: one per recorded start, a start read twice counted once by its event
 * identity, and one per pause span that has no start. Where several starts share one id, an ended span belongs to the
 * start whose time is the span's start time, and no other start is given an end.
 */
function pausesOf(records: readonly OtelRecord[]): RecordedPause[] {
  const groups = new Map<string, { starts: Map<string, OtelRecord>; spans: OtelRecord[] }>()
  for (const r of records) {
    const isStart = r.kind === 'started' && r.name === E.pauseStarted
    if (!isStart && !isSpan(r, S.pause)) continue
    const key = `${r.traceId}:${r.spanId}`
    const group = groups.get(key) ?? { starts: new Map<string, OtelRecord>(), spans: [] }
    groups.set(key, group)
    if (isStart) group.starts.set(identityOf(r), r)
    else group.spans.push(r)
  }
  const pauses: RecordedPause[] = []
  for (const [key, { starts, spans }] of groups) {
    const ended = spans.find((r) => intervalOf(r) !== null)
    if (starts.size === 0) {
      const span = ended ?? (spans[0] as OtelRecord)
      pauses.push({ key, at: ns(span.startTime) ?? ns(span.time) ?? 0n, start: null, span, endLost: false })
      continue
    }
    for (const start of starts.values()) {
      const span =
        starts.size === 1
          ? (ended ?? spans[0])
          : spans.find((r) => intervalOf(r) !== null && ns(r.startTime) === ns(start.time))
      pauses.push({
        key,
        at: ns(start.time) ?? 0n,
        start,
        span: span ?? null,
        endLost: span === undefined && ended !== undefined
      })
    }
  }
  return pauses.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0))
}

function pauseEntriesOf(records: readonly OtelRecord[]): Figure<readonly PauseEntry[]> {
  const pauses = pausesOf(records)
  if (pauses.length === 0) return unknown('no pause recorded')
  // A verification names a span id. Where pauses share one, it is read as the latest of them begun by then.
  const verified = new Map<RecordedPause, string>()
  for (const r of records.filter((r) => isEvent(r, E.pauseVerified)).sort(byTime)) {
    const cause = str(r.attributes, A.pauseCause)
    const mine = pauses.filter((p) => p.key === `${r.traceId}:${r.spanId}`)
    const target = mine.filter((p) => p.at <= (ns(r.time) ?? 0n)).at(-1) ?? mine[0]
    if (cause !== null && target !== undefined) verified.set(target, cause)
  }
  /** Per round, why and cause: whether the run itself ended the latest such pause. */
  const endedByRun = new Map<string, boolean>()
  const entries = pauses.map((pause): PauseEntry => {
    const sources = [pause.start, pause.span].filter((r): r is OtelRecord => r !== null)
    const read = <T>(of: (attrs: Attrs) => T | null): T | null =>
      sources.map((r) => of(r.attributes)).find((v) => v !== null) ?? null
    const why = read((attrs) => str(attrs, A.pauseWhy)) ?? UNKNOWN_VALUE
    const cause = read((attrs) => str(attrs, A.pauseCause)) ?? UNRECORDED
    const round = read((attrs) => num(attrs, A.roundNumber))
    const span = pause.span !== null && intervalOf(pause.span) !== null ? pause.span : null
    const by = span === null ? UNRECORDED : (str(span.attributes, A.pauseBy) ?? UNRECORDED)
    const kind = span === null ? null : str(span.attributes, A.rulingKind)
    const ruled = by === 'person' || kind !== null
    const same = JSON.stringify([round, why, cause])
    const raisedAgain = round !== null && endedByRun.get(same) === true
    endedByRun.set(same, by === 'run' && !ruled)
    const noEnd = 'no end of the pause recorded'
    return {
      why,
      cause,
      verifiedCause: verified.get(pause) ?? null,
      startedAt: timeOf(
        ns(pause.start?.time ?? null) === null ? (pause.span?.startTime ?? null) : (pause.start?.time ?? null),
        'no start of the pause recorded'
      ),
      ...(round === null ? {} : { round }),
      end: span === null ? unknown(noEnd) : known({ at: isoOf(ns(span.time) as bigint), by }),
      ruling: span === null ? unknown(noEnd) : known(ruled ? (kind ?? UNKNOWN_VALUE) : null),
      raisedAgain
    }
  })
  return known(entries)
}

export const NOT_REVIEWED = 'not_reviewed'

/** The run's send-back records, each with the failing files its parallel attribute lists name. */
function sendBacksOf(records: readonly OtelRecord[]): SendBackSummary[] {
  const events = new Map<string, OtelRecord>()
  for (const record of records) {
    if (isEvent(record, E.roundSentBack)) events.set(identityOf(record), record)
  }
  return [...events.values()].sort(byTime).map((record) => {
    const a = record.attributes
    const files = list(a, A.sendBackTestFiles) ?? []
    const changed = list(a, A.sendBackTestChanged) ?? []
    const counts = [A.sendBackTestRuns, A.sendBackTestPassed, A.sendBackTestFailed].map((key) => list(a, key) ?? [])
    const count = (values: unknown[] | undefined, i: number): number => {
      const value = values?.[i]
      return typeof value === 'number' ? value : 0
    }
    return {
      at: timeOf(record.time, 'no send-back time recorded'),
      round: num(a, A.roundNumber),
      cause: str(a, A.sendBackCause) ?? UNKNOWN_VALUE,
      tests: files.flatMap((file, i) =>
        typeof file !== 'string'
          ? []
          : [
              {
                file,
                changed: changed[i] === 'true' ? true : changed[i] === 'false' ? false : null,
                runs: count(counts[0], i),
                passed: count(counts[1], i),
                failed: count(counts[2], i)
              }
            ]
      ),
      testsOmitted: num(a, A.sendBackTestsOmitted) ?? 0
    }
  })
}

/** Verdict events have their own identities even when successive reviews share a round number. */
function reviewsOf(records: readonly OtelRecord[]): {
  reviews: ReviewSummary[]
  securityVerdicts: SecurityVerdict[]
} {
  const events = new Map<string, OtelRecord>()
  for (const record of records) {
    if (isEvent(record, E.reviewVerdicts)) events.set(identityOf(record), record)
  }
  const reviews: ReviewSummary[] = []
  const securityVerdicts: SecurityVerdict[] = []
  const pending = new Map<string, { record: OtelRecord; verdict: string }>()
  let previousRound: string | undefined
  // Unknown times preserve their position among the inputs, since they cannot be ordered by time.
  const ordered = [...events.values()]
  const timed = ordered.filter((event) => ns(event.time) !== null).sort(byTime)
  let nextTimed = 0
  for (const entry of ordered) {
    const record = ns(entry.time) === null ? entry : (timed[nextTimed++] as OtelRecord)
    const a = record.attributes
    const seats = strings(a, A.seats) ?? []
    const verdicts = strings(a, A.verdicts) ?? []
    const round = String(num(a, A.roundNumber) ?? num(a, A.round) ?? record.spanId)
    if (previousRound !== round || seats.some((seat) => pending.has(seat))) pending.clear()
    previousRound = round
    const at = timeOf(record.time, 'no verdict time recorded')
    const blocking = list(a, A.findingBlocking) ?? []
    const findingSeats = strings(a, A.findingSeats) ?? []
    seats.forEach((seat, i) => {
      const verdict = verdicts[i]
      // `not_reviewed` records that the seat returned no verdict.
      if (seat === '' || verdict === undefined || verdict === '' || verdict === NOT_REVIEWED) return
      pending.set(seat, { record, verdict })
      if (seat === 'security') {
        const count = blocking.filter(
          (blocks, index) =>
            blocks === true && (findingSeats[index] === seat || (!findingSeats[index] && seats.length === 1))
        ).length
        securityVerdicts.push({
          at,
          approved: verdict === 'approve',
          blocking: Math.max(count, seats.length === 1 ? (num(a, A.blockingCount) ?? 0) : 0)
        })
      }
    })
    if (pending.size !== 2) continue
    const pair = [...pending.values()]
    const blockingKinds: string[] = []
    let count = 0
    for (const event of new Set(pair.map((seat) => seat.record))) {
      const flags = list(event.attributes, A.findingBlocking) ?? []
      const kinds = strings(event.attributes, A.findingCategories) ?? []
      const recorded = flags.flatMap((blocks, i) => (blocks === true ? [kinds[i] || UNKNOWN_VALUE] : []))
      const total = Math.max(recorded.length, num(event.attributes, A.blockingCount) ?? 0)
      count += total
      blockingKinds.push(...recorded)
      for (let i = recorded.length; i < total; i++) blockingKinds.push(UNKNOWN_VALUE)
    }
    reviews.push({
      at: pair.every((seat) => ns(seat.record.time) !== null) ? at : unknown('no time for one or more verdicts'),
      allApproved: pair.every((seat) => seat.verdict === 'approve'),
      blocking: count,
      blockingKinds
    })
    pending.clear()
  }
  return { reviews, securityVerdicts }
}

function rulingKindsOf(records: readonly OtelRecord[]): Figure<readonly string[]> {
  const resumes = records
    .filter(
      (r) =>
        isSpan(r, S.pause) && (str(r.attributes, A.pauseBy) === 'person' || str(r.attributes, A.rulingKind) !== null)
    )
    .sort(byTime)
  if (resumes.length === 0) return unknown('no resume by a ruling recorded')
  return known(resumes.map((r) => str(r.attributes, A.rulingKind) ?? UNKNOWN_VALUE))
}

function findingCategoriesOf(records: readonly OtelRecord[]): Figure<readonly string[]> {
  const out: string[] = []
  let any = false
  for (const event of records.filter((r) => isEvent(r, E.reviewVerdicts)).sort(byTime)) {
    const severities = strings(event.attributes, A.findingSeverities)
    if (severities === null) continue
    any = true
    const categories = strings(event.attributes, A.findingCategories)
    for (let i = 0; i < severities.length; i += 1) out.push(categories?.[i] || UNKNOWN_VALUE)
  }
  return any ? known(out) : unknown('no review finding recorded')
}

function checkJudgedOf(
  records: readonly OtelRecord[],
  checkSpans: readonly OtelRecord[],
  notPassed: readonly NotPassed[]
): Figure<Readonly<Record<string, CheckJudged>>> {
  const judged = records.filter((r) => isEvent(r, E.toolJudged))
  const ranSpans = checkSpans.filter((r) => strings(r.attributes, A.checksRanNames) !== null)
  if (judged.length === 0 && ranSpans.length === 0 && notPassed.length === 0)
    return unknown('no judged-tool event, check run names or not-passed event recorded')
  const isWrite = (r: OtelRecord): boolean => str(r.attributes, A.checkWhere) === 'write'
  const ranCount = (spans: readonly OtelRecord[], name: string): number =>
    spans.reduce((sum, r) => sum + (strings(r.attributes, A.checksRanNames) ?? []).filter((n) => n === name).length, 0)
  const gateSpans = ranSpans.filter((r) => !isWrite(r))
  const writeSpans = ranSpans.filter(isWrite)
  const noSpan = 'no check span recorded the names it ran'
  const noRun = 'no check run names or not-passed event recorded'
  const judgedBy = (r: OtelRecord): string[] => {
    const many = strings(r.attributes, A.toolJudgedBy)
    if (many !== null) return many
    const one = str(r.attributes, A.toolJudgedBy)
    return one === null ? [] : [one]
  }
  // A record may stand for a count of calls with one tool and outcome; one with no number is one call.
  const callsOf = (rows: readonly OtelRecord[]): number =>
    rows.reduce((sum, r) => sum + (num(r.attributes, A.checksRan) ?? 1), 0)
  const names = new Set<string>()
  for (const r of judged) {
    for (const name of judgedBy(r)) names.add(name)
    const refused = str(r.attributes, A.toolRefusedBy)
    if (refused !== null) names.add(refused)
  }
  for (const r of ranSpans) for (const name of strings(r.attributes, A.checksRanNames) ?? []) names.add(name)
  for (const n of notPassed) names.add(n.name)
  const noTools = 'no judged-tool event recorded'
  const out: Record<string, CheckJudged> = Object.create(null)
  for (const name of [...names].sort()) {
    const refusals = judged.filter((r) => str(r.attributes, A.toolRefusedBy) === name)
    const reasons: Record<string, number> = Object.create(null)
    for (const r of refusals) {
      const reason = str(r.attributes, A.toolRefusalReason) ?? UNKNOWN_VALUE
      reasons[reason] = (reasons[reason] ?? 0) + callsOf([r])
    }
    out[name] = {
      toolCalls:
        judged.length === 0 ? unknown(noTools) : known(callsOf(judged.filter((r) => judgedBy(r).includes(name)))),
      toolRefused: judged.length === 0 ? unknown(noTools) : known(callsOf(refusals)),
      refusalReasons: judged.length === 0 ? unknown(noTools) : known(reasons),
      checkRuns: ranSpans.length === 0 ? unknown(noSpan) : known(ranCount(gateSpans, name)),
      notPassed:
        ranSpans.length === 0 && notPassed.length === 0
          ? unknown(noRun)
          : known(notPassed.filter((n) => n.name === name && n.where !== 'write').length),
      writeRuns: ranSpans.length === 0 ? unknown(noSpan) : known(ranCount(writeSpans, name)),
      writeRefused:
        ranSpans.length === 0 && notPassed.length === 0
          ? unknown(noRun)
          : known(notPassed.filter((n) => n.name === name && n.where === 'write').length)
    }
  }
  return known(out)
}

/**
 * One run's records as one summary, or `null` when they hold no run start
 * (neither the run's started event nor its run span). The records are one
 * run's; a run is never keyed by its work reference.
 */
export function summarizeRun(all: readonly OtelRecord[]): RunSummary | null {
  // No figure but `advice` reads a record of the Advisor: not a time, a round, a writer, nor what its resource or
  // stamps name.
  const advice = adviceOf(all.filter(adviceRecord))
  const records = all.filter((r) => !adviceRecord(r))
  const runSpan = records.find(
    (r) => r.kind === 'span' && r.name !== '' && hasName(r, S.run) && r.parentSpanId === null
  )
  const runStart = records.find((r) => r.kind === 'started' && r.name === E.runStarted)
  const anchor = runSpan ?? runStart
  if (anchor === undefined) return null
  const startAttrs = runStart?.attributes ?? {}
  const spanAttrs = runSpan?.attributes ?? {}
  const own = (key: string): string | null => str(spanAttrs, key) ?? str(startAttrs, key)
  const ownAttrs: Attrs = { ...startAttrs, ...spanAttrs }

  const startNs = ns(runSpan?.startTime ?? null) ?? ns(runStart?.time ?? null)
  const endNs = runSpan === undefined ? null : ns(runSpan.time)
  const finished = endNs !== null
  const notEnded = 'run span not ended'
  const ended = <T>(value: T | null, reason: string): Figure<T> =>
    finished ? figureOf(value, reason) : unknown(notEnded)

  const roundRecords = summarizeRounds(records)
  const stops = records.filter((r) => isEvent(r, E.stopRuleMet)).sort(byTime)
  const stop = stops.at(-1)
  // A run carried on by more than one process (it exited and a later process took it up) ends with the figures of
  // its last process alone. Read the total and time to green over the whole run.
  const legs = records.filter((r) => isEvent(r, E.exited)).length
  const carried = legs > 1
  const rounds = highestRoundNamed(records) ?? num(ownAttrs, A.runRounds)
  const total = carried ? null : num(spanAttrs, A.runTotalMs)
  // The run's own approval, never the one the forge sync writes when it first sees the merge: that one is stamped
  // with the time the sync ran, which may be days after the run went green.
  const writers = runWritersOf(records)
  const approved = records
    .filter((r) => isEvent(r, E.stopRuleMet) && str(r.attributes, A.rule) === 'approved' && writers.has(r.writerId))
    .sort(byTime)
    .at(-1)
  const greenAt = approved === undefined ? null : ns(approved.time)
  const recordedGreen = num(spanAttrs, A.runTimeToGreenMs)
  const timeToGreen =
    carried && recordedGreen !== null && greenAt !== null && startNs !== null
      ? ms(greenAt) - ms(startNs)
      : recordedGreen

  const pauses = pausesOf(records)
  // A pause whose end was lost adds nothing to the time waited, so an older run's figure reads too low.
  const openPauses = pauses.filter((p) => !p.endLost && (p.span === null || intervalOf(p.span) === null)).length
  const waited = pauses.reduce((sum, p) => {
    const i = p.span === null ? null : intervalOf(p.span)
    return i === null ? sum : sum + (i.endMs - i.startMs)
  }, 0)

  const { seats, intervals } = summarizeSeats(records, ownAttrs)

  const checkSpans = records.filter((r) => isSpan(r, S.checks))
  const counted = checkSpans.filter((r) => num(r.attributes, A.checksRan) !== null)
  const notPassedEvents = records.filter((r) => isEvent(r, E.checkNotPassed)).sort(byTime)
  const notPassed: NotPassed[] = notPassedEvents.flatMap((r) => {
    const name = str(r.attributes, A.checkName)
    if (name === null) return []
    return [
      {
        name,
        version: str(r.attributes, A.checkVersion),
        result: str(r.attributes, A.result) ?? 'unrecorded',
        round: num(r.attributes, A.round) ?? num(r.attributes, A.roundNumber),
        where: str(r.attributes, A.checkWhere)
      }
    ]
  })
  const phaseSpans = records.filter((r) => isSpan(r, S.phase))

  const writer = str(records.find((r) => r.name === E.runStarted)?.resource ?? {}, A.serviceName)
  const testFile = writer !== null && /\.test\.[cm]?[jt]sx?$/.test(writer) ? writer : null
  const resourceOf = (key: string): string | null => {
    for (const r of [anchor, ...records]) {
      const value = str(r.resource, key) ?? str(r.attributes, key)
      if (value !== null) return value
    }
    return null
  }

  const workflowOf = (): string => {
    const named = records
      .filter((r) => str(r.attributes, A.workflowName) !== null)
      .sort(byTime)
      .at(-1)
    if (named !== undefined) return str(named.attributes, A.workflowName) as string
    if (records.some((r) => r.provenance === 'governed')) return resourceOf(A.flowId) ?? 'vinaya-loop'
    return 'session'
  }

  const projectsOf = (): Figure<readonly string[]> => {
    const names = distinct([
      ...(strings(spanAttrs, A.workProjects) ?? []),
      ...(strings(startAttrs, A.workProjects) ?? [])
    ]).filter((n) => n !== '')
    return names.length > 0 ? known(names) : unknown('no project recorded')
  }

  const prEvents = records.filter((r) => isEvent(r, E.changeMerged) || isEvent(r, E.changeClosed)).sort(byTime)
  const lastEnd = prEvents.at(-1)
  const merged = prEvents.filter((r) => isEvent(r, E.changeMerged)).at(-1)
  const published = phaseSpans
    .filter((r) => str(r.attributes, A.phaseStep) === 'publish-ready-for-merge')
    .sort(byTime)
    .at(-1)
  const opened = records.some((r) => isEvent(r, E.changeOpened))

  const startedAt = startNs === null ? unknown<string>('no start time recorded') : known(isoOf(startNs))
  const swept =
    finished && str(spanAttrs, A.actor) === 'sweep' ? (str(spanAttrs, A.reason) ?? 'no rule recorded') : null

  const lastExit = records
    .filter((r) => isEvent(r, E.exited))
    .sort(byTime)
    .at(-1)
  const exitError = lastExit === undefined ? null : str(lastExit.attributes, A.errorType)

  return {
    ...(advice.length === 0 ? {} : { advice }),
    runId: figureOf(own(A.runId), 'no run id recorded'),
    traceId: anchor.traceId,
    workRef: figureOf(own(A.workRef) ?? resourceOf(A.workRef), 'no work reference recorded'),
    startedAt,
    endedAt: endNs === null ? unknown(notEnded) : known(isoOf(endNs)),
    finished,
    ...(swept === null ? {} : { sweptBecause: swept }),
    outcome: ended(str(spanAttrs, A.runOutcome), 'no run outcome recorded'),
    ...(exitError === null ? {} : { exitError }),
    stopRule:
      stop === undefined
        ? unknown('no stop rule recorded')
        : figureOf(str(stop.attributes, A.rule), 'the stop rule names no rule'),
    stopRulesMet: distinct(stops.flatMap((r) => str(r.attributes, A.rule) ?? [])),
    rounds: ended(rounds, 'no round count recorded'),
    totalMs: !finished
      ? unknown(notEnded)
      : total !== null
        ? known(total)
        : startNs !== null && endNs !== null
          ? known(ms(endNs) - ms(startNs))
          : unknown('no total time recorded'),
    timeToGreenMs: ended(timeToGreen, 'no time to green recorded'),
    ...reviewsOf(records),
    sendBacks: sendBacksOf(records),
    approvedAt: timeOf(approved?.time ?? null, 'no approval time recorded'),
    publishedAt: timeOf(published?.time ?? null, 'no end of the publication step recorded'),
    mergedAt: timeOf(merged?.time ?? null, 'no merge time recorded'),
    pauses: pauses.length,
    waitedMs:
      pauses.length === 0 ? known(0) : openPauses > 0 ? unknown(`${openPauses} pause(s) not ended`) : known(waited),
    seats,
    stretches: stretchesOf(records),
    agentClockMs: intervals.length === 0 ? unknown('no agent span ended') : known(clockOf(intervals)),
    roundSummaries: roundRecords,
    checks:
      counted.length === 0
        ? unknown('no checks span recorded counts')
        : known({
            ran: totalOf(counted, A.checksRan, 'ran'),
            passed: totalOf(counted, A.checksPassed, 'passed'),
            skipped: totalOf(counted, A.checksSkipped, 'skipped'),
            failed: totalOf(counted, A.checksFailed, 'failed')
          }),
    failedNames:
      counted.length === 0 && notPassed.length === 0
        ? unknown('no checks span or not-passed event recorded')
        : known(
            distinct([
              ...checkSpans.flatMap((r) => strings(r.attributes, A.failedNames) ?? []),
              ...notPassed.map((n) => n.name)
            ])
          ),
    notPassed,
    ciFailedNames: distinct(
      checkSpans
        .filter((r) => str(r.attributes, A.checkWhere) === 'ci')
        .flatMap((r) => strings(r.attributes, A.failedNames) ?? [])
    ),
    ciReadings: checkSpans
      .filter((r) => str(r.attributes, A.checkWhere) === 'ci')
      .sort(byTime)
      .flatMap((r) => {
        const commit = str(r.attributes, A.workCommit)
        const at = ns(r.startTime ?? r.time)
        return commit === null || at === null
          ? []
          : [{ commit, atMs: ms(at), failed: distinct(strings(r.attributes, A.failedNames) ?? []) }]
      }),
    checkTimeMs:
      checkSpans.length === 0
        ? unknown('no check span recorded')
        : known(totals(checkSpans, (r) => str(r.attributes, A.checkWhere) ?? 'unrecorded')),
    phaseTimeMs:
      phaseSpans.length === 0
        ? unknown('no phase span recorded')
        : known(totals(phaseSpans, (r) => str(r.attributes, A.phaseName) ?? 'unrecorded')),
    processName: figureOf(own(A.processName), 'no process name recorded'),
    ...(testFile === null ? {} : { testFile }),
    processVersion: figureOf(own(A.processVersion) ?? resourceOf(A.processVersion), 'no process version recorded'),
    flowVersion: figureOf(resourceOf(A.flowVersion), 'no flow version recorded'),
    flowId: figureOf(resourceOf(A.flowId), 'no flow id recorded'),
    engine: figureOf(
      [resourceOf(A.runnerName), resourceOf(A.runnerVersion)].filter((part) => part !== null).join(' ') || null,
      'no engine recorded'
    ),
    cliVersion: figureOf(resourceOf(A.cliVersion), 'no Vinaya release recorded'),
    processDigest: figureOf(resourceOf(A.processDigest), 'no process digest recorded'),
    workflow: workflowOf(),
    projects: projectsOf(),
    folder: figureOf(own(A.workFolder), 'no folder recorded'),
    workGroup: figureOf(str(startAttrs, A.workGroup) ?? own(A.workGroup), 'no work group recorded'),
    hostId: figureOf(resourceOf(A.hostId), 'no host id recorded'),
    settingsDigest: figureOf(resourceOf(A.settingsDigest), 'no settings digest recorded'),
    pauseEntries: pauseEntriesOf(records),
    rulingKinds: rulingKindsOf(records),
    findingCategories: findingCategoriesOf(records),
    checkJudged: checkJudgedOf(records, checkSpans, notPassed),
    pullRequestNumber: pullRequestNumber(records),
    pullRequestState:
      lastEnd !== undefined
        ? known(lastEnd.name === E.changeMerged ? 'merged' : 'closed')
        : opened
          ? known('open')
          : unknown('no change opened, merged or closed event recorded'),
    reverts: records.filter((r) => isEvent(r, E.changeReverted)).length,
    incidents: records.filter((r) => isEvent(r, E.changeIncident)).length
  }
}
