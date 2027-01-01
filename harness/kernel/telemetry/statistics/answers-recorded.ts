/**
 * The questions every recorded fact already answers, over run summaries
 * (`harness/kernel/telemetry/statistics.md`, "The questions"): Questions 1, 3,
 * 4 and 10, the confidence comparison and what the Advisor was asked and answered. Each is a pure function over a list
 * of `RunSummary`: no I/O and no clock. A run that has not finished, or that
 * names no work reference, is counted in the coverage and in no figure. A
 * figure the summaries do not hold reads unknown with a reason, never zero,
 * and each figure names the run ids it was built from.
 */

import {
  type AdviceQuestion,
  type AdviceSession,
  type Figure,
  known,
  type RunSummary,
  type SeatSummary,
  type TimeTotal,
  unknown
} from './summary'

/** A run's id, or its trace id when the run recorded no id: the key a reader opens a run by. */
export function runKeyOf(run: RunSummary): string {
  return run.runId.known ? run.runId.value : run.traceId
}

export type UnknownFigure = { readonly figure: string; readonly reason: string }

export type Coverage = {
  /** Every summary the answer was given. */
  readonly runsRead: number
  /** Runs counted into the figures: finished, and naming a work reference. */
  readonly runsUsed: number
  /** Runs left out because the run span has not ended. */
  readonly unfinishedLeftOut: number
  /** Finished runs left out because they name no work reference. */
  readonly noWorkRefLeftOut: number
  /** Each figure the answer could not compute, with the reason. */
  readonly unknowns: readonly UnknownFigure[]
}

export type UsedRun = { readonly run: RunSummary; readonly key: string; readonly workRef: string }

export function partition(summaries: readonly RunSummary[]): {
  used: UsedRun[]
  unfinished: number
  noWorkRef: number
} {
  const used: UsedRun[] = []
  let unfinished = 0
  let noWorkRef = 0
  for (const run of summaries) {
    if (!run.finished) unfinished += 1
    else if (!run.workRef.known) noWorkRef += 1
    else used.push({ run, key: runKeyOf(run), workRef: run.workRef.value })
  }
  return { used, unfinished, noWorkRef }
}

export function coverageOf(
  summaries: readonly RunSummary[],
  parts: ReturnType<typeof partition>,
  unknowns: readonly UnknownFigure[]
): Coverage {
  return {
    runsRead: summaries.length,
    runsUsed: parts.used.length,
    unfinishedLeftOut: parts.unfinished,
    noWorkRefLeftOut: parts.noWorkRef,
    unknowns
  }
}

export const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)
const byNumber = (a: number, b: number): number => a - b
export const sortedKeys = (keys: Iterable<string>): string[] => [...keys].sort(byText)

/** A count and the runs it counts. */
export type Counted = { readonly count: number; readonly runIds: readonly string[] }
export const counted = (keys: readonly string[]): Counted => ({ count: keys.length, runIds: sortedKeys(keys) })

/** How many runs went green in a given round. */
export type RoundCount = { readonly round: number; readonly runs: number; readonly runIds: readonly string[] }

/** A list of figures that read in ascending order, with the runs they came from. */
export type Samples = { readonly values: Figure<readonly number[]>; readonly runIds: readonly string[] }

const GREEN_RULE = 'approved'
export const ESCALATED_RULE = 'escalated'
/**
 * Whether a run went green: its last stop rule is the approved one, or its own records say its pull request merged.
 * A merged run may hold no time to green or no rounds: the answers that use them report those unknown.
 */
export const isGreen = (run: RunSummary): boolean =>
  (run.stopRule.known && run.stopRule.value === GREEN_RULE) ||
  (run.pullRequestState.known && run.pullRequestState.value === 'merged')

function samplesOf(
  entries: readonly { key: string; value: Figure<number> }[],
  what: string,
  figure: string,
  unknowns: UnknownFigure[]
): Samples {
  const withValue = entries.flatMap((e) => (e.value.known ? [{ key: e.key, value: e.value.value }] : []))
  for (const e of entries)
    if (!e.value.known) unknowns.push({ figure: `${figure}, run ${e.key}`, reason: e.value.reason })
  if (withValue.length === 0)
    return {
      values: unknown(entries.length === 0 ? `no run ${what}` : `no run recorded ${what}`),
      runIds: []
    }
  return {
    values: known(withValue.map((v) => v.value).sort(byNumber)),
    runIds: sortedKeys(withValue.map((v) => v.key))
  }
}

