/**
 * Findings over run summaries (`harness/kernel/telemetry/findings.md`). A pure function: no I/O, no clock. It reads
 * `RunSummary` values only, so it does not care where the records were read. A finding is observed, never a cause
 * or a fix: it states a count, the population the count is judged against when that population is known, and the
 * runs behind it. A figure the summaries do not hold reads unknown with a reason, never zero, and nothing is inferred.
 */

import { SEND_BACK_CAUSES, type SendBackCause } from '@attalabs/vinaya-log-sdk/contract'
import { FINDINGS_SETTINGS } from '../../config/catalogue'
import {
  type AdviceQuestion,
  type CheckJudged,
  clockOf,
  type Counts,
  type Figure,
  type Interval,
  known,
  NOT_REVIEWED,
  type PauseEntry,
  type ReviewSummary,
  type SendBackSummary,
  type RunSummary,
  type SecurityVerdict,
  STRETCH_MS,
  unknown
} from '../statistics/summary'
import type { StartFact } from '../statistics/store'

export type FindingKind =
  | 'check-refusal'
  | 'pause'
  | 'ruling'
  | 'check-not-passing'
  | 'write-refusal'
  | 'finding-category'
  | 'task-over-threshold'
  | 'severe-run'
  | 'review-send-back'
  | 'approved-send-back'
  | 'stop-time'
  | 'merge-wait'
  | 'stood-still'
  | 'stops-at-once'
  | 'slow-publication'
  | 'refused-start'
  | 'stopped-build'
  | 'advice-held-back'
  | 'advice-not-followed'
  | 'advice-not-asked'
  | 'advice-no-answer'

/** The runs the findings are computed over. A field left out keeps every run. A set filter drops a run whose figure is unknown. */
export type FindingsFilter = {
  readonly project?: string
  readonly processVersion?: string
  /** A model any seat of the run names. */
  readonly model?: string
  readonly host?: string
  /** The tranche, as the run start names it (`workGroup`). */
  readonly tranche?: string
  /** Inclusive ISO times, compared with the run's start. */
  readonly from?: string
  readonly to?: string
}

export type FindingsThresholds = {
  /** Fewer kept runs than this return not enough data. */
  readonly minRuns: number
  /** A repeated refusal needs this many refusals of one check and reason. */
  readonly refusals: number
  /** A repeated pause needs this many pauses of one why and cause. */
  readonly pauses: number
  /** A repeated ruling needs this many rulings of one kind on one cause, over at least `rulingTasks` tasks. */
  readonly rulings: number
  readonly rulingTasks: number
  /** A check not passing needs this many not-passed results across runs. */
  readonly notPassed: number
  /** A write refusal needs this many refusals of one check by the forge write path across runs. */
  readonly writeRefusals: number
  /** A finding category needs this many rounds listing it, in runs where two or more rounds list it. */
  readonly categoryFindings: number
  /** A finding about the Advisor needs this many cases of one kind and key, over at least `adviceTasks` tasks. */
  readonly advice: number
  readonly adviceTasks: number
  /** A task is over when one of its runs reached more rounds than this, or its runs together ran longer than `taskMinutes`. */
  readonly taskRounds: number
  readonly taskMinutes: number
  /** A finding's silence says something only when at least this many affected runs were expected at its old rate. */
  readonly expectedRuns: number
}

export const DEFAULT_THRESHOLDS: FindingsThresholds = {
  minRuns: FINDINGS_SETTINGS.minRuns.default,
  refusals: FINDINGS_SETTINGS.count.default,
  pauses: FINDINGS_SETTINGS.count.default,
  rulings: FINDINGS_SETTINGS.count.default,
  rulingTasks: 2,
  notPassed: FINDINGS_SETTINGS.count.default,
  writeRefusals: 3,
  categoryFindings: FINDINGS_SETTINGS.count.default,
  advice: FINDINGS_SETTINGS.count.default,
  adviceTasks: 2,
  taskRounds: FINDINGS_SETTINGS.rounds.default,
  taskMinutes: FINDINGS_SETTINGS.minutes.default,
  expectedRuns: 5
}

/** What a finding cost, each figure known only when every run behind it recorded it. */
export type FindingCost = {
  readonly rounds: Figure<number>
  /** Runs behind the finding that ended on a stop rule other than `approved`. */
  readonly stops: Figure<number>
  readonly minutes: Figure<number>
}

export type Finding = {
  readonly kind: FindingKind
  /** Stable text naming what was observed, e.g. `check-refusal:<check>:<reason>`. */
  readonly key: string
  readonly count: number
  /** What the count is judged against; unknown with a reason when no honest population exists. */
  readonly denominator: Figure<number>
  /** The unit of the denominator, or `none`. */
  readonly per: string
  /** The count inside the runs that also hold the denominator, over that denominator; `null` when it is unknown. */
  readonly rate: number | null
  /** Runs behind the count that lack the denominator and so stand outside the rate. */
  readonly runsOutsideRate: number
  readonly runs: number
  /** The distinct work references of the runs; runs with none are counted in `runsWithoutTask`. */
  readonly tasks: readonly string[]
  readonly runsWithoutTask: number
  readonly cost: FindingCost
  /** Measured minutes even when missing occurrences leave the total unknown. */
  readonly loss?: {
    readonly knownMinutes: number
    readonly missingTimes: number
    readonly blockingKinds?: Counts
  }
  /** The earliest and latest start of the runs behind it, ISO; `null` when no run recorded one. */
  readonly firstSeen: string | null
  readonly lastSeen: string | null
  /** For a pause or ruling finding: the reported cause, and the verified causes with how many pauses had none. */
  readonly causes?: {
    readonly reported: string
    readonly verified: Readonly<Record<string, number>>
    readonly unverified: number
  }
  /** For a pause finding: the times its pauses were raised again, none of them counted in `count`. */
  readonly raisedAgain?: number
  /** The tasks the kept runs name, by work reference: what `tasks` is a share of. */
  readonly keptTasks: number
  /** For a check finding: every recorded name joined into its check, when they are not just that one name. */
  readonly names?: readonly string[]
  /**
   * Since when the finding is quiet: the start of its newest run (`null` when no run recorded one), and how many kept
   * runs that could have shown it started after that (`null` with it). Quiet is a date and a number, never a verdict.
   */
  readonly quiet: { readonly since: string | null; readonly laterRuns: number | null }
  /** The threshold the finding was judged against, `null` for a run returned whatever its counts. */
  readonly threshold: { readonly name: string; readonly value: number } | null
  /** One line of what was observed. */
  readonly detail: string
  readonly runIds: readonly string[]
}

/** Per evidence field, kept runs that lack it. A missing field is counted, never inferred. */
export type FindingsCoverage = {
  readonly runsRead: number
  readonly runsKept: number
  readonly firstStart: string | null
  readonly lastStart: string | null
  readonly unknown: Readonly<Record<string, number>>
}

export type FindingsPeriod = {
  readonly mode: 'all' | 'explicit' | 'latest-seven-days'
  readonly from: string | null
  readonly to: string | null
  readonly unknownStartExcluded: number
}

type FindingsContext = {
  readonly coverage: FindingsCoverage
  readonly period: FindingsPeriod
  readonly security: { readonly stoppedTasks: number; readonly lastApprovedTasks: number }
  readonly refusals: { readonly count: number; readonly tasks: number }
}

export type FindingsResult = FindingsContext &
  (
    | { readonly status: 'findings'; readonly findings: readonly Finding[] }
    | {
        readonly status: 'not-enough-data'
        readonly runsKept: number
        readonly minRuns: number
        readonly findings: readonly Finding[]
      }
  )

const runIdOf = (run: RunSummary): string => (run.runId.known ? run.runId.value : run.traceId)
const figureValue = <T>(figure: Figure<T> | undefined): T | null => (figure?.known ? figure.value : null)
const UNKNOWN = 'unknown'
/** A pause cause no record named, as the summary reads it. */
const UNRECORDED = 'unrecorded'

/** A stop's sentence. A cause that was not recorded, or is not known, is said in words and not named as one. */
const stoppedFor = (cause: string): string => {
  if (cause === UNRECORDED) return 'Work stopped, and the reason was not recorded.'
  if (cause === UNKNOWN) return 'Work stopped, and the reason is not known.'
  return `Work stopped for ${cause}.`
}

/** Joins the parts of a key; no check name, reason or cause holds it. */
const SEP = String.fromCharCode(0)

/** The evidence fields coverage counts, each read from a summary. */
const EVIDENCE: readonly (readonly [string, (run: RunSummary) => boolean])[] = [
  ['workRef', (r) => r.workRef.known],
  ['startedAt', (r) => r.startedAt.known],
  ['rounds', (r) => r.rounds.known],
  ['totalMs', (r) => r.totalMs.known],
  ['stopRule', (r) => r.stopRule.known],
  ['processVersion', (r) => r.processVersion.known],
  ['projects', (r) => r.projects?.known === true],
  ['workGroup', (r) => r.workGroup?.known === true],
  ['hostId', (r) => r.hostId?.known === true],
  ['models', (r) => r.seats.some((s) => s.models.length > 0)],
  ['pauseEntries', (r) => r.pauses === 0 || r.pauseEntries?.known === true],
  ['rulingKinds', (r) => r.rulingKinds?.known === true],
  ['findingCategories', (r) => r.findingCategories?.known === true],
  ['checkJudged', (r) => r.checkJudged?.known === true],
  ['reviews', (r) => r.reviews !== undefined],
  ['approvedAt', (r) => r.approvedAt?.known === true],
  ['publishedAt', (r) => r.publishedAt?.known === true],
  ['mergedAt', (r) => r.mergedAt?.known === true],
  ['stretches', (r) => r.stretches?.known === true]
]

