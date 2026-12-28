/**
 * The development set and its score (`harness/kernel/telemetry/findings.md`): a frozen set of run records and an
 * answer key, replayed at fixed past moments to say which known problems the findings notice. Pure functions: no file,
 * no clock, no model, no server and no code host. `exam-run.ts` reads and writes the files.
 *
 * A problem is matched to findings by comparing finding keys and task references only. A cause is never judged.
 */

import { createHash } from 'node:crypto'
import { SPAN_NAMES as S, EVENT_NAMES as E } from '@attalabs/vinaya-log-sdk/catalogue'
import type { OtelRecord } from '@attalabs/vinaya-log-sdk/reader'
import { type RunSummary, stretchesOf, summarizeRun } from '../statistics/summary'
import {
  computeFindings,
  DEFAULT_THRESHOLDS,
  type Finding,
  type FindingKind,
  type FindingsThresholds
} from './findings'

/** The time between two moments of a replay; the moments are its multiples since the epoch. */
export const MOMENT_HOURS = 6
const HOUR_MS = 3_600_000
const STEP_MS = MOMENT_HOURS * HOUR_MS
const NS_PER_MS = 1_000_000n

/** A set, a key or a destination that is refused; the message names the file or the problem. */
export class ExamRefusal extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ExamRefusal'
  }
}

/** One known problem, holding only the fields a set keeps. */
export type Problem = {
  readonly id: string
  /** The wall-clock time the problem started, in `timezone`. */
  readonly from: string
  readonly timezone: string
  readonly tasks: readonly string[]
  /** The keys of the findings that would notice the problem. */
  readonly candidateFindings: readonly string[]
  /** The keys of the findings that name its cause, as a person listed them. */
  readonly causeFindings?: readonly string[]
}

export type ExamKey = { readonly problems: readonly Problem[] }

export type SetFile = { readonly path: string; readonly digest: string }

export type Manifest = { readonly files: readonly SetFile[]; readonly fingerprint: string }

export type ProblemScore = {
  readonly id: string
  readonly result: 'caught' | 'vague' | 'missed'
  readonly causeNamed: boolean
  /** Hours from the start of the problem to the first moment that noticed it; `null` when missed. */
  readonly delayHours: number | null
  /** The keys of the expected findings that listed one of its tasks. */
  readonly noticedBy: readonly string[]
}

export type ReplayScore = {
  readonly thresholds: FindingsThresholds
  readonly moments: {
    readonly everyHours: number
    readonly count: number
    readonly first: string
    readonly last: string
  }
  readonly problems: readonly ProblemScore[]
  readonly counts: {
    readonly problems: number
    readonly noticed: number
    readonly caught: number
    readonly vague: number
    readonly missed: number
    readonly causeNamed: number
    readonly unexpectedFindings: number
  }
  /** The keys of the findings seen at any moment that no problem expects. */
  readonly unexpectedFindings: readonly string[]
}

export const sha256 = (bytes: string | Uint8Array): string => createHash('sha256').update(bytes).digest('hex')

/** The file list in one order on every machine, with one fingerprint over all of them. */
export function manifestOf(files: readonly SetFile[]): Manifest {
  const sorted = [...files]
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
    .map(({ path, digest }) => ({ path, digest }))
  return { files: sorted, fingerprint: sha256(JSON.stringify(sorted)) }
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

function parseJson(text: string, name: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    throw new ExamRefusal(`${name} is not JSON`)
  }
}

/** The records of one run's file, in the shape the Log SDK reader returns. */
export function parseRecords(text: string, name: string): readonly OtelRecord[] {
  const value = parseJson(text, name)
  if (!Array.isArray(value)) throw new ExamRefusal(`${name} is not a list of records`)
  value.forEach((record, index) => {
    const ok =
      isObject(record) &&
      (record.kind === 'span' || record.kind === 'started' || record.kind === 'event') &&
      typeof record.name === 'string' &&
      typeof record.traceId === 'string' &&
      typeof record.time === 'string' &&
      /^\d+$/.test(record.time) &&
      isObject(record.attributes) &&
      isObject(record.resource)
    if (!ok) throw new ExamRefusal(`${name}: record ${index} is not in the Log reader's shape`)
  })
  return value as OtelRecord[]
}

/** The offset of `timezone` from UTC at an instant, in milliseconds. */
function offsetAt(format: Intl.DateTimeFormat, instant: number): number {
  const parts = Object.fromEntries(format.formatToParts(instant).map((p) => [p.type, Number(p.value)]))
  const wall = Date.UTC(
    parts.year as number,
    (parts.month as number) - 1,
    parts.day as number,
    parts.hour as number,
    parts.minute as number,
    parts.second as number
  )
  return wall - Math.floor(instant / 1000) * 1000
}