export function roundCounts(
  entries: readonly { key: string; round: Figure<number> }[],
  figure: string,
  unknowns: UnknownFigure[]
): RoundCount[] {
  const rounds = new Map<number, string[]>()
  for (const e of entries) {
    if (!e.round.known) {
      unknowns.push({ figure: `${figure}, run ${e.key}`, reason: e.round.reason })
      continue
    }
    rounds.set(e.round.value, [...(rounds.get(e.round.value) ?? []), e.key])
  }
  return [...rounds.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([round, keys]) => ({ round, runs: keys.length, runIds: sortedKeys(keys) }))
}

/** The round a run went green in: its recorded round count, which is the round it ended on. */
export const greenRoundOf = (run: RunSummary): Figure<number> => run.rounds

// ---------------------------------------------------------------------------
// Question 1 — does a cheaper model finish?

export type ModelCompletion = {
  /** A model value exactly as a seat recorded it. */
  readonly model: string
  readonly started: Counted
  /** Runs whose stop rule is `approved` or whose pull request merged. */
  readonly green: Counted
  /** Runs that started at least one pause; a run can be paused and green. */
  readonly paused: Counted
  /** Runs whose stop rule is `escalated`. */
  readonly escalated: Counted
  /** The round each green run went green in, counted, ascending by round. */
  readonly roundsToGreen: readonly RoundCount[]
  /** Each green run's time to green, ascending. */
  readonly timeToGreenMs: Samples
}

export type CompletionAnswer = {
  /** Ascending by model value. */
  readonly models: readonly ModelCompletion[]
  readonly coverage: Coverage
}

/** Question 1: how runs ended, by each model a run's seats name. */
export function completionByModel(summaries: readonly RunSummary[]): CompletionAnswer {
  const parts = partition(summaries)
  const unknowns: UnknownFigure[] = []
  const perModel = new Map<string, UsedRun[]>()
  for (const entry of parts.used) {
    const models = new Set(entry.run.seats.flatMap((s) => s.models))
    if (models.size === 0) {
      unknowns.push({ figure: `run ${entry.key}`, reason: 'no seat of the run names a model' })
      continue
    }
    for (const model of models) perModel.set(model, [...(perModel.get(model) ?? []), entry])
  }
  const models = sortedKeys(perModel.keys()).map((model): ModelCompletion => {
    const runs = perModel.get(model) as UsedRun[]
    const greens = runs.filter((r) => isGreen(r.run))
    return {
      model,
      started: counted(runs.map((r) => r.key)),
      green: counted(greens.map((r) => r.key)),
      paused: counted(runs.filter((r) => r.run.pauses > 0).map((r) => r.key)),
      escalated: counted(
        runs.filter((r) => r.run.stopRule.known && r.run.stopRule.value === ESCALATED_RULE).map((r) => r.key)
      ),
      roundsToGreen: roundCounts(
        greens.map((r) => ({ key: r.key, round: greenRoundOf(r.run) })),
        `${model}.roundsToGreen`,
        unknowns
      ),
      timeToGreenMs: samplesOf(
        greens.map((r) => ({ key: r.key, value: r.run.timeToGreenMs })),
        'went green',
        `${model}.timeToGreenMs`,
        unknowns
      )
    }
  })
  return { models, coverage: coverageOf(summaries, parts, unknowns) }
}

// ---------------------------------------------------------------------------
// Question 3 — what does a unit of work cost?

export type UnknownReason = {
  readonly reason: string
  /** How many runs' seats recorded the reason: a count of runs, not of agent spans, since a summary keeps each seat's reasons distinct. */
  readonly count: number
}

export type SeatCost = {
  readonly seat: string
  readonly runIds: readonly string[]
  /** Models the seat's runs named, as recorded, distinct. */
  readonly models: readonly string[]
  /**
   * Known only when every run's seat counted every agent span's usage, but for agent spans a usage limit cut off:
   * those never reported their tokens, are left out of the sum and are counted in `usageLimitedSpans` beside it.
   */
  readonly inputTokens: Figure<number>
  readonly outputTokens: Figure<number>
  readonly cacheReadTokens: Figure<number>
  /** Agent spans over the seat's runs cut off by a usage limit, whose tokens were never reported (never read as zero). */
  readonly usageLimitedSpans: number
  /** Known only where every agent span of every run reported a cost. */
  readonly cost: Figure<number>
  readonly costKinds: readonly string[]
  /** Agent spans with no cost, over the seat's runs. */
  readonly unknownCostSpans: number
  /** Each reason a cost was unknown, counted; empty when the cost is known. */
  readonly unknownCostReasons: readonly UnknownReason[]
}