/** `vinaya check <name>` records the check `<name>`; a job that runs other checks (`vinaya check --all`) does not match. */
const COMMAND_FORM = /^vinaya check ([^\s-]\S*)$/

/** One shard of a test job records the job's name with its shard number in the closing brackets. */
function jobOf(name: string): string {
  if (!/^test\b/i.test(name)) return name
  return name.replace(/ \(shard \d+\)$/, '').replace(/, shard \d+\)$/, ')')
}

type Combine = (a: number, b: number) => number
const larger: Combine = (a, b) => Math.max(a, b)
const added: Combine = (a, b) => a + b

/** Two records of one figure: a figure one side does not know is the other side's. */
function figures(a: Figure<number>, b: Figure<number>, combine: Combine): Figure<number>
function figures(
  a: Figure<number> | undefined,
  b: Figure<number> | undefined,
  combine: Combine
): Figure<number> | undefined
function figures(a: Figure<number> | undefined, b: Figure<number> | undefined, combine: Combine) {
  if (!a?.known) return b?.known ? b : (a ?? b)
  return b?.known ? known(combine(a.value, b.value)) : a
}

function judgedTogether(a: CheckJudged, b: CheckJudged, combine: Combine): CheckJudged {
  const reasonsOfA = figureValue(a.refusalReasons)
  const reasonsOfB = figureValue(b.refusalReasons)
  const reasons = new Map(Object.entries(reasonsOfA ?? {}))
  for (const [reason, n] of Object.entries(reasonsOfB ?? {})) {
    const held = reasons.get(reason)
    reasons.set(reason, held === undefined ? n : combine(held, n))
  }
  const writeRuns = figures(a.writeRuns, b.writeRuns, combine)
  const writeRefused = figures(a.writeRefused, b.writeRefused, combine)
  return {
    toolCalls: figures(a.toolCalls, b.toolCalls, combine),
    toolRefused: figures(a.toolRefused, b.toolRefused, combine),
    refusalReasons: reasonsOfA === null && reasonsOfB === null ? a.refusalReasons : known(Object.fromEntries(reasons)),
    checkRuns: figures(a.checkRuns, b.checkRuns, combine),
    notPassed: figures(a.notPassed, b.notPassed, combine),
    ...(writeRuns === undefined ? {} : { writeRuns }),
    ...(writeRefused === undefined ? {} : { writeRefused })
  }
}

function merged(
  entries: Iterable<readonly [string, CheckJudged]>,
  nameOf: (name: string) => string,
  combine: Combine
): Map<string, CheckJudged> {
  const out = new Map<string, CheckJudged>()
  for (const [recorded, judged] of entries) {
    const name = nameOf(recorded)
    const held = out.get(name)
    out.set(name, held === undefined ? judged : judgedTogether(held, judged, combine))
  }
  return out
}

/**
 * The runs with one name for one check, and every recorded name behind each. The two forms of one check in a run are
 * one result, so the larger number counts; the shards of one test job are results of their own, so their numbers add.
 */
function joinNames(runs: readonly RunSummary[]): { runs: RunSummary[]; names: Map<string, readonly string[]> } {
  const checkOf = (recorded: string): string => COMMAND_FORM.exec(recorded)?.[1] ?? recorded
  const recordedOf = new Map<string, Set<string>>()
  const joined = runs.map((run): RunSummary => {
    const judged = figureValue(run.checkJudged)
    if (judged === null) return run
    const entries = Object.entries(judged).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    for (const [recorded] of entries) {
      const name = jobOf(checkOf(recorded))
      recordedOf.set(name, (recordedOf.get(name) ?? new Set()).add(recorded))
    }
    const byCheck = merged(entries, checkOf, larger)
    return { ...run, checkJudged: known(Object.fromEntries(merged(byCheck, jobOf, added))) }
  })
  const names = new Map<string, readonly string[]>()
  for (const [name, recorded] of recordedOf) {
    if (recorded.size > 1 || !recorded.has(name)) names.set(name, [...recorded].sort())
  }
  return { runs: joined, names }
}

function matchesRun(run: RunSummary, filter: FindingsFilter): boolean {
  if (filter.project !== undefined && !(figureValue(run.projects) ?? []).includes(filter.project)) return false
  if (filter.processVersion !== undefined && figureValue(run.processVersion) !== filter.processVersion) return false
  if (filter.model !== undefined && !run.seats.some((s) => s.models.includes(filter.model as string))) return false
  if (filter.host !== undefined && figureValue(run.hostId) !== filter.host) return false
  if (filter.tranche !== undefined && figureValue(run.workGroup) !== filter.tranche) return false
  return true
}

const timestamp = (at: string | null | undefined): number | null => {
  const time = Date.parse(at ?? '')
  return Number.isFinite(time) ? time : null
}

function periodOf(runs: readonly RunSummary[], filter: FindingsFilter, recent: boolean): FindingsPeriod {
  const from = filter.from ?? null
  const to = filter.to ?? null
  if (!recent && from === null && to === null) return { mode: 'all', from, to, unknownStartExcluded: 0 }
  let latest: number | null = null
  let unknownStartExcluded = 0
  for (const run of runs) {
    const start = timestamp(figureValue(run.startedAt))
    if (start === null) unknownStartExcluded++
    else if (latest === null || start > latest) latest = start
  }
  if (from !== null || to !== null) return { mode: 'explicit', from, to, unknownStartExcluded }
  const start = latest === null ? null : new Date(latest - 7 * 86_400_000).toISOString()
  return {
    mode: 'latest-seven-days',
    from: start,
    to: latest === null ? null : new Date(latest).toISOString(),
    unknownStartExcluded
  }
}

function inPeriod(run: RunSummary, period: FindingsPeriod): boolean {
  if (period.mode === 'all') return true
  const at = timestamp(figureValue(run.startedAt))
  return (
    at !== null &&
    at >= (timestamp(period.from) ?? Number.NEGATIVE_INFINITY) &&
    at <= (timestamp(period.to) ?? Number.POSITIVE_INFINITY)
  )
}

function coverageOf(read: number, kept: readonly RunSummary[]): FindingsCoverage {
  const starts = kept.map((r) => figureValue(r.startedAt)).filter((v): v is string => v !== null)
  const sorted = [...starts].sort()
  const missing: Record<string, number> = {}
  for (const [name, has] of EVIDENCE) missing[name] = kept.filter((r) => !has(r)).length
  return {
    runsRead: read,
    runsKept: kept.length,
    firstStart: sorted[0] ?? null,
    lastStart: sorted.at(-1) ?? null,
    unknown: missing
  }
}

/** A run's contribution to one key: its count (`null` when the run lacks the count) and its exposure. */
type Contribution = { readonly count: number | null; readonly denominator: number | null }

type Spec = {
  readonly kind: FindingKind
  readonly per: string
  readonly noDenominator: string
  readonly threshold: { readonly name: string; readonly value: number }
  readonly keysOf: (run: RunSummary) => readonly string[]
  /** The check a key names, for the kinds counted by check. */
  readonly checkOf?: (key: string) => string
  readonly contribution: (run: RunSummary, key: string) => Contribution
  /** Whether the totals over a key's runs reach the threshold. */
  readonly reaches: (count: number, tasks: ReadonlySet<string>) => boolean
  readonly detail: (key: string, count: number, runs: number, raisedAgain: number) => string
  readonly raisedAgain?: (key: string, runs: readonly RunSummary[]) => number
  readonly causes?: (key: string, runs: readonly RunSummary[]) => Finding['causes']
}

const sum = (values: readonly number[]): number => values.reduce((a, b) => a + b, 0)

function costOf(runs: readonly RunSummary[]): FindingCost {
  const all = <T>(
    read: (run: RunSummary) => T | null,
    total: (values: T[]) => number,
    what: string
  ): Figure<number> => {
    const values: T[] = []
    for (const run of runs) {
      const v = read(run)
      if (v === null) return unknown(`${what} unknown for a run behind the finding`)
      values.push(v)
    }
    return known(total(values))
  }
  return {
    rounds: all((r) => figureValue(r.rounds), sum, 'rounds'),
    stops: all(
      (r) => figureValue(r.stopRule),
      (rules) => rules.filter((rule) => rule !== 'approved').length,
      'stop rule'
    ),
    minutes: unknown('time lost was not measured for this finding')
  }
}

function seen(runs: readonly RunSummary[]): { first: string | null; last: string | null } {
  const starts = runs.map((r) => figureValue(r.startedAt)).filter((v): v is string => v !== null)
  const sorted = [...starts].sort()
  return { first: sorted[0] ?? null, last: sorted.at(-1) ?? null }
}

function tasksOf(runs: readonly RunSummary[]): { tasks: string[]; without: number } {
  const refs = new Set<string>()
  let without = 0
  for (const run of runs) {
    const ref = figureValue(run.workRef)
    if (ref === null) without += 1
    else refs.add(ref)
  }
  return { tasks: [...refs].sort(), without }
}

/**
 * Per finding key, with one name for one check: the kept runs that could have shown that finding, and those that did
 * show it. A lost-time finding's `runIds` can also name a run that only supplies the other end of a measured time.
 */
export type FindingsExposure = Map<
  string,
  { readonly couldShow: readonly RunSummary[]; readonly showed: readonly RunSummary[] }
>

/** What every finding of one result is judged among. */
type Kept = { readonly runs: readonly RunSummary[]; readonly tasks: number; readonly exposure?: FindingsExposure }

