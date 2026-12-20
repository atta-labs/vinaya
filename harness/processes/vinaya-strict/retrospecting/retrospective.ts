// The tranche retrospective, counted from the Log. Pure: it takes a tranche's
// merged task pull requests (each with the number of the task Issue it closes)
// and the run summaries the statistics layer collected, and returns the
// figures and the lines that state them. No I/O, no clock, no forge: the
// caller collects and passes the summaries in. A figure the summaries do not
// hold reads `unknown` with its reason, never zero.

import type { Figure, RunSummary } from '@harness/kernel/telemetry/statistics/summary'

/** A figure the Log holds, or unknown with the reason it does not. */
export type Counted<T> =
  | { readonly known: true; readonly value: T }
  | { readonly known: false; readonly reason: string }

const known = <T>(value: T): Counted<T> => ({ known: true, value })
const unknown = <T = never>(reason: string): Counted<T> => ({ known: false, reason })

/** One merged task pull request and the task Issue it closes (`null` when its body names none). */
export type RetrospectiveTaskPr = { readonly number: number; readonly issue: number | null }

/** What the Log could be read for: `readable: false` carries no summaries, and every figure reads unknown. */
export type RetrospectiveLog = { readonly readable: boolean; readonly summaries: readonly RunSummary[] }

export type RetrospectiveInput = {
  readonly slug: string
  readonly taskPrs: readonly RetrospectiveTaskPr[]
  readonly log: RetrospectiveLog
}

export type TaskRounds = {
  readonly pr: number
  readonly issue: number | null
  /** Runs whose work reference is the task's Issue number. */
  readonly runs: number
  readonly rounds: Counted<number>
}

export type RefusalRate = {
  readonly refused: number
  readonly judged: number
  /** Refused over judged; unknown when the check judged nothing. */
  readonly rate: Counted<number>
}

export type Coverage = {
  readonly tasks: number
  readonly tasksWithRuns: number
  /** Runs of the tranche. */
  readonly runs: number
  readonly runsWithRounds: number
  readonly runsWithPauses: number
  readonly runsWithRulings: number
  readonly runsWithRefusals: number
  readonly runsWithChecks: number
  readonly runsWithTimes: number
}

export type Retrospective = {
  readonly slug: string
  readonly perTask: readonly TaskRounds[]
  /** Counts keyed `<why> / <cause>`. */
  readonly pauses: Counted<Readonly<Record<string, number>>>
  /** Counts keyed by ruling kind. */
  readonly resumes: Counted<Readonly<Record<string, number>>>
  /** Per check name. */
  readonly refusals: Counted<Readonly<Record<string, RefusalRate>>>
  /** Per check name, the runs of the check that did not pass. */
  readonly notPassed: Counted<Readonly<Record<string, number>>>
  /** First run's start to last run's end. */
  readonly elapsedMs: Counted<number>
  readonly coverage: Coverage
}

const NO_LOG = 'no Log was readable'
const NO_RUNS = 'the Log holds no run of this tranche'

function bump(counts: Record<string, number>, key: string, by = 1): void {
  counts[key] = (counts[key] ?? 0) + by
}