export type UnitCost = {
  readonly workRef: string
  readonly runIds: readonly string[]
  /** Ascending by seat. */
  readonly seats: readonly SeatCost[]
}

export type UsageAnswer = {
  /** Ascending by work reference. */
  readonly units: readonly UnitCost[]
  readonly coverage: Coverage
}

type SeatRun = { readonly key: string; readonly seat: SeatSummary }

function sumFigure(
  items: readonly SeatRun[],
  pick: (seat: SeatSummary) => Figure<number>,
  complete: (seat: SeatSummary) => boolean,
  what: string,
  figure: string,
  unknowns: UnknownFigure[]
): Figure<number> {
  const missing = items.filter((i) => !pick(i.seat).known || !complete(i.seat))
  if (missing.length > 0) {
    const reason = `${missing.length} of ${items.length} runs record no complete ${what}`
    unknowns.push({ figure, reason })
    return unknown(reason)
  }
  return known(items.reduce((sum, i) => sum + (pick(i.seat) as { value: number }).value, 0))
}

function unknownReasonsOf(items: readonly SeatRun[]): UnknownReason[] {
  const counts = new Map<string, number>()
  for (const { seat } of items) {
    if (seat.cost.known && seat.unknownCostSpans === 0) continue
    const reasons =
      seat.unknownReasons.length > 0 ? seat.unknownReasons : [seat.cost.known ? 'no cost recorded' : seat.cost.reason]
    for (const reason of reasons) counts.set(reason, (counts.get(reason) ?? 0) + 1)
  }
  return sortedKeys(counts.keys()).map((reason) => ({ reason, count: counts.get(reason) as number }))
}

/** Question 3: tokens and cost, by work reference and seat. */
export function usageByUnitAndSeat(summaries: readonly RunSummary[]): UsageAnswer {
  const parts = partition(summaries)
  const unknowns: UnknownFigure[] = []
  const perUnit = new Map<string, UsedRun[]>()
  for (const entry of parts.used) perUnit.set(entry.workRef, [...(perUnit.get(entry.workRef) ?? []), entry])

  const units = sortedKeys(perUnit.keys()).map((workRef): UnitCost => {
    const runs = perUnit.get(workRef) as UsedRun[]
    const perSeat = new Map<string, SeatRun[]>()
    for (const { run, key } of runs)
      for (const seat of run.seats) perSeat.set(seat.seat, [...(perSeat.get(seat.seat) ?? []), { key, seat }])
    const seats = sortedKeys(perSeat.keys()).map((name): SeatCost => {
      const items = perSeat.get(name) as SeatRun[]
      const at = `unit ${workRef} seat ${name}`
      const tokens = (pick: (s: SeatSummary) => Figure<number>, what: string): Figure<number> =>
        sumFigure(items, pick, (s) => s.unknownUsageSpans === 0, what, `${at}.${what}`, unknowns)
      const cost = sumFigure(
        items,
        (s) => s.cost,
        (s) => s.unknownCostSpans === 0,
        'cost',
        `${at}.cost`,
        unknowns
      )
      return {
        seat: name,
        runIds: sortedKeys(items.map((i) => i.key)),
        models: sortedKeys(new Set(items.flatMap((i) => i.seat.models))),
        inputTokens: tokens((s) => s.inputTokens, 'input tokens'),
        outputTokens: tokens((s) => s.outputTokens, 'output tokens'),
        cacheReadTokens: tokens((s) => s.cacheReadTokens, 'cache-read tokens'),
        usageLimitedSpans: items.reduce((sum, i) => sum + (i.seat.usageLimitedSpans ?? 0), 0),
        cost,
        costKinds: sortedKeys(new Set(items.flatMap((i) => i.seat.costKinds))),
        unknownCostSpans: items.reduce((sum, i) => sum + i.seat.unknownCostSpans, 0),
        unknownCostReasons: cost.known ? [] : unknownReasonsOf(items)
      }
    })
    return { workRef, runIds: sortedKeys(runs.map((r) => r.key)), seats }
  })
  return { units, coverage: coverageOf(summaries, parts, unknowns) }
}

// ---------------------------------------------------------------------------
// Question 4 — where does the time go?