/** The start of the newest run behind, and the kept runs after it that hold the figure the finding is counted from. */
function quietOf(
  newest: string | null,
  kept: readonly RunSummary[],
  couldShow: (run: RunSummary) => boolean
): Finding['quiet'] {
  if (newest === null) return { since: null, laterRuns: null }
  const after = (run: RunSummary): boolean => {
    const at = figureValue(run.startedAt)
    return at !== null && Date.parse(at) > Date.parse(newest)
  }
  return { since: newest, laterRuns: kept.filter((run) => after(run) && couldShow(run)).length }
}

function build(
  base: Pick<Finding, 'kind' | 'key' | 'count' | 'detail' | 'threshold'> &
    Partial<Pick<Finding, 'denominator' | 'per' | 'rate' | 'runsOutsideRate' | 'causes' | 'raisedAgain' | 'names'>>,
  runs: readonly RunSummary[],
  kept: Kept,
  couldShow: (run: RunSummary) => boolean
): Finding {
  const { tasks, without } = tasksOf(runs)
  const { first, last } = seen(runs)
  kept.exposure?.set(base.key, { couldShow: kept.runs.filter(couldShow), showed: runs })
  return {
    denominator: unknown('no population is stated for this finding'),
    per: 'none',
    rate: null,
    runsOutsideRate: 0,
    ...base,
    runs: runs.length,
    tasks,
    keptTasks: kept.tasks,
    runsWithoutTask: without,
    quiet: quietOf(last, kept.runs, couldShow),
    cost: costOf(runs),
    firstSeen: first,
    lastSeen: last,
    runIds: runs.map(runIdOf).sort()
  }
}

const judgedOf = (run: RunSummary, check: string) => figureValue(run.checkJudged)?.[check]

/** The check outcomes that hold an answer back: every one but `holds`. */
const HELD_BACK: Readonly<Record<string, string>> = { wrong: 'wrong', not_proven: 'not proven', unchecked: 'unchecked' }
/** The decisions that did not follow a ready answer, in words; `posted` and `accepted` followed it. */
const NOT_FOLLOWED: Readonly<Record<string, string>> = {
  posted_changed: 'changed before posting',
  other_ruling: 'replaced by another ruling',
  dismissed: 'dismissed'
}
/** Reasons not to ask that give no finding: the project's own settings, and a question only a person may decide. */
const CHOSEN_NOT_TO_ASK: ReadonlySet<string> = new Set(['switched_off', 'not_set', 'daily_limit', 'person_only'])
const NO_ANSWER_SESSIONS: Readonly<Record<string, string>> = { advisor: 'the Advisor', checker: 'the checking agent' }

/** A ready answer: a ruling whose check says it holds. */
const isReady = (q: AdviceQuestion): boolean => figureValue(q.answer) === 'ruling' && figureValue(q.check) === 'holds'

/** What one kind of finding about the Advisor counts, over the questions of one run. */
type AdviceKind = {
  readonly kind: FindingKind
  readonly per: string
  readonly noDenominator: string
  /** The keys a question counts toward: none when it is no case. */
  readonly casesOf: (question: AdviceQuestion) => readonly string[]
  /** Whether a question is in the population of a key. */
  readonly exposed: (question: AdviceQuestion, key: string) => boolean
  readonly detail: (key: string, count: number, runs: number) => string
}

const ADVICE_KINDS: readonly AdviceKind[] = [
  {
    kind: 'advice-held-back',
    per: 'checked answer',
    noDenominator: 'no run behind the finding recorded a checked answer',
    casesOf: (q) => {
      const outcome = figureValue(q.check)
      return q.checker.recorded && outcome !== null && Object.hasOwn(HELD_BACK, outcome) ? [outcome] : []
    },
    exposed: (q) => q.checker.recorded,
    detail: (key, count, runs) =>
      `${count} answer(s) of the Advisor were held back with check outcome ${HELD_BACK[key]} in ${runs} run(s)`
  },
  {
    kind: 'advice-not-followed',
    per: 'ready answer with a recorded decision',
    noDenominator: 'no run behind the finding recorded a decision on a ready answer',
    casesOf: (q) => {
      const decision = figureValue(q.decision)
      return isReady(q) && decision !== null && Object.hasOwn(NOT_FOLLOWED, decision) ? [decision] : []
    },
    exposed: (q) => isReady(q) && q.decision.known,
    detail: (key, count, runs) => `${count} ready answer(s) of the Advisor were ${NOT_FOLLOWED[key]} in ${runs} run(s)`
  },
  {
    kind: 'advice-not-asked',
    per: 'question',
    noDenominator: 'no run behind the finding recorded a question',
    casesOf: (q) => {
      const reason = figureValue(q.notAskedReason)
      return !q.asked && reason !== null && !CHOSEN_NOT_TO_ASK.has(reason) ? [reason] : []
    },
    exposed: () => true,
    detail: (key, count, runs) =>
      `The Advisor was not asked about ${count} question(s) for reason ${key} in ${runs} run(s)`
  },
  {
    kind: 'advice-no-answer',
    per: 'session of that kind',
    noDenominator: 'no run behind the finding recorded a session of that kind',
    casesOf: (q) => [
      ...(q.asked && figureValue(q.answer) === 'no_answer' ? ['advisor'] : []),
      ...(q.checker.recorded && figureValue(q.check) === 'unchecked' ? ['checker'] : [])
    ],
    // Every question asked started the Advisor's session; only its record says a check was started.
    exposed: (q, key) => (key === 'advisor' ? q.asked : q.checker.recorded),
    detail: (key, count, runs) => `${count} session(s) of ${NO_ANSWER_SESSIONS[key]} gave no answer in ${runs} run(s)`
  }
]

/** A summary with no record of the Advisor holds neither a count nor a population: it is never read as no questions. */
const adviceSpec = (t: FindingsThresholds, of: AdviceKind): Spec => ({
  kind: of.kind,
  per: of.per,
  noDenominator: of.noDenominator,
  threshold: { name: 'advice', value: t.advice },
  keysOf: (run) => (run.advice ?? []).flatMap(of.casesOf),
  contribution: (run, key) => {
    const questions = run.advice
    if (questions === undefined) return { count: null, denominator: null }
    return {
      count: questions.filter((q) => of.casesOf(q).includes(key)).length,
      denominator: questions.filter((q) => of.exposed(q, key)).length
    }
  },
  reaches: (count, tasks) => count >= t.advice && tasks.size >= t.adviceTasks,
  detail: of.detail
})

