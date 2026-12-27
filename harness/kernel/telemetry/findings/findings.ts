/**
 * Findings over run summaries (`harness/kernel/telemetry/findings.md`). A pure function: no I/O, no clock. It reads
 * `RunSummary` values only, so it does not care where the records were read. A finding is observed, never a cause
 * or a fix: it states a count, the population the count is judged against when that population is known, and the
 * runs behind it. A figure the summaries do not hold reads unknown with a reason, never zero, and nothing is inferred.
 */

import { type CheckJudged, type Figure, known, type PauseEntry, type RunSummary, unknown } from '../statistics/summary'

export type FindingKind =
  | 'check-refusal'
  | 'pause'
  | 'ruling'
  | 'check-not-passing'
  | 'write-refusal'
  | 'finding-category'
  | 'task-over-threshold'
  | 'severe-run'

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
  /** A task is over when one of its runs reached more rounds than this, or its runs together ran longer than `taskMinutes`. */
  readonly taskRounds: number
  readonly taskMinutes: number
}

export const DEFAULT_THRESHOLDS: FindingsThresholds = {
  minRuns: 5,
  refusals: 3,
  pauses: 3,
  rulings: 3,
  rulingTasks: 2,
  notPassed: 3,
  writeRefusals: 3,
  categoryFindings: 3,
  taskRounds: 5,
  taskMinutes: 120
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

export type FindingsResult =
  | { readonly status: 'findings'; readonly findings: readonly Finding[]; readonly coverage: FindingsCoverage }
  | {
      readonly status: 'not-enough-data'
      readonly runsKept: number
      readonly minRuns: number
      readonly coverage: FindingsCoverage
    }

const runIdOf = (run: RunSummary): string => (run.runId.known ? run.runId.value : run.traceId)
const figureValue = <T>(figure: Figure<T> | undefined): T | null => (figure?.known ? figure.value : null)
const UNKNOWN = 'unknown'
/** A pause cause no record named, as the summary reads it. */
const UNRECORDED = 'unrecorded'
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
  ['checkJudged', (r) => r.checkJudged?.known === true]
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

function keeps(run: RunSummary, filter: FindingsFilter): boolean {
  if (filter.project !== undefined && !(figureValue(run.projects) ?? []).includes(filter.project)) return false
  if (filter.processVersion !== undefined && figureValue(run.processVersion) !== filter.processVersion) return false
  if (filter.model !== undefined && !run.seats.some((s) => s.models.includes(filter.model as string))) return false
  if (filter.host !== undefined && figureValue(run.hostId) !== filter.host) return false
  if (filter.tranche !== undefined && figureValue(run.workGroup) !== filter.tranche) return false
  if (filter.from !== undefined || filter.to !== undefined) {
    const at = figureValue(run.startedAt)
    if (at === null) return false
    const ms = Date.parse(at)
    if (filter.from !== undefined && ms < Date.parse(filter.from)) return false
    if (filter.to !== undefined && ms > Date.parse(filter.to)) return false
  }
  return true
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
    minutes: all(
      (r) => figureValue(r.totalMs),
      (ms) => sum(ms) / 60000,
      'total time'
    )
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

/** What every finding of one result is judged among. */
type Kept = { readonly runs: readonly RunSummary[]; readonly tasks: number }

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
    }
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
      chains[at] = { ...chain, verifiedCause: entry.verifiedCause ?? chain.verifiedCause }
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

function severeRuns(all: Kept): Finding[] {
  const out: Finding[] = []
  for (const run of all.runs) {
    // A finding that stays open is counted once in each round, so this is not a number of different findings.
    const blockingSecurity = run.roundSummaries.reduce(
      (n, r) => n + (figureValue(r.findings)?.bySeat.security?.blocking ?? 0),
      0
    )
    const parts = [
      run.reverts > 0 ? `${run.reverts} revert(s)` : null,
      run.incidents > 0 ? `${run.incidents} incident(s)` : null,
      blockingSecurity > 0 ? `${blockingSecurity} blocking security finding(s) in its rounds` : null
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
  return out
}

const KIND_ORDER: readonly FindingKind[] = [
  'severe-run',
  'check-refusal',
  'pause',
  'ruling',
  'check-not-passing',
  'write-refusal',
  'finding-category',
  'task-over-threshold'
]

/** Severe runs first, then findings that hit a task, then findings with no task, then single slow tasks. */
const WITH_TASKS = 1
function tierOf(finding: Finding): number {
  if (finding.kind === 'severe-run') return 0
  if (finding.kind === 'task-over-threshold') return 3
  return finding.tasks.length > 0 ? WITH_TASKS : 2
}

function byOrder(a: Finding, b: Finding): number {
  const tier = tierOf(a) - tierOf(b)
  if (tier !== 0) return tier
  // Every finding of one result keeps the same tasks, so more tasks hit is a larger share of them.
  if (tierOf(a) === WITH_TASKS && a.tasks.length !== b.tasks.length) return b.tasks.length - a.tasks.length
  const kind = KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind)
  if (kind !== 0) return kind
  return a.key < b.key ? -1 : a.key > b.key ? 1 : 0
}

/**
 * The findings over `summaries` kept by `filter`. The same summaries, filter and thresholds always return the same
 * findings in the same order: severe runs, then the share of the kept tasks hit, then kind and key.
 */
export function computeFindings(
  summaries: readonly RunSummary[],
  filter: FindingsFilter = {},
  thresholds: FindingsThresholds = DEFAULT_THRESHOLDS
): FindingsResult {
  const kept = summaries.filter((run) => keeps(run, filter))
  const coverage = coverageOf(summaries.length, kept)
  if (kept.length < thresholds.minRuns) {
    return { status: 'not-enough-data', runsKept: kept.length, minRuns: thresholds.minRuns, coverage }
  }
  const { runs, names } = joinNames(kept)
  const all: Kept = { runs, tasks: tasksOf(runs).tasks.length }
  const findings = [
    ...severeRuns(all),
    ...specs(thresholds).flatMap((spec) => keyedFindings(all, spec, names)),
    ...overThreshold(all, thresholds)
  ].sort(byOrder)
  return { status: 'findings', findings, coverage }
}