/** Time over spans: each span's length added together, the spans counted and the spans never ended. */
export type TimeSum = { readonly summedMs: number; readonly intervals: number; readonly unfinished: number }

export type KeyedTime = { readonly key: string } & TimeSum

export type RunTime = {
  readonly runId: string
  readonly workRef: string
  /** Each seat's agent spans added together; overlapping seats count each time. Ascending by seat. */
  readonly agentTimeMs: readonly { readonly seat: string; readonly timeMs: Figure<number> }[]
  /** The clock time while any seat's agent span was open; overlap counted once. */
  readonly agentClockMs: Figure<number>
  /** Check spans added together, with the time per place they ran. */
  readonly checkTime: Figure<TimeSum & { readonly byPlace: readonly KeyedTime[] }>
  /** Each phase's time, ascending by phase name. */
  readonly phaseTime: Figure<readonly KeyedTime[]>
  readonly waitedMs: Figure<number>
  readonly totalMs: Figure<number>
}

export type TimeAnswer = {
  /** Ascending by work reference, then run id. */
  readonly runs: readonly RunTime[]
  readonly coverage: Coverage
}

function sumOf(totals: readonly TimeTotal[]): TimeSum {
  return {
    summedMs: totals.reduce((s, t) => s + t.summedMs, 0),
    intervals: totals.reduce((s, t) => s + t.intervals, 0),
    unfinished: totals.reduce((s, t) => s + t.unfinished, 0)
  }
}

function keyed(totals: Readonly<Record<string, TimeTotal>>): KeyedTime[] {
  return sortedKeys(Object.keys(totals)).map((key) => ({ key, ...(totals[key] as TimeTotal) }))
}

/** Question 4: agent, check, phase and waiting time of each run. */
export function timeByRun(summaries: readonly RunSummary[]): TimeAnswer {
  const parts = partition(summaries)
  const unknowns: UnknownFigure[] = []
  const note = (key: string, figure: string, value: Figure<unknown>): void => {
    if (!value.known) unknowns.push({ figure: `run ${key}.${figure}`, reason: value.reason })
  }
  const runs = [...parts.used]
    .sort((a, b) => byText(a.workRef, b.workRef) || byText(a.key, b.key))
    .map(({ run, key, workRef }): RunTime => {
      const checkTime: RunTime['checkTime'] = run.checkTimeMs.known
        ? known({
            ...sumOf(Object.values(run.checkTimeMs.value)),
            byPlace: keyed(run.checkTimeMs.value)
          })
        : unknown(run.checkTimeMs.reason)
      const phaseTime: RunTime['phaseTime'] = run.phaseTimeMs.known
        ? known(keyed(run.phaseTimeMs.value))
        : unknown(run.phaseTimeMs.reason)
      const agentTimeMs = [...run.seats]
        .sort((a, b) => byText(a.seat, b.seat))
        .map((s) => ({ seat: s.seat, timeMs: s.agentTimeMs }))
      for (const s of agentTimeMs) note(key, `agentTime.${s.seat}`, s.timeMs)
      note(key, 'agentClockMs', run.agentClockMs)
      note(key, 'checkTime', checkTime)
      note(key, 'phaseTime', phaseTime)
      note(key, 'waitedMs', run.waitedMs)
      note(key, 'totalMs', run.totalMs)
      return {
        runId: key,
        workRef,
        agentTimeMs,
        agentClockMs: run.agentClockMs,
        checkTime,
        phaseTime,
        waitedMs: run.waitedMs,
        totalMs: run.totalMs
      }
    })
  return { runs, coverage: coverageOf(summaries, parts, unknowns) }
}

// ---------------------------------------------------------------------------
// Question 10 — what change size converges?

export type ChangeSizeBand = 'at most 3' | '4 to 10' | '11 or more'

const CHANGE_SIZE_BANDS: readonly ChangeSizeBand[] = ['at most 3', '4 to 10', '11 or more']
/** A band of fewer runs than this states its count and no figure. */
export const SIZE_BAND_FLOOR = 5

function bandOf(filesChanged: number): ChangeSizeBand {
  if (filesChanged <= 3) return 'at most 3'
  if (filesChanged <= 10) return '4 to 10'
  return '11 or more'
}