function specs(t: FindingsThresholds): readonly Spec[] {
  const pauseKey = (e: PauseEntry): string => `${e.why}${SEP}${e.cause}`
  const entriesOf = (run: RunSummary): readonly PauseEntry[] => figureValue(run.pauseEntries) ?? []
  return [
    {
      kind: 'check-refusal',
      per: 'tool call the check judged',
      noDenominator: 'no run behind the finding recorded the tool calls the check judged',
      threshold: { name: 'refusals', value: t.refusals },
      keysOf: (run) => {
        const out: string[] = []
        for (const [check, judged] of Object.entries(figureValue(run.checkJudged) ?? {})) {
          for (const reason of Object.keys(figureValue(judged.refusalReasons) ?? {}))
            out.push(`${check}${SEP}${reason}`)
        }
        return out
      },
      checkOf: (key) => key.split(SEP)[0] ?? '',
      contribution: (run, key) => {
        const [check = '', reason = ''] = key.split(SEP)
        const judged = judgedOf(run, check)
        const reasons = figureValue(judged?.refusalReasons)
        if (judged === undefined || reasons === null) return { count: null, denominator: null }
        return { count: reasons[reason] ?? 0, denominator: figureValue(judged.toolCalls) }
      },
      reaches: (count) => count >= t.refusals,
      detail: (key, count, runs) => {
        const [check, reason] = key.split(SEP)
        return `${count} refusal(s) by ${check} for reason ${reason} in ${runs} run(s)`
      }
    },
    {
      kind: 'pause',
      per: 'round',
      noDenominator: 'no run behind the finding recorded its round count',
      threshold: { name: 'pauses', value: t.pauses },
      keysOf: (run) =>
        entriesOf(run)
          .filter((e) => e.why !== UNKNOWN)
          .map(pauseKey),
      contribution: (run, key) => {
        const entries = figureValue(run.pauseEntries)
        if (entries === null && run.pauses > 0) return { count: null, denominator: null }
        const mine = (entries ?? []).filter((e) => pauseKey(e) === key && e.raisedAgain !== true)
        return { count: mine.length, denominator: figureValue(run.rounds) }
      },
      reaches: (count) => count >= t.pauses,
      raisedAgain: (key, runs) =>
        sum(runs.map((run) => entriesOf(run).filter((e) => pauseKey(e) === key && e.raisedAgain === true).length)),
      detail: (key, count, runs, raisedAgain) => {
        const [why, cause] = key.split(SEP)
        const again = raisedAgain === 0 ? '' : `, raised again ${raisedAgain} time(s)`
        return `${count} pause(s) with why ${why} and reported cause ${cause} in ${runs} run(s)${again}`
      },
      causes: (key, runs) => causesOf(key, runs, pauseKey, (run) => chainsOf(entriesOf(run), pauseKey))
    },
    {
      kind: 'ruling',
      per: 'pause of that cause with a recorded end',
      noDenominator: 'no run behind the finding recorded how a pause of that cause ended',
      threshold: { name: 'rulings', value: t.rulings },
      keysOf: (run) =>
        entriesOf(run).flatMap((e) => {
          const ruling = figureValue(e.ruling)
          if (ruling === null || ruling === UNKNOWN || e.cause === UNKNOWN || e.cause === UNRECORDED) return []
          return [`${ruling}${SEP}${e.cause}`]
        }),
      contribution: (run, key) => {
        const [ruling = '', cause = ''] = key.split(SEP)
        if (figureValue(run.pauseEntries) === null) return { count: null, denominator: null }
        // Only a pause whose end was recorded says whether a ruling of this kind ended it.
        const ended = entriesOf(run).filter((e) => e.cause === cause && e.ruling?.known === true)
        return { count: ended.filter((e) => figureValue(e.ruling) === ruling).length, denominator: ended.length }
      },
      reaches: (count, tasks) => count >= t.rulings && tasks.size >= t.rulingTasks,
      detail: (key, count, runs) => {
        const [ruling, cause] = key.split(SEP)
        return `${count} ruling(s) of kind ${ruling} on pause cause ${cause} in ${runs} run(s)`
      },
      causes: (key, runs) => {
        const cause = key.split(SEP)[1] ?? UNKNOWN
        return causesOf(cause, runs, (e) => e.cause, entriesOf)
      }
    },
    {
      kind: 'check-not-passing',
      per: 'run of the check',
      noDenominator: 'no run behind the finding recorded how often the check ran',
      threshold: { name: 'notPassed', value: t.notPassed },
      keysOf: (run) => Object.keys(figureValue(run.checkJudged) ?? {}),
      checkOf: (key) => key,
      contribution: (run, key) => {
        const judged = judgedOf(run, key)
        const failed = figureValue(judged?.notPassed)
        if (judged === undefined || failed === null) return { count: null, denominator: null }
        return { count: failed, denominator: figureValue(judged.checkRuns) }
      },
      reaches: (count) => count >= t.notPassed,
      detail: (key, count, runs) => `${key} did not pass ${count} time(s) in ${runs} run(s)`
    },
    {
      kind: 'write-refusal',
      per: 'write-path run of the check',
      noDenominator: 'no run behind the finding recorded how often the write path ran the check',
      threshold: { name: 'writeRefusals', value: t.writeRefusals },
      keysOf: (run) => Object.keys(figureValue(run.checkJudged) ?? {}),
      checkOf: (key) => key,
      contribution: (run, key) => {
        const judged = judgedOf(run, key)
        const refused = figureValue(judged?.writeRefused)
        if (judged === undefined || refused === null) return { count: null, denominator: null }
        return { count: refused, denominator: figureValue(judged.writeRuns) }
      },
      reaches: (count) => count >= t.writeRefusals,
      detail: (key, count, runs) => `${key} refused a write ${count} time(s) in ${runs} run(s)`
    },
    {
      kind: 'finding-category',
      per: 'round that recorded findings',
      noDenominator: 'no round behind the finding recorded its finding categories',
      threshold: { name: 'categoryFindings', value: t.categoryFindings },
      keysOf: (run) => [...roundsListing(run).keys()].filter((c) => c !== UNKNOWN),
      contribution: (run, key) => {
        const recorded = run.roundSummaries.filter((r) => r.findingCategories?.known === true)
        if (recorded.length === 0) return { count: null, denominator: null }
        const rounds = roundsListing(run).get(key)?.size ?? 0
        // A category counts as open across rounds only when two or more rounds of the run list it.
        return { count: rounds >= 2 ? rounds : 0, denominator: recorded.length }
      },
      reaches: (count) => count >= t.categoryFindings,
      detail: (key, count, runs) => `category ${key} was listed in ${count} round(s) across ${runs} run(s)`
    },
    ...ADVICE_KINDS.map((of) => adviceSpec(t, of))
  ]
}

/** Per category, the round numbers of the run whose findings list it. */
function roundsListing(run: RunSummary): Map<string, Set<number>> {
  const out = new Map<string, Set<number>>()
  for (const round of run.roundSummaries) {
    for (const category of figureValue(round.findingCategories) ?? []) {
      const set = out.get(category) ?? new Set<number>()
      set.add(round.number)
      out.set(category, set)
    }
  }
  return out
}

/** One entry per chain: a pause and the times it was raised again, with the latest cause verified on any of them. */
function chainsOf(entries: readonly PauseEntry[], keyOf: (entry: PauseEntry) => string): PauseEntry[] {
  const chains: PauseEntry[] = []
  const latest = new Map<string, number>()
  for (const entry of entries) {
    const key = keyOf(entry)
    const at = latest.get(key)
    const chain = at === undefined ? undefined : chains[at]
    if (entry.raisedAgain === true && at !== undefined && chain !== undefined) {
      chains[at] = { ...chain, end: entry.end, verifiedCause: entry.verifiedCause ?? chain.verifiedCause }
    } else {
      latest.set(key, chains.length)
      chains.push(entry)
    }
  }
  return chains
}