function sorted<T>(counts: Record<string, T>): Record<string, T> {
  return Object.fromEntries(Object.entries(counts).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
}

function timeOf(figure: Figure<string> | undefined): number | null {
  if (figure === undefined || !figure.known) return null
  const ms = Date.parse(figure.value)
  return Number.isFinite(ms) ? ms : null
}

/** The figures of one tranche, counted from its run summaries. */
export function retrospectiveOf(input: RetrospectiveInput): Retrospective {
  const { slug, taskPrs, log } = input
  const issues = new Set<string>()
  for (const pr of taskPrs) if (pr.issue !== null) issues.add(String(pr.issue))
  const runWorkRef = (run: RunSummary): string | null => (run.workRef.known ? run.workRef.value : null)
  const runs: readonly RunSummary[] = log.readable
    ? log.summaries.filter((run) => {
        const ref = runWorkRef(run)
        if (ref !== null && issues.has(ref)) return true
        return run.workGroup?.known === true && run.workGroup.value === slug
      })
    : []

  const perTask: TaskRounds[] = taskPrs.map((pr) => {
    if (!log.readable) return { pr: pr.number, issue: pr.issue, runs: 0, rounds: unknown(NO_LOG) }
    if (pr.issue === null)
      return { pr: pr.number, issue: null, runs: 0, rounds: unknown('the pull request names no task Issue') }
    const own = runs.filter((run) => runWorkRef(run) === String(pr.issue))
    if (own.length === 0)
      return { pr: pr.number, issue: pr.issue, runs: 0, rounds: unknown('no run summary has this task as its work') }
    let total = 0
    let counted = 0
    for (const run of own) {
      if (run.rounds.known) {
        total += run.rounds.value
        counted += 1
      }
    }
    return {
      pr: pr.number,
      issue: pr.issue,
      runs: own.length,
      rounds: counted === 0 ? unknown('no run of this task recorded its rounds') : known(total)
    }
  })

  const pauseCounts: Record<string, number> = {}
  const rulingCounts: Record<string, number> = {}
  const refusalTotals: Record<string, { refused: number; judged: number }> = {}
  const notPassedCounts: Record<string, number> = {}
  let firstStart: number | null = null
  let lastEnd: number | null = null
  const coverage = {
    runsWithRounds: 0,
    runsWithPauses: 0,
    runsWithRulings: 0,
    runsWithRefusals: 0,
    runsWithChecks: 0,
    runsWithTimes: 0
  }

  for (const run of runs) {
    if (run.rounds.known) coverage.runsWithRounds += 1
    if (run.pauseEntries?.known === true) {
      coverage.runsWithPauses += 1
      for (const entry of run.pauseEntries.value) bump(pauseCounts, `${entry.why} / ${entry.cause}`)
    }
    if (run.rulingKinds?.known === true) {
      coverage.runsWithRulings += 1
      for (const kind of run.rulingKinds.value) bump(rulingCounts, kind)
    }
    if (run.checkJudged?.known === true) {
      coverage.runsWithRefusals += 1
      for (const [name, judged] of Object.entries(run.checkJudged.value)) {
        if (!judged.toolCalls.known || !judged.toolRefused.known) continue
        const entry = refusalTotals[name] ?? { refused: 0, judged: 0 }
        entry.refused += judged.toolRefused.value
        entry.judged += judged.toolCalls.value
        refusalTotals[name] = entry
      }
    }
    if (run.checks.known) {
      coverage.runsWithChecks += 1
      for (const entry of run.notPassed) bump(notPassedCounts, entry.name)
    }
    const start = timeOf(run.startedAt)
    const end = timeOf(run.endedAt)
    if (start !== null && end !== null) {
      coverage.runsWithTimes += 1
      firstStart = firstStart === null ? start : Math.min(firstStart, start)
      lastEnd = lastEnd === null ? end : Math.max(lastEnd, end)
    }
  }

  const reasonFor = (what: string): string => (!log.readable ? NO_LOG : runs.length === 0 ? NO_RUNS : what)
  const counts = (
    evidence: number,
    values: Record<string, number>,
    what: string
  ): Counted<Readonly<Record<string, number>>> => (evidence === 0 ? unknown(reasonFor(what)) : known(sorted(values)))

  const refusals: Counted<Readonly<Record<string, RefusalRate>>> =
    coverage.runsWithRefusals === 0
      ? unknown(reasonFor('no run recorded what its checks judged'))
      : known(
          sorted(
            Object.fromEntries(
              Object.entries(refusalTotals).map(([name, { refused, judged }]) => [
                name,
                {
                  refused,
                  judged,
                  rate: judged === 0 ? unknown<number>('the check judged nothing') : known(refused / judged)
                }
              ])
            )
          )
        )

  return {
    slug,
    perTask,
    pauses: counts(coverage.runsWithPauses, pauseCounts, 'no run recorded a pause'),
    resumes: counts(coverage.runsWithRulings, rulingCounts, 'no run recorded a resume by a ruling'),
    refusals,
    notPassed: counts(coverage.runsWithChecks, notPassedCounts, 'no run recorded its checks'),
    elapsedMs:
      firstStart === null || lastEnd === null
        ? unknown(reasonFor('no run recorded both its start and its end'))
        : known(Math.max(0, lastEnd - firstStart)),
    coverage: {
      tasks: taskPrs.length,
      tasksWithRuns: perTask.filter((task) => task.runs > 0).length,
      runs: runs.length,
      ...coverage
    }
  }
}

const noneOr = (parts: string[]): string => (parts.length === 0 ? 'none' : parts.join(', '))

function countsText(figure: Counted<Readonly<Record<string, number>>>): string {
  if (!figure.known) return `unknown (${figure.reason})`
  return noneOr(Object.entries(figure.value).map(([key, count]) => `${key} ${count}`))
}

function durationText(ms: number): string {
  const minutes = Math.round(ms / 60_000)
  if (minutes < 60) return `${minutes} min`
  return `${Math.floor(minutes / 60)} h ${minutes % 60} min`
}

/** The lines of the section for the figures, without its heading, Tasks line or Merged PRs line. */
export function retrospectiveLines(retro: Retrospective): string[] {
  const rounds = noneOr(
    retro.perTask.map((task) => `#${task.pr} (${task.rounds.known ? task.rounds.value : 'unknown'})`)
  )
  const reasons = [...new Set(retro.perTask.flatMap((task) => (task.rounds.known ? [] : [task.rounds.reason])))]
  const refusals = !retro.refusals.known
    ? `unknown (${retro.refusals.reason})`
    : noneOr(
        Object.entries(retro.refusals.value).map(([name, entry]) =>
          entry.rate.known
            ? `${name} ${entry.refused}/${entry.judged} (${Math.round(entry.rate.value * 100)}%)`
            : `${name} unknown (${entry.rate.reason})`
        )
      )
  const elapsed = retro.elapsedMs.known ? durationText(retro.elapsedMs.value) : `unknown (${retro.elapsedMs.reason})`
  const c = retro.coverage
  return [
    `- Rounds per task: ${rounds}${reasons.length > 0 ? ` — unknown: ${reasons.join('; ')}` : ''}`,
    `- Pauses by why and cause: ${countsText(retro.pauses)}`,
    `- Resumes by ruling kind: ${countsText(retro.resumes)}`,
    `- Refusal rate per check (refused over judged): ${refusals}`,
    `- Checks not passed: ${countsText(retro.notPassed)}`,
    `- Time from first run start to last run end: ${elapsed}`,
    `- Coverage: ${c.tasksWithRuns} of ${c.tasks} tasks have a run summary; ${c.runs} runs; evidence per run — ` +
      `rounds ${c.runsWithRounds}, pauses ${c.runsWithPauses}, rulings ${c.runsWithRulings}, ` +
      `check judgements ${c.runsWithRefusals}, checks ${c.runsWithChecks}, times ${c.runsWithTimes}`
  ]
}