export type SizeBandOutcome =
  | { readonly band: ChangeSizeBand; readonly runs: Counted; readonly sample: 'insufficient' }
  | {
      readonly band: ChangeSizeBand
      readonly runs: Counted
      readonly sample: 'sufficient'
      /** The green round's lines added, ascending, from the runs that recorded them. */
      readonly linesAdded: Samples
      readonly linesRemoved: Samples
      readonly roundsToGreen: readonly RoundCount[]
      readonly timeToGreenMs: Samples
    }

export type ChangeSizeAnswer = {
  /** All three bands, in size order; a thin band states its count, never dropped. */
  readonly bands: readonly SizeBandOutcome[]
  readonly coverage: Coverage
}

type GreenRun = {
  readonly key: string
  readonly run: RunSummary
  readonly filesChanged: number
  readonly round: number
  readonly linesAdded: Figure<number>
  readonly linesRemoved: Figure<number>
}

/** Question 10: green runs banded by the green round's files changed. */
export function changeSizeBands(summaries: readonly RunSummary[]): ChangeSizeAnswer {
  const parts = partition(summaries)
  const unknowns: UnknownFigure[] = []
  const greens: GreenRun[] = []
  for (const { run, key } of parts.used) {
    if (!isGreen(run)) continue
    const round = greenRoundOf(run)
    if (!round.known) {
      unknowns.push({ figure: `run ${key}.greenRound`, reason: round.reason })
      continue
    }
    const summary = run.roundSummaries.find((r) => r.number === round.value)
    if (summary === undefined) {
      unknowns.push({ figure: `run ${key}.filesChanged`, reason: `no round ${round.value} recorded` })
      continue
    }
    if (!summary.filesChanged.known) {
      unknowns.push({ figure: `run ${key}.filesChanged`, reason: summary.filesChanged.reason })
      continue
    }
    greens.push({
      key,
      run,
      filesChanged: summary.filesChanged.value,
      round: round.value,
      linesAdded: summary.linesAdded,
      linesRemoved: summary.linesRemoved
    })
  }

  const bands = CHANGE_SIZE_BANDS.map((band): SizeBandOutcome => {
    const members = greens.filter((g) => bandOf(g.filesChanged) === band)
    const runs = counted(members.map((m) => m.key))
    if (members.length < SIZE_BAND_FLOOR) {
      if (members.length > 0)
        unknowns.push({
          figure: band,
          reason: `only ${members.length} run(s) in this band, fewer than the ${SIZE_BAND_FLOOR}-run floor for a figure`
        })
      return { band, runs, sample: 'insufficient' }
    }
    return {
      band,
      runs,
      sample: 'sufficient',
      linesAdded: samplesOf(
        members.map((m) => ({ key: m.key, value: m.linesAdded })),
        'in the band',
        `${band}.linesAdded`,
        unknowns
      ),
      linesRemoved: samplesOf(
        members.map((m) => ({ key: m.key, value: m.linesRemoved })),
        'in the band',
        `${band}.linesRemoved`,
        unknowns
      ),
      roundsToGreen: roundCounts(
        members.map((m) => ({ key: m.key, round: known(m.round) })),
        `${band}.roundsToGreen`,
        unknowns
      ),
      timeToGreenMs: samplesOf(
        members.map((m) => ({ key: m.key, value: m.run.timeToGreenMs })),
        'in the band',
        `${band}.timeToGreenMs`,
        unknowns
      )
    }
  })
  return { bands, coverage: coverageOf(summaries, parts, unknowns) }
}

// ---------------------------------------------------------------------------
// The confidence comparison — does stated confidence predict review outcome?

/** The first round the extra turn can be asked in; round one never appears. */
const MIN_CONFIDENCE_ROUND = 2
const APPROVE_VERDICT = 'approve'

export type ConfidenceRound = {
  readonly runId: string
  readonly workRef: string
  readonly round: number
  /** The confidence last stated in the round, 0 to 100. */
  readonly confidence: Figure<number>
  /** Whether the extra turn was spent. */
  readonly extraTurnSpent: Figure<boolean>
  /** Whether every seat approved the round. */
  readonly allApproved: Figure<boolean>
}

export type ConfidenceAnswer = {
  /** Ascending by work reference, run id, then round. */
  readonly rounds: readonly ConfidenceRound[]
  readonly coverage: Coverage
}