function causesOf(
  key: string,
  runs: readonly RunSummary[],
  keyOf: (entry: PauseEntry) => string,
  entriesOf: (run: RunSummary) => readonly PauseEntry[]
): Finding['causes'] {
  const verified: Record<string, number> = {}
  let unverified = 0
  let reported = UNKNOWN
  for (const run of runs) {
    for (const entry of entriesOf(run)) {
      if (keyOf(entry) !== key) continue
      reported = entry.cause
      if (entry.verifiedCause === null) unverified += 1
      else verified[entry.verifiedCause] = (verified[entry.verifiedCause] ?? 0) + 1
    }
  }
  const sorted = Object.fromEntries(Object.entries(verified).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
  return { reported, verified: sorted, unverified }
}

function keyedFindings(all: Kept, spec: Spec, names: ReadonlyMap<string, readonly string[]>): Finding[] {
  const kept = all.runs
  const keys = [...new Set(kept.flatMap((run) => spec.keysOf(run)))].sort()
  const out: Finding[] = []
  for (const key of keys) {
    const joined = spec.checkOf === undefined ? undefined : names.get(spec.checkOf(key))
    // A name recorded only when it fails can outnumber the runs of its check: such a run stands outside the rate, so
    // joining names never makes a rate pass one.
    const contribution = (run: RunSummary): Contribution => {
      const c = spec.contribution(run, key)
      const over = joined !== undefined && c.count !== null && c.denominator !== null && c.count > c.denominator
      return over ? { count: c.count, denominator: null } : c
    }
    let count = 0
    let rateCount = 0
    let denominator = 0
    let withDenominator = 0
    let outside = 0
    const behind: RunSummary[] = []
    const tasks = new Set<string>()
    for (const run of kept) {
      const c = contribution(run)
      if (c.count === null) continue
      count += c.count
      if (c.denominator !== null) {
        rateCount += c.count
        denominator += c.denominator
        withDenominator += 1
      }
      if (c.count > 0) {
        behind.push(run)
        const ref = figureValue(run.workRef)
        if (ref !== null) tasks.add(ref)
        if (c.denominator === null) outside += 1
      }
    }
    if (count === 0 || !spec.reaches(count, tasks)) continue
    const rated = withDenominator > 0 && denominator > 0
    const label = key.split(SEP).join(':')
    const raisedAgain = spec.raisedAgain?.(key, behind)
    out.push(
      build(
        {
          kind: spec.kind,
          key: `${spec.kind}:${label}`,
          count,
          detail: spec.detail(key, count, behind.length, raisedAgain ?? 0),
          ...(raisedAgain === undefined ? {} : { raisedAgain }),
          threshold: spec.threshold,
          denominator: rated ? known(denominator) : unknown(spec.noDenominator),
          per: rated ? spec.per : 'none',
          rate: rated ? rateCount / denominator : null,
          runsOutsideRate: rated ? outside : behind.length,
          causes: spec.causes?.(key, behind),
          ...(joined === undefined ? {} : { names: joined })
        },
        behind,
        all,
        // A run with none of the denominator (the check ran no time) could not have shown it.
        (run) => {
          const c = contribution(run)
          return c.count !== null && c.denominator !== 0
        }
      )
    )
  }
  return out
}

function overThreshold(all: Kept, t: FindingsThresholds): Finding[] {
  const byTask = new Map<string, RunSummary[]>()
  for (const run of all.runs) {
    const ref = figureValue(run.workRef)
    if (ref === null) continue
    byTask.set(ref, [...(byTask.get(ref) ?? []), run])
  }
  const out: Finding[] = []
  for (const [ref, runs] of [...byTask.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    const rounds = runs.map((r) => figureValue(r.rounds))
    const knownRounds = rounds.filter((v): v is number => v !== null)
    const peak = knownRounds.length === 0 ? null : Math.max(...knownRounds)
    const minutes = runs.map((r) => figureValue(r.totalMs))
    const knownMinutes = minutes.filter((v): v is number => v !== null)
    const totalMinutes = knownMinutes.length === 0 ? null : sum(knownMinutes) / 60000
    const overRounds = peak !== null && peak > t.taskRounds
    const overTime = totalMinutes !== null && totalMinutes > t.taskMinutes
    if (!overRounds && !overTime) continue
    const detail = [
      overRounds ? `a run reached ${peak} round(s), over ${t.taskRounds}` : null,
      overTime ? `its runs took ${totalMinutes?.toFixed(1)} minute(s), over ${t.taskMinutes}` : null
    ]
      .filter((v): v is string => v !== null)
      .join('; ')
    const total = knownRounds.length === 0 ? null : sum(knownRounds)
    out.push(
      build(
        {
          kind: 'task-over-threshold',
          key: `task-over-threshold:${ref}`,
          count: total ?? runs.length,
          detail: `task ${ref}: ${detail} (${runs.length} run(s))`,
          threshold: overRounds
            ? { name: 'taskRounds', value: t.taskRounds }
            : { name: 'taskMinutes', value: t.taskMinutes },
          denominator: total === null ? unknown('no run of the task recorded its rounds') : known(1),
          per: total === null ? 'none' : 'task',
          rate: total,
          runsOutsideRate: 0
        },
        runs,
        all,
        (run) => (overRounds ? run.rounds.known : run.totalMs.known)
      )
    )
  }
  return out
}

function taskRuns(runs: readonly RunSummary[]): Map<string, RunSummary[]> {
  const byTask = new Map<string, RunSummary[]>()
  for (const run of runs) {
    const ref = figureValue(run.workRef)
    const key = ref === null ? `run:${run.traceId}` : `task:${ref}`
    const group = byTask.get(key) ?? []
    group.push(run)
    byTask.set(key, group)
  }
  for (const group of byTask.values()) {
    group.sort(
      (a, b) =>
        (figureValue(a.startedAt) ?? '').localeCompare(figureValue(b.startedAt) ?? '') ||
        a.traceId.localeCompare(b.traceId)
    )
  }
  return byTask
}

function verdictsOf(runs: readonly RunSummary[]): SecurityVerdict[] {
  return inTimeOrder(
    runs.flatMap(
      (run) =>
        run.securityVerdicts ??
        run.roundSummaries.flatMap((round) => {
          const recorded = figureValue(round.verdicts)?.security
          const verdict = recorded === NOT_REVIEWED ? undefined : recorded
          const blocking = figureValue(round.findings)?.bySeat.security?.blocking ?? 0
          if (verdict === undefined && blocking === 0) return []
          return [
            { at: unknown<string>('older summary has no verdict time'), approved: verdict === 'approve', blocking }
          ]
        })
    )
  )
}

/** Leave undated entries at their recorded positions while ordering every dated entry by time. */
function inTimeOrder<T extends { readonly at: Figure<string> }>(entries: readonly T[]): T[] {
  const time = (entry: T) => timestamp(figureValue(entry.at))
  const timed = entries
    .filter((entry) => time(entry) !== null)
    .sort((a, b) => (time(a) as number) - (time(b) as number))
  let i = 0
  return entries.map((entry) => (time(entry) === null ? entry : (timed[i++] as T)))
}

/** An unnumbered run supplies evidence only for its own change. */
function runsOfChange(run: RunSummary, task: readonly RunSummary[]): readonly RunSummary[] {
  const number = figureValue(run.pullRequestNumber)
  return number === null ? [run] : task.filter((other) => figureValue(other.pullRequestNumber) === number)
}

/**
 * The last security verdict that can precede the merge. A verdict with no recorded time is not known to come after
 * it, so it counts unless its run started after the merge.
 */
function securityAtMerge(runs: readonly RunSummary[], merge: number | null): SecurityVerdict | undefined {
  const before = runs.flatMap((run) => {
    const started = timestamp(figureValue(run.startedAt))
    const startedAfter = merge !== null && started !== null && started > merge
    return verdictsOf([run]).filter((verdict) => {
      const at = timestamp(figureValue(verdict.at))
      if (merge === null) return true
      return at === null ? !startedAfter : at <= merge
    })
  })
  return inTimeOrder(before).at(-1)
}

function severeRuns(all: Kept, grouped: ReadonlyMap<string, RunSummary[]>): Finding[] {
  const out: Finding[] = []
  for (const runs of grouped.values()) {
    const merges = new Set<string | number>()
    for (const run of runs) {
      const merge = timestamp(figureValue(run.mergedAt))
      const lastSecurity = securityAtMerge(runsOfChange(run, runs), merge)
      const change = figureValue(run.pullRequestNumber) ?? run.traceId
      const blockingSecurity =
        figureValue(run.pullRequestState) === 'merged' && !merges.has(change) ? (lastSecurity?.blocking ?? 0) : 0
      if (blockingSecurity > 0) merges.add(change)
      const parts = [
        run.reverts > 0 ? `${run.reverts} revert(s)` : null,
        run.incidents > 0 ? `${run.incidents} incident(s)` : null,
        blockingSecurity > 0 ? `merged with ${blockingSecurity} blocking security finding(s) in the last verdict` : null
      ].filter((v): v is string => v !== null)
      if (parts.length === 0) continue
      out.push(
        build(
          {
            kind: 'severe-run',
            key: `severe-run:${runIdOf(run)}`,
            count: run.reverts + run.incidents + blockingSecurity,
            detail: `run ${runIdOf(run)}: ${parts.join(', ')}`,
            threshold: null
          },
          [run],
          all,
          // Every run records its reverts, incidents and rounds.
          () => true
        )
      )
    }
  }
  return out
}

type LossKind =
  | 'review-send-back'
  | 'approved-send-back'
  | 'stop-time'
  | 'merge-wait'
  | 'stood-still'
  | 'stops-at-once'
  | 'slow-publication'

type LossOccurrence = {
  readonly kind: LossKind
  readonly key: string
  readonly detail: string
  readonly runs: readonly RunSummary[]
  readonly at: string | null
  readonly ms: number | null
  readonly blockingKinds?: readonly string[]
  /** The runs that show the loss, when not every one of `runs` does. */
  readonly shownBy?: readonly RunSummary[]
  /** The finding's line, when it is read from all its occurrences rather than the first one. */
  readonly describe?: (group: readonly LossOccurrence[]) => string
  /** The causes of the stops of one moment. */
  readonly causes?: readonly string[]
}

const MINUTE = 60_000
const LOSS_MINUTES = 10
const WAIT_MINUTES = 5
/** A publication slower than this, outside stops and stretches, is a loss; the usual one takes its tests' time. */
const PUBLICATION_MINUTES = 30
/** Stretches overlapping this long, or infrastructure stops begun this close, are one moment. */
const MOMENT_MINUTES = 5
const INFRASTRUCTURE = 'infrastructure'

type Stop = {
  readonly run: RunSummary
  readonly why: string
  readonly cause: string
  readonly start: number | null
  readonly end: number | null
}

function stopsOf(runs: readonly RunSummary[]): Stop[] {
  return runs.flatMap((run) => {
    const entries = figureValue(run.pauseEntries) ?? []
    const recorded = chainsOf(entries, (entry) => JSON.stringify([entry.round, entry.why, entry.cause])).map(
      (entry) => ({
        run,
        why: entry.why,
        cause: entry.verifiedCause ?? entry.cause,
        start: timestamp(figureValue(entry.startedAt)),
        end: timestamp(figureValue(entry.end)?.at)
      })
    )
    const missing = Math.max(0, run.pauses - entries.length)
    const unrecorded = { run, why: UNKNOWN, cause: UNRECORDED, start: null, end: null }
    return [...recorded, ...Array.from({ length: missing }, () => unrecorded)]
  })
}

function elapsed(start: number | null, end: number | null): number | null {
  return start === null || end === null || end < start ? null : end - start
}

function excludingStops(start: number | null, end: number | null, stops: readonly Stop[]): number | null {
  if (start === null || end === null || end < start) return null
  if (start === end) return 0
  const overlaps: Interval[] = []
  for (const stop of stops) {
    if ((stop.start !== null && stop.start >= end) || (stop.end !== null && stop.end <= start)) continue
    if (stop.start === null || stop.end === null || stop.end < stop.start) return null
    overlaps.push({ startMs: Math.max(start, stop.start), endMs: Math.min(end, stop.end) })
  }
  return end - start - clockOf(overlaps)
}

function reviewsOf(run: RunSummary): readonly ReviewSummary[] {
  return (
    run.reviews ??
    [...run.roundSummaries]
      .sort((a, b) => a.number - b.number)
      .flatMap((round) => {
        const verdicts = Object.values(figureValue(round.verdicts) ?? {}).filter((v) => v && v !== NOT_REVIEWED)
        if (verdicts.length !== 2) return []
        const blocking = figureValue(round.findings)?.blocking
        return [
          {
            at: unknown<string>('older summary has no verdict time'),
            allApproved: blocking === 0 && verdicts.every((verdict) => verdict === 'approve'),
            blocking: blocking ?? 0,
            blockingKinds: Array.from({ length: blocking ?? 0 }, () => UNKNOWN)
          }
        ]
      })
  )
}

/** What each recorded send-back cause reads as, after both review seats approved. */
const APPROVED_SEND_BACK_WORDS: Readonly<Record<SendBackCause | 'false-alarm', string>> = {
  other: 'a cause outside the named ones',
  unknown: 'the cause is not known',
  'review-remark': 'a blocking remark from review',
  'round-test': "a test of the round's own run failed",
  'local-checks': 'the local checks failed',
  'refused-push': 'the push was refused',
  'red-ci': 'a check on the code host failed',
  conflict: 'the change conflicted with the main branch',
  'live-check': 'a live check failed',
  'person-decision': 'a person sent it back',
  'no-result': 'a turn gave no usable result',
  'false-alarm': "a test the task had not changed failed in the round's run and passed every time it ran alone"
}

/** A recorded cause as read back: a value outside the Log's closed list reads `unknown`. */
const sendBackCauseOf = (recorded: string): SendBackCause =>
  (SEND_BACK_CAUSES as readonly string[]).includes(recorded) ? (recorded as SendBackCause) : 'unknown'

/** The record of why the round after a review was sent back: the first one between that review and the next. */
function sendBackBetween(
  sendBacks: readonly SendBackSummary[],
  from: number | null,
  to: number | null
): SendBackSummary | undefined {
  if (from === null || to === null) return undefined
  return sendBacks.find((record) => {
    const at = timestamp(figureValue(record.at))
    return at !== null && at >= from && at < to
  })
}

/** A red round test is a false alarm only with positive proof for every file that blocked. */
function isFalseAlarm(record: SendBackSummary): boolean {
  return (
    record.cause === 'round-test' &&
    record.testsOmitted === 0 &&
    record.tests.length > 0 &&
    record.tests.every((test) => test.changed === false && test.runs > 0 && test.passed === test.runs)
  )
}

function reviewLosses(runs: readonly RunSummary[], stops: readonly Stop[]): LossOccurrence[] {
  const reviews = inTimeOrder(runs.flatMap((run) => reviewsOf(run).map((review) => ({ ...review, run }))))
  const sendBacks = inTimeOrder(runs.flatMap((run) => run.sendBacks ?? []))
  return reviews.slice(0, -1).flatMap((review, i): LossOccurrence[] => {
    const next = reviews[i + 1]
    if (next === undefined) return []
    const at = figureValue(review.at)
    const record = sendBackBetween(sendBacks, timestamp(at), timestamp(figureValue(next.at)))
    // A red round test folded into the verdicts reads as a blocking finding, and is no remark from review.
    const redTest = record?.cause === 'round-test'
    if (!redTest && review.blocking === 0 && !review.allApproved) return []
    const ms = excludingStops(timestamp(at), timestamp(figureValue(next.at)), stops)
    const sentBack = !redTest && review.blocking > 0
    const cause =
      record === undefined ? undefined : isFalseAlarm(record) ? 'false-alarm' : sendBackCauseOf(record.cause)
    return [
      {
        kind: sentBack ? 'review-send-back' : 'approved-send-back',
        key: sentBack ? 'review-send-back:blocking-remarks' : `approved-send-back:${cause ?? 'cause-unrecorded'}`,
        detail: sentBack
          ? 'Blocking review remarks sent rounds back.'
          : `Rounds were sent back after both review seats approved${
              cause === undefined ? '. The cause was not recorded.' : `: ${APPROVED_SEND_BACK_WORDS[cause]}.`
            }`,
        ms,
        at,
        runs: [review.run, next.run],
        // The next review only ends the measured time.
        shownBy: [review.run],
        ...(sentBack ? { blockingKinds: review.blockingKinds } : {})
      }
    ]
  })
}

function stopLosses(stops: readonly Stop[]): LossOccurrence[] {
  const through = new Map<string, number>()
  return [...stops]
    .sort((a, b) => (a.start ?? Number.POSITIVE_INFINITY) - (b.start ?? Number.POSITIVE_INFINITY))
    .map((stop) => {
      let ms = elapsed(stop.start, stop.end)
      if (ms !== null && stop.start !== null && stop.end !== null) {
        const previous = through.get(stop.cause) ?? Number.NEGATIVE_INFINITY
        ms = Math.max(0, stop.end - Math.max(stop.start, previous))
        through.set(stop.cause, Math.max(stop.end, previous))
      }
      return {
        kind: 'stop-time',
        key: `stop-time:${stop.cause}`,
        detail: stoppedFor(stop.cause),
        at: stop.start === null ? null : new Date(stop.start).toISOString(),
        ms,
        runs: [stop.run]
      }
    })
}

function mergeLosses(runs: readonly RunSummary[]): LossOccurrence[] {
  const merged = new Map<string | number, RunSummary>()
  for (const run of runs) {
    if (figureValue(run.pullRequestState) !== 'merged') continue
    const key = figureValue(run.pullRequestNumber) ?? run.traceId
    const previous = merged.get(key)
    if (previous === undefined || run.mergedAt?.known) merged.set(key, run)
  }
  return [...merged.values()].flatMap((run): LossOccurrence[] => {
    const at = figureValue(run.mergedAt)
    const end = timestamp(at)
    const ownPublication = timestamp(figureValue(run.publishedAt))
    if (end !== null && ownPublication !== null && ownPublication > end) return []
    const matching = runsOfChange(run, runs)
    const publications = matching.flatMap((other) => {
      const time = timestamp(figureValue(other.publishedAt))
      return time === null || (end !== null && time > end) ? [] : [{ time, run: other }]
    })
    const published = publications.sort((a, b) => a.time - b.time).at(-1)
    const latestReview = inTimeOrder(
      matching
        .flatMap((other) => other.reviews ?? [])
        .filter((review) => {
          const time = timestamp(figureValue(review.at))
          return end === null || (time !== null && time <= end)
        })
    ).at(-1)
    const approved =
      published !== undefined ||
      (latestReview?.allApproved === true && latestReview.blocking === 0) ||
      matching.some((other) => {
        const time = timestamp(figureValue(other.approvedAt))
        if (time !== null) return end === null || time <= end
        // A summary stored before the approval's time was kept still says that the run ended approved.
        return other.approvedAt === undefined && figureValue(other.stopRule) === 'approved'
      })
    if (!approved) return []
    const ms = elapsed(published?.time ?? null, end)
    if (ms !== null && ms <= WAIT_MINUTES * MINUTE) return []
    return [
      {
        kind: 'merge-wait',
        key: 'merge-wait:after-publication',
        detail: 'Approved changes waited for their merge.',
        at,
        ms,
        runs: published === undefined ? [run] : [published.run, run],
        // With a publication recorded, the run that records the merge only ends the wait.
        shownBy: [published?.run ?? run]
      }
    ]
  })
}

/** The clock time `mine` adds to what `covered` already holds; `mine` is then held too. */
function addedMs(covered: Interval[], mine: readonly Interval[]): number {
  const before = clockOf(covered)
  covered.push(...mine)
  return clockOf(covered) - before
}

const coveredOf = (held: Map<string, Interval[]>, key: string): Interval[] => {
  const covered = held.get(key) ?? []
  held.set(key, covered)
  return covered
}

/** What is left of `whole` outside the stops, in time order. */
function outsideStops(whole: Interval, stops: readonly Stop[]): Interval[] {
  let left = [whole]
  for (const { start, end } of stops) {
    if (start === null || end === null || end <= start) continue
    left = left.flatMap((piece) => {
      if (end <= piece.startMs || start >= piece.endMs) return [piece]
      return [
        ...(start > piece.startMs ? [{ startMs: piece.startMs, endMs: start }] : []),
        ...(end < piece.endMs ? [{ startMs: end, endMs: piece.endMs }] : [])
      ]
    })
  }
  return left
}

/** One stretch of a run as far as it lies outside its task's stops. */
type Still = {
  readonly run: RunSummary
  readonly task: string
  /** `null` when no host was recorded: the stretch then shares no moment. */
  readonly host: string | null
  readonly pieces: readonly Interval[]
}

const startOf = (still: Still): number => still.pieces[0]?.startMs ?? 0

/** Whether two stretches overlap for long enough to be one moment. */
function together(a: Still, b: Still): boolean {
  if (a.host === null || a.host !== b.host || a.task === b.task) return false
  const shared = clockOf(a.pieces) + clockOf(b.pieces) - clockOf([...a.pieces, ...b.pieces])
  return shared >= MOMENT_MINUTES * MINUTE
}

/** The stretches that are linked by their overlaps, each group in time order. */
function momentsOfStills(stills: readonly Still[]): Still[][] {
  let groups: Still[][] = []
  for (const still of stills) {
    const linked = groups.filter((group) => group.some((other) => together(still, other)))
    groups = [...groups.filter((group) => !linked.includes(group)), [...linked.flat(), still]]
  }
  return groups.map((group) => group.sort((a, b) => startOf(a) - startOf(b)))
}

const describeTogether = (group: readonly LossOccurrence[]): string =>
  `Runs of different tasks on one host stood still at the same moment, ${group.length} moment(s). The records do not say why.`

/**
 * The minutes runs stood still outside a stop of their task: the moments several tasks share, and apart from them each
 * stretch of a run alone. Minutes of one moment, or of one task's runs alone, are counted once.
 */
function stillLosses(grouped: ReadonlyMap<string, RunSummary[]>): LossOccurrence[] {
  const stills: Still[] = []
  const unmeasured: LossOccurrence[] = []
  const alone = (run: RunSummary, atMs: number, ms: number | null): LossOccurrence => ({
    kind: 'stood-still',
    key: 'stood-still:alone',
    detail: 'A run stood still alone. The records do not say why.',
    runs: [run],
    at: new Date(atMs).toISOString(),
    ms
  })
  for (const [task, runs] of grouped) {
    const stops = stopsOf(runs)
    for (const run of runs) {
      for (const stretch of figureValue(run.stretches) ?? []) {
        // A stop with a missing end may or may not hold the stretch: its time outside stops is unknown.
        if (excludingStops(stretch.startMs, stretch.endMs, stops) === null) {
          unmeasured.push(alone(run, stretch.startMs, null))
          continue
        }
        const pieces = outsideStops(stretch, stops)
        if (clockOf(pieces) < STRETCH_MS) continue
        stills.push({ run, task, host: figureValue(run.hostId), pieces })
      }
    }
  }
  stills.sort((a, b) => startOf(a) - startOf(b) || a.task.localeCompare(b.task))
  const covered = new Map<string, Interval[]>()
  const measured = momentsOfStills(stills)
    .sort((a, b) => startOf(a[0] as Still) - startOf(b[0] as Still))
    .map((moment): LossOccurrence => {
      const first = moment[0] as Still
      const pieces = moment.flatMap((still) => still.pieces)
      // A group of one task is no common moment.
      if (new Set(moment.map((still) => still.task)).size < 2)
        return alone(first.run, startOf(first), addedMs(coveredOf(covered, first.task), pieces))
      return {
        kind: 'stood-still',
        key: 'stood-still:together',
        detail: '',
        describe: describeTogether,
        runs: [...new Set(moment.map((still) => still.run))],
        at: new Date(startOf(first)).toISOString(),
        ms: clockOf(pieces)
      }
    })
  return [...measured, ...unmeasured]
}

/** An infrastructure stop whose start and host are recorded, so it can share a moment. */
type Outage = Stop & { readonly task: string; readonly host: string; readonly start: number }

function describeOutages(group: readonly LossOccurrence[]): string {
  const listed = (values: readonly string[]): string => [...new Set(values)].sort().join(', ')
  const tasks = group.flatMap(({ runs }) => runs.map((run) => figureValue(run.workRef) ?? runIdOf(run)))
  const causes = group.flatMap((occurrence) => occurrence.causes ?? [])
  return `Infrastructure stops began in different tasks on one host at the same moment, ${group.length} moment(s); tasks ${listed(tasks)}; causes ${listed(causes)}.`
}

/**
 * Infrastructure stops of different tasks on one host that began within `MOMENT_MINUTES` of each other, one occurrence
 * for each such moment: from its first stop to its last end.
 */
function outageLosses(grouped: ReadonlyMap<string, RunSummary[]>): LossOccurrence[] {
  const byHost = new Map<string, Outage[]>()
  for (const [task, runs] of grouped) {
    for (const stop of stopsOf(runs)) {
      const host = figureValue(stop.run.hostId)
      const { start } = stop
      if (stop.why !== INFRASTRUCTURE || start === null || host === null) continue
      const outages = byHost.get(host) ?? []
      outages.push({ ...stop, task, host, start })
      byHost.set(host, outages)
    }
  }
  return [...byHost.values()].flatMap((outages) => {
    outages.sort((a, b) => a.start - b.start || a.task.localeCompare(b.task))
    const covered: Interval[] = []
    const out: LossOccurrence[] = []
    let i = 0
    while (i < outages.length) {
      const first = outages[i] as Outage
      const moment = outages.slice(i).filter((o) => o.start - first.start <= MOMENT_MINUTES * MINUTE)
      if (new Set(moment.map((o) => o.task)).size < 2) {
        i += 1
        continue
      }
      i += moment.length
      const open = moment.some((o) => o.end === null || o.end < o.start)
      const end = Math.max(...moment.map((o) => o.end ?? o.start))
      out.push({
        kind: 'stops-at-once',
        key: 'stops-at-once:infrastructure',
        detail: '',
        describe: describeOutages,
        causes: moment.map((o) => o.cause),
        runs: [...new Set(moment.map((o) => o.run))],
        at: new Date(first.start).toISOString(),
        ms: open ? null : addedMs(covered, [{ startMs: first.start, endMs: end }])
      })
    }
    return out
  })
}

/**
 * Approved changes whose publication, from the last approval to the end of the publication step, took more than
 * `PUBLICATION_MINUTES` outside the task's stops and the change's stretches without a record.
 */
function publicationLosses(runs: readonly RunSummary[], stops: readonly Stop[]): LossOccurrence[] {
  const changes = new Map<string | number, RunSummary>()
  for (const run of runs) changes.set(figureValue(run.pullRequestNumber) ?? run.traceId, run)
  return [...changes.values()].flatMap((run): LossOccurrence[] => {
    const matching = runsOfChange(run, runs)
    const timesOf = (of: (run: RunSummary) => Figure<string> | undefined) =>
      matching
        .flatMap((other) => {
          const time = timestamp(figureValue(of(other)))
          return time === null ? [] : [{ time, run: other }]
        })
        .sort((a, b) => a.time - b.time)
    const published = timesOf((other) => other.publishedAt).at(-1)
    if (published === undefined) return []
    const approved = timesOf((other) => other.approvedAt)
      .filter(({ time }) => time <= published.time)
      .at(-1)
    const limit = PUBLICATION_MINUTES * MINUTE
    if (approved === undefined || published.time - approved.time <= limit) return []
    const stretches = matching.flatMap((other) =>
      (figureValue(other.stretches) ?? []).map(
        ({ startMs, endMs }): Stop => ({ run: other, why: UNKNOWN, cause: UNKNOWN, start: startMs, end: endMs })
      )
    )
    const ms = excludingStops(approved.time, published.time, [...stops, ...stretches])
    if (ms !== null && ms <= limit) return []
    return [
      {
        kind: 'slow-publication',
        key: 'slow-publication:approval-to-publication',
        detail: `Approved changes took more than ${PUBLICATION_MINUTES} minutes to publish.`,
        runs: [...new Set([approved.run, published.run])],
        at: new Date(published.time).toISOString(),
        ms
      }
    ]
  })
}

/** Whether a run holds the records its kind of loss is measured from. */
const COULD_SHOW_LOSS: Readonly<Record<LossKind, (run: RunSummary) => boolean>> = {
  'review-send-back': (run) => reviewsOf(run).length > 0,
  'approved-send-back': (run) => reviewsOf(run).length > 0,
  'stop-time': (run) => run.pauses === 0 || run.pauseEntries?.known === true,
  'merge-wait': (run) => figureValue(run.pullRequestState) === 'merged',
  'stood-still': (run) => run.stretches?.known === true,
  'stops-at-once': (run) => run.hostId?.known === true && (run.pauses === 0 || run.pauseEntries?.known === true),
  'slow-publication': (run) => run.approvedAt?.known === true && run.publishedAt?.known === true
}

function lossFindings(all: Kept, grouped: ReadonlyMap<string, RunSummary[]>): Finding[] {
  const byKey = new Map<string, LossOccurrence[]>()
  const perTask = [...grouped.values()].flatMap((runs) => {
    const stops = stopsOf(runs)
    return [...reviewLosses(runs, stops), ...stopLosses(stops), ...mergeLosses(runs), ...publicationLosses(runs, stops)]
  })
  // A moment is shared across tasks, so these are read over all of them at once.
  for (const occurrence of [...perTask, ...stillLosses(grouped), ...outageLosses(grouped)]) {
    const group = byKey.get(occurrence.key) ?? []
    group.push(occurrence)
    byKey.set(occurrence.key, group)
  }
  const out: Finding[] = []
  for (const group of byKey.values()) {
    const sample = group[0]
    if (sample === undefined) continue
    const knownMinutes = sum(group.map(({ ms }) => ms ?? 0)) / MINUTE
    const missingTimes = group.filter(({ ms }) => ms === null).length
    if (knownMinutes < LOSS_MINUTES && missingTimes === 0) continue
    const kinds = new Map<string, number>()
    for (const { blockingKinds } of group)
      for (const kind of blockingKinds ?? []) kinds.set(kind, (kinds.get(kind) ?? 0) + 1)
    const blockingKinds =
      kinds.size === 0 ? undefined : Object.fromEntries([...kinds].sort(([a], [b]) => a.localeCompare(b)))
    const detail =
      blockingKinds === undefined
        ? (sample.describe?.(group) ?? sample.detail)
        : `${sample.detail} Blocking remarks by kind: ${Object.entries(blockingKinds)
            .map(([kind, n]) => `${kind} ${n}`)
            .join(', ')}.`
    const runs = [...new Set(group.flatMap((occurrence) => occurrence.runs))]
    const times = group.flatMap(({ at }) => (at === null ? [] : [at])).sort()
    const finding = build(
      {
        kind: sample.kind,
        key: sample.key,
        count: group.length,
        detail,
        threshold: { name: 'lost minutes', value: LOSS_MINUTES }
      },
      runs,
      all,
      COULD_SHOW_LOSS[sample.kind]
    )
    const exposed = all.exposure?.get(sample.key)
    if (exposed !== undefined) {
      const showed = [...new Set(group.flatMap((occurrence) => occurrence.shownBy ?? occurrence.runs))]
      all.exposure?.set(sample.key, { couldShow: exposed.couldShow, showed })
    }
    out.push({
      ...finding,
      // A loss is quiet since it was last seen, not since the newest run behind it started.
      quiet: quietOf(times.at(-1) ?? null, all.runs, COULD_SHOW_LOSS[sample.kind]),
      firstSeen: times[0] ?? null,
      lastSeen: times.at(-1) ?? null,
      cost: {
        ...finding.cost,
        minutes: missingTimes === 0 ? known(knownMinutes) : unknown('one or more occurrences lack a recorded time')
      },
      loss: { knownMinutes, missingTimes, ...(blockingKinds === undefined ? {} : { blockingKinds }) }
    })
  }
  return out
}

const KIND_ORDER: readonly FindingKind[] = [
  'severe-run',
  'review-send-back',
  'approved-send-back',
  'stop-time',
  'merge-wait',
  'stood-still',
  'stops-at-once',
  'slow-publication',
  'refused-start',
  'stopped-build',
  'check-refusal',
  'pause',
  'ruling',
  'check-not-passing',
  'write-refusal',
  'finding-category',
  'advice-held-back',
  'advice-not-followed',
  'advice-not-asked',
  'advice-no-answer',
  'task-over-threshold'
]

/** One wait and its length, or `null` when no completion is known. */
type StartWait = { readonly kind: string; readonly ms: number | null; readonly refusals: number }

/** The records of one subject: a plan, a batch or a task with one or two addresses. */
function startSubjects(starts: readonly StartFact[]): { label: string; facts: StartFact[] }[] {
  const parent = new Map<string, string>()
  const rootOf = (key: string): string => {
    const up = parent.get(key)
    return up === undefined || up === key ? key : rootOf(up)
  }
  const keysOf = (fact: StartFact): string[] => {
    if (fact.action === 'plan_build') return [`plan:${fact.target}`]
    if (fact.action === 'batch_start') return [`batch:${fact.target}`]
    return fact.target.split(' ').filter((key) => key !== '')
  }
  for (const fact of starts) {
    const [first, ...rest] = keysOf(fact)
    if (first === undefined) continue
    for (const key of rest) parent.set(rootOf(key), rootOf(first))
  }
  const groups = new Map<string, { keys: Set<string>; facts: StartFact[] }>()
  for (const fact of starts) {
    const keys = keysOf(fact)
    const first = keys[0]
    if (first === undefined) continue
    const root = rootOf(first)
    const group = groups.get(root) ?? { keys: new Set<string>(), facts: [] }
    for (const key of keys) group.keys.add(key)
    group.facts.push(fact)
    groups.set(root, group)
  }
  return [...groups.values()].map(({ keys, facts }) => {
    const sorted = [...keys].sort()
    const issue = sorted.find((key) => key.startsWith('issue:'))
    const label = issue?.slice('issue:'.length) ?? (sorted[0] as string).replace(/^(task|batch|plan):/, '')
    return { label, facts }
  })
}

const refusalKindOf = (fact: StartFact): string =>
  fact.kind !== null && /^[a-z_]+$/.test(fact.kind) ? fact.kind : 'other'

/**
 * Refused starts and stopped builds use separate subject populations and the same wait rules.
 */
function startAndBuildFindings(
  all: Kept,
  starts: readonly StartFact[],
  filter: FindingsFilter,
  period: FindingsPeriod
): Finding[] {
  return [
    ...commandWaitFindings(
      all,
      starts.filter((fact) => fact.action !== 'plan_build'),
      filter,
      period,
      'refused-start'
    ),
    ...commandWaitFindings(
      all,
      starts.filter((fact) => fact.action === 'plan_build'),
      filter,
      period,
      'stopped-build'
    )
  ]
}

function commandWaitFindings(
  all: Kept,
  starts: readonly StartFact[],
  filter: FindingsFilter,
  period: FindingsPeriod,
  findingKind: 'refused-start' | 'stopped-build'
): Finding[] {
  const runFilters = [filter.project, filter.processVersion, filter.model, filter.host, filter.tranche]
  if (runFilters.some((value) => value !== undefined)) return []
  const build = findingKind === 'stopped-build'
  const from = timestamp(period.from) ?? Number.NEGATIVE_INFINITY
  const to = period.mode === 'explicit' ? (timestamp(period.to) ?? Number.POSITIVE_INFINITY) : Number.POSITIVE_INFINITY
  const inside = (fact: StartFact): boolean => {
    if (period.mode === 'all') return true
    const at = timestamp(fact.at)
    return at !== null && at >= from && at <= to
  }
  type Group = { tasks: Set<string>; batches: Set<string>; times: string[]; waits: StartWait[] }
  const byKind = new Map<string, Group>()
  const groupOf = (kind: string): Group => {
    const group = byKind.get(kind) ?? { tasks: new Set(), batches: new Set(), times: [], waits: [] }
    byKind.set(kind, group)
    return group
  }
  const unique = [...new Map(starts.map((fact) => [fact.eventId, fact])).values()]
  for (const { label, facts } of startSubjects(unique)) {
    const ordered = [...facts].sort((a, b) => a.at.localeCompare(b.at) || a.eventId.localeCompare(b.eventId))
    /** The first refusal of each kind still waiting for a start, and how many of that kind wait with it. */
    const waiting = new Map<string, { since: string; refusals: number }>()
    for (const fact of ordered) {
      if (fact.result === 'ok') {
        for (const [kind, { since, refusals }] of waiting) {
          groupOf(kind).waits.push({ kind, ms: elapsed(timestamp(since), timestamp(fact.at)), refusals })
        }
        waiting.clear()
        continue
      }
      if (!inside(fact)) continue
      const kind = refusalKindOf(fact)
      const group = groupOf(kind)
      ;(fact.action === 'batch_start' ? group.batches : group.tasks).add(label)
      group.times.push(fact.at)
      const held = waiting.get(kind)
      if (held) held.refusals += 1
      else waiting.set(kind, { since: fact.at, refusals: 1 })
    }
    for (const [kind, { refusals }] of waiting) groupOf(kind).waits.push({ kind, ms: null, refusals })
  }
  const keptRefs = build ? [] : tasksOf(all.runs).tasks
  const refused = [...byKind.values()].flatMap((group) => [...group.tasks])
  const keptTasks = new Set([...keptRefs, ...refused]).size
  return [...byKind].map(([kind, group]): Finding => {
    const tasks = [...group.tasks].sort()
    const times = [...group.times].sort()
    const knownMinutes = sum(group.waits.map(({ ms }) => ms ?? 0)) / MINUTE
    // Each refusal still waiting for completion lacks a time.
    const missingTimes = sum(group.waits.map(({ ms, refusals }) => (ms === null ? refusals : 0)))
    const named = [...tasks, ...[...group.batches].sort().map((batch) => `batch ${batch}`)]
    const last = times.at(-1) ?? null
    return {
      kind: findingKind,
      key: `${findingKind}:${kind}`,
      count: times.length,
      denominator: unknown('no population is stated for this finding'),
      per: 'none',
      rate: null,
      runsOutsideRate: 0,
      runs: 0,
      tasks,
      keptTasks,
      runsWithoutTask: 0,
      cost: {
        rounds: unknown(build ? 'a stopped build has no run rounds' : 'a refused start has no rounds'),
        stops: unknown(build ? 'a stopped build has no run to stop' : 'a refused start has no run to stop'),
        minutes:
          missingTimes === 0
            ? known(knownMinutes)
            : unknown(
                build ? 'one or more builds have not gone on yet' : 'one or more refused starts have no start yet'
              )
      },
      loss: { knownMinutes, missingTimes },
      firstSeen: times[0] ?? null,
      lastSeen: last,
      quiet: quietOf(last, all.runs, () => true),
      threshold: { name: build ? 'stopped builds' : 'refused starts', value: 1 },
      detail: `${build ? 'Builds stopped' : 'Starts refused'} (${kind}) for ${named.join(', ')}.`,
      runIds: []
    }
  })
}

/** Damage first, then timed losses, then recurring counts and single slow tasks. */
const WITH_TASKS = 2
function tierOf(finding: Finding): number {
  if (finding.kind === 'severe-run') return 0
  if (finding.loss !== undefined) return 1
  if (finding.kind === 'task-over-threshold') return 4
  return finding.tasks.length > 0 ? WITH_TASKS : 3
}

function byOrder(a: Finding, b: Finding): number {
  const tier = tierOf(a) - tierOf(b)
  if (tier !== 0) return tier
  if (a.loss !== undefined && b.loss !== undefined && a.loss.knownMinutes !== b.loss.knownMinutes)
    return b.loss.knownMinutes - a.loss.knownMinutes
  // Every finding of one result keeps the same tasks, so more tasks hit is a larger share of them.
  if (tierOf(a) === WITH_TASKS && a.tasks.length !== b.tasks.length) return b.tasks.length - a.tasks.length
  const kind = KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind)
  if (kind !== 0) return kind
  return a.key < b.key ? -1 : a.key > b.key ? 1 : 0
}

/**
 * The findings over `summaries` kept by `filter`. The same summaries, filter and thresholds always return the same
 * findings in the same order. Only the findings command opts into the default seven-day period. A given `exposure`
 * is filled with the runs that could have shown each finding counted from runs; it changes no finding.
 */
export function computeFindings(
  summaries: readonly RunSummary[],
  filter: FindingsFilter = {},
  thresholds: FindingsThresholds = DEFAULT_THRESHOLDS,
  recent = false,
  starts: readonly StartFact[] = [],
  exposure?: FindingsExposure
): FindingsResult {
  const matching = summaries.filter((run) => matchesRun(run, filter))
  const period = periodOf(matching, filter, recent)
  const kept = matching.filter((run) => inPeriod(run, period))
  const coverage = coverageOf(summaries.length, kept)
  const { runs, names } = joinNames(kept)
  const all: Kept = { runs, tasks: tasksOf(runs).tasks.length, ...(exposure === undefined ? {} : { exposure }) }
  const grouped = taskRuns(runs)
  const security = { stoppedTasks: 0, lastApprovedTasks: 0 }
  const refusals = { count: 0, tasks: 0 }
  for (const group of grouped.values()) {
    const verdicts = verdictsOf(group)
    if (verdicts.some((v) => v.blocking > 0)) {
      security.stoppedTasks++
      if (verdicts.at(-1)?.approved === true) security.lastApprovedTasks++
    }
    const refused = sum(
      group.flatMap((run) =>
        Object.values(figureValue(run.checkJudged) ?? {}).map((judged) => figureValue(judged.toolRefused) ?? 0)
      )
    )
    refusals.count += refused
    if (refused > 0) refusals.tasks++
  }
  const context = { coverage, period, security, refusals }
  const losses = [
    ...severeRuns(all, grouped),
    ...lossFindings(all, grouped),
    ...startAndBuildFindings(all, starts, filter, period)
  ]
  if (kept.length < thresholds.minRuns && losses.length === 0) {
    return {
      status: 'not-enough-data',
      runsKept: kept.length,
      minRuns: thresholds.minRuns,
      findings: losses.sort(byOrder),
      ...context
    }
  }
  const findings = [
    ...losses,
    ...(kept.length < thresholds.minRuns
      ? []
      : [...specs(thresholds).flatMap((spec) => keyedFindings(all, spec, names)), ...overThreshold(all, thresholds)])
  ].sort(byOrder)
  return { status: 'findings', findings, ...context }
}