/** A wall-clock time in a named time zone as milliseconds since the epoch; `null` when either cannot be read. */
export function zonedTime(from: string, timezone: string): number | null {
  const match = /^(\d{4})-(\d\d)-(\d\d)(?:[T ](\d\d):(\d\d)(?::(\d\d))?)?$/.exec(from)
  if (match === null) return null
  const [year = 0, month = 0, day = 0, hour = 0, minute = 0, second = 0] = match.slice(1).map((v) => Number(v ?? 0))
  const wall = Date.UTC(year, month - 1, day, hour, minute, second)
  // `Date.UTC` rolls an impossible date over to another one.
  const read = new Date(wall).toISOString().slice(0, 19)
  const [, y, mo, d, h = '00', mi = '00', s = '00'] = match
  if (read !== `${y}-${mo}-${d}T${h}:${mi}:${s}`) return null
  let format: Intl.DateTimeFormat
  try {
    format = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric'
    })
  } catch {
    return null
  }
  return wall - offsetAt(format, wall - offsetAt(format, wall))
}

function strings(value: unknown): string[] | null {
  return Array.isArray(value) && value.every((v) => typeof v === 'string' && v !== '') ? (value as string[]) : null
}

/** The answer key with only the fields a set keeps: every other field may hold private text and is dropped. */
export function parseKey(text: string, name: string): ExamKey {
  const value = parseJson(text, name)
  const list = isObject(value) ? value.problems : undefined
  if (!Array.isArray(list) || list.length === 0) throw new ExamRefusal(`${name} names no problem`)
  const ids = new Set<string>()
  const problems = list.map((entry, index): Problem => {
    if (!isObject(entry) || typeof entry.id !== 'string' || entry.id === '')
      throw new ExamRefusal(`${name}: problem number ${index + 1} has no id`)
    const { id, from, timezone } = entry
    const refuse = (why: string): never => {
      throw new ExamRefusal(`${name}: problem ${id} ${why}`)
    }
    if (ids.has(id)) refuse('is listed twice')
    ids.add(id)
    const tasks = strings(entry.tasks)
    if (tasks === null || tasks.length === 0) return refuse('names no task')
    if (typeof from !== 'string' || from === '') return refuse('names no start time')
    if (typeof timezone !== 'string' || timezone === '') return refuse('names no time zone for its start time')
    if (zonedTime(from, timezone) === null) return refuse('has a start time or a time zone that cannot be read')
    const candidateFindings = strings(entry.candidateFindings) ?? refuse('has no list of candidate findings')
    const causeFindings =
      entry.causeFindings === undefined
        ? undefined
        : (strings(entry.causeFindings) ?? refuse('has a cause list that is not a list of finding keys'))
    return {
      id,
      from,
      timezone,
      tasks,
      candidateFindings,
      ...(causeFindings === undefined ? {} : { causeFindings })
    }
  })
  return { problems }
}

/**
 * Single tool calls and step starts feed no finding by themselves and are most of the volume, so a replay leaves them
 * out. They do show a run at work, so the stretches without a record are read from all records.
 */
function replayed(record: OtelRecord): boolean {
  if (record.name === E.stepStarted) return false
  return !(record.name === S.step || record.name.startsWith(`${S.step} `))
}

export type Moment = { readonly atMs: number; readonly findings: readonly Finding[] }

/**
 * The findings at each moment, in order, as they would have been then: only records written by the moment count.
 * `momentsMs` must rise. A run is summarized again only when a further record of it falls inside the moment.
 */
export function replayFindings(
  runs: readonly (readonly OtelRecord[])[],
  momentsMs: readonly number[],
  thresholds: FindingsThresholds = DEFAULT_THRESHOLDS
): Moment[] {
  const states = runs.map((records) => {
    // A time of zero is an unset one: nothing says the record was written by any moment.
    const timed = records.map((record) => ({ record, time: BigInt(record.time) })).filter((entry) => entry.time > 0n)
    const times = timed.map((entry) => entry.time).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
    return { timed, times, inside: 0, summary: null as RunSummary | null }
  })
  let findings: readonly Finding[] = []
  return momentsMs.map((atMs) => {
    const limit = BigInt(atMs) * NS_PER_MS
    let changed = false
    for (const state of states) {
      let inside = state.inside
      while (inside < state.times.length && (state.times[inside] as bigint) <= limit) inside += 1
      if (inside === state.inside) continue
      state.inside = inside
      const written = state.timed.filter((e) => e.time <= limit).map((e) => e.record)
      const summary = summarizeRun(written.filter(replayed))
      state.summary = summary === null ? null : { ...summary, stretches: stretchesOf(written) }
      changed = true
    }
    if (changed) {
      const summaries = states.map((s) => s.summary).filter((s): s is RunSummary => s !== null)
      const result = computeFindings(summaries, {}, thresholds)
      findings = result.status === 'findings' ? result.findings : []
    }
    return { atMs, findings }
  })
}