/** The confidence comparison: stated confidence beside the round's review outcome, from round two on. */
export function confidenceComparison(summaries: readonly RunSummary[]): ConfidenceAnswer {
  const parts = partition(summaries)
  const unknowns: UnknownFigure[] = []
  const rounds: ConfidenceRound[] = []
  for (const { run, key, workRef } of parts.used) {
    for (const r of run.roundSummaries) {
      if (r.number < MIN_CONFIDENCE_ROUND) continue
      let allApproved: Figure<boolean>
      if (!r.verdicts.known) allApproved = unknown(r.verdicts.reason)
      else {
        const verdicts = Object.values(r.verdicts.value)
        allApproved =
          verdicts.length === 0
            ? unknown('the round recorded no seat verdicts')
            : known(verdicts.every((v) => v === APPROVE_VERDICT))
      }
      const at = `run ${key}.round ${r.number}`
      if (!r.confidence.known) unknowns.push({ figure: `${at}.confidence`, reason: r.confidence.reason })
      if (!r.extraTurnSpent.known) unknowns.push({ figure: `${at}.extraTurnSpent`, reason: r.extraTurnSpent.reason })
      if (!allApproved.known) unknowns.push({ figure: `${at}.allApproved`, reason: allApproved.reason })
      rounds.push({
        runId: key,
        workRef,
        round: r.number,
        confidence: r.confidence,
        extraTurnSpent: r.extraTurnSpent,
        allApproved
      })
    }
  }
  rounds.sort((a, b) => byText(a.workRef, b.workRef) || byText(a.runId, b.runId) || a.round - b.round)
  return { rounds, coverage: coverageOf(summaries, parts, unknowns) }
}

// ---------------------------------------------------------------------------
// Does the Advisor help?

/** The outcome, decision, reason, agent or model of a question whose records name none. */
export const ADVICE_UNRECORDED = 'not recorded'

export type AdviceOutcomeCount = { readonly outcome: string } & Counted
export type AdviceReasonCount = { readonly reason: string } & Counted
export type AdviceDecisionCount = { readonly decision: string } & Counted

/** The sessions of one of the two agents on one coding agent and model. */
export type AdviceUse = {
  readonly session: 'advisor' | 'checker'
  readonly agent: string
  readonly model: string
  readonly sessions: number
  readonly runIds: readonly string[]
  /** Added over the sessions that recorded it; unknown when none did. */
  readonly durationMs: Figure<number>
  readonly sessionsWithoutDuration: number
  readonly inputTokens: Figure<number>
  readonly outputTokens: Figure<number>
  readonly cacheReadTokens: Figure<number>
  /** Sessions that lack their input or their output tokens. */
  readonly sessionsWithoutTokens: number
}

/** Every count is of questions; its `runIds` are the runs that hold them, each once. */
export type AdviceQuestions = {
  readonly total: Counted
  readonly asked: Counted
  readonly notAsked: Counted
  /** Shares of the questions not asked. */
  readonly notAskedByReason: readonly AdviceReasonCount[]
  /** Shares of the questions asked. */
  readonly answersOfAsked: readonly AdviceOutcomeCount[]
  /** The questions asked that hold a check, and the checks by outcome as shares of them. */
  readonly checked: Counted
  readonly checksByOutcome: readonly AdviceOutcomeCount[]
  /** Rulings whose check says they hold, and what a person did with them as shares of them. */
  readonly ready: Counted
  readonly readyByDecision: readonly AdviceDecisionCount[]
  readonly readyWithoutDecision: Counted
  readonly use: readonly AdviceUse[]
}

export type AdvisorAnswer = {
  /** Unknown when no run used holds a question: none was recorded, which is not a count of zero. */
  readonly questions: Figure<AdviceQuestions>
  readonly coverage: Coverage
}

export const NO_ADVICE_REASON = 'no question to the Advisor was recorded'

type Asked = { readonly key: string; readonly question: AdviceQuestion }

const tally = (entries: readonly Asked[]): Counted => ({
  count: entries.length,
  runIds: sortedKeys(new Set(entries.map((e) => e.key)))
})

const named = (figure: Figure<string>): string => (figure.known ? figure.value : ADVICE_UNRECORDED)

function groupedBy(entries: readonly Asked[], of: (q: AdviceQuestion) => Figure<string>): [string, Counted][] {
  const groups = new Map<string, Asked[]>()
  for (const entry of entries) {
    const name = named(of(entry.question))
    groups.set(name, [...(groups.get(name) ?? []), entry])
  }
  return sortedKeys(groups.keys()).map((name) => [name, tally(groups.get(name) as Asked[])])
}

function adviceUse(entries: readonly Asked[]): AdviceUse[] {
  return (['advisor', 'checker'] as const).flatMap((session) => {
    const groups = new Map<string, { key: string; of: AdviceSession }[]>()
    for (const { key, question } of entries) {
      const of = question[session]
      if (!of.recorded) continue
      const group = JSON.stringify([named(of.agent), named(of.model)])
      groups.set(group, [...(groups.get(group) ?? []), { key, of }])
    }
    return sortedKeys(groups.keys()).map((group): AdviceUse => {
      const mine = groups.get(group) as { key: string; of: AdviceSession }[]
      const [agent, model] = JSON.parse(group) as [string, string]
      const sum = (pick: (s: AdviceSession) => Figure<number>, what: string): Figure<number> => {
        const values = mine.flatMap(({ of }) => {
          const figure = pick(of)
          return figure.known ? [figure.value] : []
        })
        return values.length === 0 ? unknown(`no ${what} recorded`) : known(values.reduce((a, b) => a + b, 0))
      }
      return {
        session,
        agent,
        model,
        sessions: mine.length,
        runIds: sortedKeys(new Set(mine.map((m) => m.key))),
        durationMs: sum((s) => s.durationMs, 'duration'),
        sessionsWithoutDuration: mine.filter(({ of }) => !of.durationMs.known).length,
        inputTokens: sum((s) => s.inputTokens, 'input tokens'),
        outputTokens: sum((s) => s.outputTokens, 'output tokens'),
        cacheReadTokens: sum((s) => s.cacheReadTokens, 'cache-read tokens'),
        sessionsWithoutTokens: mine.filter(({ of }) => !of.inputTokens.known || !of.outputTokens.known).length
      }
    })
  })
}

/** The figures a session's record lacks, once for each run: what the answer cannot add up. */
function adviceUnknowns(entries: readonly Asked[]): UnknownFigure[] {
  const out = new Map<string, UnknownFigure>()
  for (const { key, question } of entries) {
    for (const [session, name] of [
      ['advisor', 'advisor'],
      ['checker', 'checkingAgent']
    ] as const) {
      const of = question[session]
      if (!of.recorded) continue
      const figures: [string, Figure<unknown>][] = [
        ['Agent', of.agent],
        ['Model', of.model],
        ['Duration', of.durationMs],
        ['InputTokens', of.inputTokens],
        ['OutputTokens', of.outputTokens]
      ]
      for (const [what, figure] of figures) {
        const at = `run ${key}.${name}${what}`
        if (!figure.known) out.set(at, { figure: at, reason: figure.reason })
      }
    }
  }
  return [...out.values()]
}

/** What the records say of each question of a pause: asked or not, what came of it and what it took. */
export function advisorUse(summaries: readonly RunSummary[]): AdvisorAnswer {
  const parts = partition(summaries)
  const entries: Asked[] = parts.used.flatMap(({ run, key }) =>
    (run.advice ?? []).map((question) => ({ key, question }))
  )
  const coverage = coverageOf(summaries, parts, adviceUnknowns(entries))
  if (entries.length === 0) return { questions: unknown(NO_ADVICE_REASON), coverage }

  const asked = entries.filter((e) => e.question.asked)
  const notAsked = entries.filter((e) => !e.question.asked)
  // A question with no check record is in no count of checks.
  const checked = asked.filter((e) => e.question.checker.recorded)
  const ready = asked.filter(
    ({ question: q }) => q.answer.known && q.answer.value === 'ruling' && q.check.known && q.check.value === 'holds'
  )
  return {
    questions: known({
      total: tally(entries),
      asked: tally(asked),
      notAsked: tally(notAsked),
      notAskedByReason: groupedBy(notAsked, (q) => q.notAskedReason).map(([reason, c]) => ({ reason, ...c })),
      answersOfAsked: groupedBy(asked, (q) => q.answer).map(([outcome, c]) => ({ outcome, ...c })),
      checked: tally(checked),
      checksByOutcome: groupedBy(checked, (q) => q.check).map(([outcome, c]) => ({ outcome, ...c })),
      ready: tally(ready),
      readyByDecision: groupedBy(
        ready.filter((e) => e.question.decision.known),
        (q) => q.decision
      ).map(([decision, c]) => ({ decision, ...c })),
      readyWithoutDecision: tally(ready.filter((e) => !e.question.decision.known)),
      use: adviceUse(asked)
    }),
    coverage
  }
}