/** Every moment from the first record to the later of the last record and the latest problem start. */
function momentsOf(runs: readonly (readonly OtelRecord[])[], starts: readonly number[]): number[] {
  let first = Number.POSITIVE_INFINITY
  let last = Number.NEGATIVE_INFINITY
  for (const records of runs) {
    for (const record of records) {
      const time = BigInt(record.time)
      if (time === 0n || !replayed(record)) continue
      // Rounded up, so the moment that holds this millisecond holds the record.
      const ms = Number((time + NS_PER_MS - 1n) / NS_PER_MS)
      if (ms < first) first = ms
      if (ms > last) last = ms
    }
  }
  if (first > last) throw new ExamRefusal('the set holds no record with a time')
  const end = Math.ceil(Math.max(last, ...starts) / STEP_MS) * STEP_MS
  const moments: number[] = []
  for (let at = Math.ceil(first / STEP_MS) * STEP_MS; at <= end; at += STEP_MS) moments.push(at)
  return moments
}

/** A finding of one of these kinds names the exact check or refusal. */
const EXACT: ReadonlySet<FindingKind> = new Set(['check-refusal', 'check-not-passing', 'write-refusal'])

/** Whether a finding says anything about the problem. A slow task never does. */
function notices(finding: Finding, problem: Problem): boolean {
  return (
    finding.kind !== 'task-over-threshold' &&
    problem.candidateFindings.includes(finding.key) &&
    finding.tasks.some((task) => problem.tasks.includes(task))
  )
}

function scoreProblem(problem: Problem, startMs: number, moments: readonly Moment[]): ProblemScore {
  const noticedBy = new Set<string>()
  let exact = false
  let firstMs: number | null = null
  for (const { atMs, findings } of moments) {
    // A moment before the problem started cannot have noticed it.
    if (atMs < startMs) continue
    for (const finding of findings) {
      if (!notices(finding, problem)) continue
      noticedBy.add(finding.key)
      if (EXACT.has(finding.kind)) exact = true
      firstMs ??= atMs
    }
  }
  const keys = [...noticedBy].sort()
  return {
    id: problem.id,
    result: exact ? 'caught' : keys.length > 0 ? 'vague' : 'missed',
    causeNamed: keys.some((key) => problem.causeFindings?.includes(key) === true),
    delayHours: firstMs === null ? null : Math.round(((firstMs - startMs) / HOUR_MS) * 100) / 100,
    noticedBy: keys
  }
}

/** The score of a set's runs against its key. The same runs and key always give the same score. */
export function scoreReplay(runs: readonly (readonly OtelRecord[])[], key: ExamKey): ReplayScore {
  const starts = key.problems.map((p) => zonedTime(p.from, p.timezone) as number)
  const moments = replayFindings(runs, momentsOf(runs, starts))
  const problems = key.problems.map((problem, i) => scoreProblem(problem, starts[i] as number, moments))
  const expected = new Set(key.problems.flatMap((p) => p.candidateFindings))
  const unexpected = [...new Set(moments.flatMap((m) => m.findings.map((f) => f.key)))]
    .filter((k) => !expected.has(k))
    .sort()
  const of = (result: ProblemScore['result']): number => problems.filter((p) => p.result === result).length
  return {
    thresholds: DEFAULT_THRESHOLDS,
    moments: {
      everyHours: MOMENT_HOURS,
      count: moments.length,
      first: new Date((moments[0] as Moment).atMs).toISOString(),
      last: new Date((moments.at(-1) as Moment).atMs).toISOString()
    },
    problems,
    counts: {
      problems: problems.length,
      noticed: of('caught') + of('vague'),
      caught: of('caught'),
      vague: of('vague'),
      missed: of('missed'),
      causeNamed: problems.filter((p) => p.causeNamed).length,
      unexpectedFindings: unexpected.length
    },
    unexpectedFindings: unexpected
  }
}
