/**
 * The questions the Log records only in part, over run summaries
 * (`harness/kernel/telemetry/statistics.md`, "The questions"): Questions 2 and
 * 5 to 9. Each is a pure function over a list of `RunSummary`: no I/O and no
 * clock. Each answers with what the summaries hold, and every figure they do
 * not hold reads unknown with its reason, never zero and never estimated. Each
 * figure names the run ids it was built from, and the coverage is the one the
 * recorded answers state.
 */

import { NO_LABELS_REASON } from '../questions/labels'
import {
  byText,
  ESCALATED_RULE,
  type Coverage,
  coverageOf,
  type Counted,
  counted,
  greenRoundOf,
  isGreen,
  partition,
  type RoundCount,
  roundCounts,
  sortedKeys,
  type UnknownFigure,
  type UsedRun
} from './answers-recorded'
import { type Figure, known, type RunSummary, unknown } from './summary'

/** The stop rules of a loop that ended because a finding was not fixed, or was fixed and came back. */
const REPEAT_RULES = ['same_finding', 'fixed_finding_returned'] as const
const NO_IDENTITIES_REASON = 'no run recorded durable finding identities'
/** Check names that also read the pull request's text, so a changed answer says nothing about the check itself. */
const READS_PULL_REQUEST_TEXT = /^vinaya (checks$|check\b)/i
const UNRECORDED_SEAT = 'unrecorded'

/** A count and the runs it was built from. */
export type RunCount = { readonly count: number; readonly runIds: readonly string[] }

const distinctKeys = (keys: readonly string[]): string[] => sortedKeys(new Set(keys))

// ---------------------------------------------------------------------------
// Question 2 — the strictness of each seat

const SEVERITY_PER_SEAT_REASON = 'the run summary records severity per round, not per seat'

export type FindingTally = { readonly total: number; readonly blocking: number }

export type VerdictFindings = {
  /** The verdict as recorded; `unrecorded` for findings of a seat that gave no verdict in the round. */
  readonly verdict: string
  readonly findings: FindingTally
}

export type SeatStrictness = {
  readonly seat: string
  readonly runIds: readonly string[]
  /** One per seat and round that recorded a verdict. */
  readonly verdictsRead: number
  readonly approved: number
  readonly changesRequested: number
  /** Verdicts that are neither (not reviewed, or any other value), each counted as recorded. */
  readonly otherVerdicts: readonly { readonly verdict: string; readonly count: number }[]
  /** Findings the seat raised, total and blocking, under the verdict it gave in the same round; ascending by verdict. */
  readonly findingsByVerdict: readonly VerdictFindings[]
  /** Findings by severity for this seat: never shared out of the round's counts. */
  readonly findingsBySeverity: Figure<never>
}

export type StrictnessAnswer = {
  /** Ascending by seat. */
  readonly seats: readonly SeatStrictness[]
  /** Findings that name no seat, counted apart; never shared among seats. */
  readonly unknownSeat: { readonly runIds: readonly string[]; readonly findings: FindingTally }
  /** Findings by severity for the whole round, added over the rounds read; unknown when no round recorded severities. */
  readonly roundFindingsBySeverity: Figure<{
    readonly bySeverity: readonly { readonly severity: string; readonly count: number }[]
    readonly runIds: readonly string[]
  }>
  readonly coverage: Coverage
}

type SeatAcc = {
  runs: Set<string>
  verdicts: Map<string, number>
  findings: Map<string, { total: number; blocking: number }>
}

/** Question 2: per seat, the verdicts read and the findings under each verdict. */
export function strictnessBySeat(summaries: readonly RunSummary[]): StrictnessAnswer {
  const parts = partition(summaries)
  const unknowns: UnknownFigure[] = []
  const perSeat = new Map<string, SeatAcc>()
  const accOf = (seat: string): SeatAcc => {
    const acc = perSeat.get(seat) ?? { runs: new Set(), verdicts: new Map(), findings: new Map() }
    perSeat.set(seat, acc)
    return acc
  }
  const noSeat = { total: 0, blocking: 0 }
  const noSeatRuns = new Set<string>()
  const severities = new Map<string, number>()
  const severityRuns = new Set<string>()

  for (const { run, key } of parts.used) {
    for (const round of run.roundSummaries) {
      const at = `run ${key}.round ${round.number}`
      const verdicts = round.verdicts.known ? round.verdicts.value : null
      if (!round.verdicts.known) unknowns.push({ figure: `${at}.verdicts`, reason: round.verdicts.reason })
      if (verdicts !== null)
        for (const seat of Object.keys(verdicts)) {
          const acc = accOf(seat)
          acc.runs.add(key)
          const verdict = verdicts[seat] as string
          acc.verdicts.set(verdict, (acc.verdicts.get(verdict) ?? 0) + 1)
        }
      if (!round.findings.known) {
        unknowns.push({ figure: `${at}.findings`, reason: round.findings.reason })
        continue
      }
      const findings = round.findings.value
      severityRuns.add(key)
      for (const [severity, count] of Object.entries(findings.bySeverity))
        severities.set(severity, (severities.get(severity) ?? 0) + count)
      for (const [seat, found] of Object.entries(findings.bySeat)) {
        if (seat === UNRECORDED_SEAT) {
          noSeat.total += found.total
          noSeat.blocking += found.blocking
          noSeatRuns.add(key)
          continue
        }
        const acc = accOf(seat)
        acc.runs.add(key)
        const verdict = verdicts?.[seat] ?? UNRECORDED_SEAT
        const entry = acc.findings.get(verdict) ?? { total: 0, blocking: 0 }
        entry.total += found.total
        entry.blocking += found.blocking
        acc.findings.set(verdict, entry)
      }
    }
  }

  const seats = sortedKeys(perSeat.keys()).map((seat): SeatStrictness => {
    const acc = perSeat.get(seat) as SeatAcc
    unknowns.push({ figure: `seat ${seat}.findingsBySeverity`, reason: SEVERITY_PER_SEAT_REASON })
    const other = sortedKeys(acc.verdicts.keys()).filter((v) => v !== 'approve' && v !== 'changes_requested')
    return {
      seat,
      runIds: sortedKeys(acc.runs),
      verdictsRead: [...acc.verdicts.values()].reduce((a, b) => a + b, 0),
      approved: acc.verdicts.get('approve') ?? 0,
      changesRequested: acc.verdicts.get('changes_requested') ?? 0,
      otherVerdicts: other.map((verdict) => ({ verdict, count: acc.verdicts.get(verdict) as number })),
      findingsByVerdict: sortedKeys(acc.findings.keys()).map((verdict) => ({
        verdict,
        findings: acc.findings.get(verdict) as FindingTally
      })),
      findingsBySeverity: unknown<never>(SEVERITY_PER_SEAT_REASON)
    }
  })

  const roundFindingsBySeverity: StrictnessAnswer['roundFindingsBySeverity'] =
    severityRuns.size === 0
      ? unknown('no round recorded finding severities')
      : known({
          bySeverity: sortedKeys(severities.keys()).map((severity) => ({
            severity,
            count: severities.get(severity) as number
          })),
          runIds: sortedKeys(severityRuns)
        })
  if (!roundFindingsBySeverity.known)
    unknowns.push({ figure: 'roundFindingsBySeverity', reason: roundFindingsBySeverity.reason })

  return {
    seats,
    unknownSeat: { runIds: sortedKeys(noSeatRuns), findings: noSeat },
    roundFindingsBySeverity,
    coverage: coverageOf(summaries, parts, unknowns)
  }
}

// ---------------------------------------------------------------------------
// Failures per check, shared by Questions 5, 6 and 7

export type CheckFailures = {
  readonly check: string
  /** Not-passed events counted; unknown when a span named the check as failed and no event is there to count. */
  readonly failures: Figure<number>
  readonly byResult: readonly { readonly result: string; readonly count: number }[]
  /** The check versions the events recorded, distinct. */
  readonly versions: readonly string[]
  /** `ci` for a check a run's `ci` span named as failed, `local` for any other; sorted, distinct. A CI check is never listed as local. */
  readonly where: readonly ('ci' | 'local')[]
  readonly runIds: readonly string[]
}

function failuresByCheck(used: readonly UsedRun[], unknowns: UnknownFigure[]): CheckFailures[] {
  const events = new Map<string, { results: Map<string, number>; versions: Set<string>; runs: Set<string> }>()
  const namedOnly = new Map<string, Set<string>>()
  const wheres = new Map<string, Set<'ci' | 'local'>>()
  const place = (run: UsedRun['run'], name: string): void => {
    wheres.set(
      name,
      (wheres.get(name) ?? new Set<'ci' | 'local'>()).add((run.ciFailedNames ?? []).includes(name) ? 'ci' : 'local')
    )
  }
  for (const { run, key } of used) {
    for (const event of run.notPassed) {
      place(run, event.name)
      const entry = events.get(event.name) ?? { results: new Map(), versions: new Set(), runs: new Set() }
      entry.results.set(event.result, (entry.results.get(event.result) ?? 0) + 1)
      if (event.version !== null) entry.versions.add(event.version)
      entry.runs.add(key)
      events.set(event.name, entry)
    }
    if (run.failedNames.known)
      for (const name of run.failedNames.value) {
        place(run, name)
        if (run.notPassed.some((n) => n.name === name)) continue
        namedOnly.set(name, (namedOnly.get(name) ?? new Set()).add(key))
      }
  }
  return sortedKeys(new Set([...events.keys(), ...namedOnly.keys()])).map((check): CheckFailures => {
    const entry = events.get(check)
    const named = namedOnly.get(check)
    if (entry === undefined) {
      const reason = 'a check span names the check as failed and no not-passed event is there to count'
      unknowns.push({ figure: `check ${check}.failures`, reason })
      return {
        check,
        failures: unknown(reason),
        byResult: [],
        versions: [],
        where: sortedKeys(wheres.get(check) ?? new Set()) as ('ci' | 'local')[],
        runIds: sortedKeys(named as Set<string>)
      }
    }
    return {
      check,
      failures: known([...entry.results.values()].reduce((a, b) => a + b, 0)),
      byResult: sortedKeys(entry.results.keys()).map((result) => ({
        result,
        count: entry.results.get(result) as number
      })),
      versions: sortedKeys(entry.versions),
      where: sortedKeys(wheres.get(check) ?? new Set()) as ('ci' | 'local')[],
      runIds: sortedKeys(new Set([...entry.runs, ...(named ?? [])]))
    }
  })
}

const checksRecorded = (run: RunSummary): boolean => run.checks.known || run.failedNames.known

// ---------------------------------------------------------------------------
// Question 5 — does the product catch anything?

const EMPTY_LISTS_REASON = 'no findings comparison lists one, and a run of an older version could not list any'
const NO_ESCAPE_REASON = 'nothing in the harness records a revert or an incident yet'

export type CatchesAnswer = {
  /** Check failures counted by not-passed result; unknown when no run recorded checks. */
  readonly checkFailures: Figure<{
    readonly total: number
    readonly byResult: readonly { readonly result: string; readonly count: number }[]
    readonly runIds: readonly string[]
  }>
  /** The resolved ids the findings comparisons list, counted. */
  readonly findingsResolved: Figure<RunCount>
  /** Revert and incident events the runs recorded, counted. */
  readonly escapes: Figure<{ readonly reverts: number; readonly incidents: number; readonly runIds: readonly string[] }>
  readonly coverage: Coverage
}

/** Question 5: the catches the runs recorded, and the escapes they name. */
export function catchesAndEscapes(summaries: readonly RunSummary[]): CatchesAnswer {
  const parts = partition(summaries)
  const unknowns: UnknownFigure[] = []

  const withChecks = parts.used.filter((u) => checksRecorded(u.run))
  const results = new Map<string, number>()
  for (const { run } of withChecks)
    for (const event of run.notPassed) results.set(event.result, (results.get(event.result) ?? 0) + 1)
  const checkFailures: CatchesAnswer['checkFailures'] =
    withChecks.length === 0
      ? unknown('no run recorded a checks span or a not-passed event')
      : known({
          total: [...results.values()].reduce((a, b) => a + b, 0),
          byResult: sortedKeys(results.keys()).map((result) => ({ result, count: results.get(result) as number })),
          runIds: sortedKeys(withChecks.map((u) => u.key))
        })
  if (!checkFailures.known) unknowns.push({ figure: 'checkFailures', reason: checkFailures.reason })

  let resolved = 0
  const resolvedRuns: string[] = []
  for (const { run, key } of parts.used) {
    let mine = 0
    for (const round of run.roundSummaries) if (round.comparison.known) mine += round.comparison.value.resolved.length
    if (mine > 0) {
      resolved += mine
      resolvedRuns.push(key)
    }
  }
  const findingsResolved: CatchesAnswer['findingsResolved'] =
    resolved === 0 ? unknown(EMPTY_LISTS_REASON) : known({ count: resolved, runIds: sortedKeys(resolvedRuns) })
  if (!findingsResolved.known) unknowns.push({ figure: 'findingsResolved', reason: findingsResolved.reason })

  const reverts = parts.used.reduce((sum, u) => sum + u.run.reverts, 0)
  const incidents = parts.used.reduce((sum, u) => sum + u.run.incidents, 0)
  const escapes: CatchesAnswer['escapes'] =
    reverts + incidents === 0
      ? unknown(NO_ESCAPE_REASON)
      : known({
          reverts,
          incidents,
          runIds: sortedKeys(parts.used.filter((u) => u.run.reverts + u.run.incidents > 0).map((u) => u.key))
        })
  if (!escapes.known) unknowns.push({ figure: 'escapes', reason: escapes.reason })

  return { checkFailures, findingsResolved, escapes, coverage: coverageOf(summaries, parts, unknowns) }
}

// ---------------------------------------------------------------------------
// Question 6 — which check catches most?

const NO_CORRECTION_REASON = "a check's pass is not recorded"

export type CheckTotal = { readonly value: Figure<number>; readonly runIds: readonly string[] }

export type ChecksAnswer = {
  /** Descending by failures where known, then ascending by check name. */
  readonly checks: readonly CheckFailures[]
  /** Added over the runs whose checks span carried the figure; unknown when none did. */
  readonly ran: CheckTotal
  readonly passed: CheckTotal
  readonly skipped: CheckTotal
  readonly correctionTimeMs: Figure<never>
  readonly falseRejections: Figure<never>
  readonly coverage: Coverage
}

function totalOf(
  used: readonly UsedRun[],
  pick: (checks: { ran: Figure<number>; passed: Figure<number>; skipped: Figure<number> }) => Figure<number>,
  figure: string,
  unknowns: UnknownFigure[]
): CheckTotal {
  let sum = 0
  const from: string[] = []
  const reasons = new Set<string>()
  for (const { run, key } of used) {
    const checks = run.checks
    const value = checks.known ? pick(checks.value) : checks
    if (value.known) {
      sum += value.value
      from.push(key)
    } else reasons.add(value.reason)
  }
  if (from.length === 0) {
    const reason = used.length === 0 ? 'no run was read' : `no run recorded it: ${[...reasons].sort().join('; ')}`
    unknowns.push({ figure, reason })
    return { value: unknown(reason), runIds: [] }
  }
  const missing = used.length - from.length
  if (missing > 0) unknowns.push({ figure: `${figure}, ${missing} run(s)`, reason: [...reasons].sort().join('; ') })
  return { value: known(sum), runIds: sortedKeys(from) }
}

/** Question 6: failures per check name, and the ran, passed and skipped totals. */
export function checkOutcomes(summaries: readonly RunSummary[]): ChecksAnswer {
  const parts = partition(summaries)
  const unknowns: UnknownFigure[] = []
  const checks = failuresByCheck(parts.used, unknowns).sort(
    (a, b) =>
      (b.failures.known ? b.failures.value : -1) - (a.failures.known ? a.failures.value : -1) ||
      byText(a.check, b.check)
  )
  const ran = totalOf(parts.used, (c) => c.ran, 'checks ran', unknowns)
  const passed = totalOf(parts.used, (c) => c.passed, 'checks passed', unknowns)
  const skipped = totalOf(parts.used, (c) => c.skipped, 'checks skipped', unknowns)
  unknowns.push({ figure: 'correctionTimeMs', reason: NO_CORRECTION_REASON })
  unknowns.push({ figure: 'falseRejections', reason: NO_LABELS_REASON })
  return {
    checks,
    ran,
    passed,
    skipped,
    correctionTimeMs: unknown(NO_CORRECTION_REASON),
    falseRejections: unknown(NO_LABELS_REASON),
    coverage: coverageOf(summaries, parts, unknowns)
  }
}

// ---------------------------------------------------------------------------
// Question 7 — which checks change their answer on the same code?

const NO_CI_READING_REASON = 'no CI result was recorded with its commit'

export type ChangedCheck = { readonly check: string } & RunCount

export type ChangedResultsAnswer = {
  /**
   * The commits where a check failed in CI and a later reading of the same commit no longer names it, over the
   * commits that have a CI reading. Zero is a known figure; unknown only when no reading names its commit. It does not
   * say that any check is deterministic: a commit read once cannot show a change.
   */
  readonly changed: Figure<{
    readonly commits: number
    readonly commitsRead: number
    /** Descending by commits, then by name; each commit counted once per check. */
    readonly checks: readonly ChangedCheck[]
    readonly runIds: readonly string[]
  }>
  readonly coverage: Coverage
}

/** Question 7: the commits whose CI result went from failed to passed with no new commit. */
export function changedResults(summaries: readonly RunSummary[]): ChangedResultsAnswer {
  const parts = partition(summaries)
  const unknowns: UnknownFigure[] = []
  // Two writers, or two runs, can record the same reading: a change is counted once per commit and check.
  const byCommit = new Map<string, { atMs: number; failed: readonly string[]; run: string }[]>()
  for (const { run, key } of parts.used)
    for (const reading of run.ciReadings ?? [])
      byCommit.set(reading.commit, [...(byCommit.get(reading.commit) ?? []), { ...reading, run: key }])

  const perCheck = new Map<string, { commits: number; runs: Set<string> }>()
  const changedCommits = new Set<string>()
  for (const [commit, readings] of byCommit) {
    const ordered = [...readings].sort((a, b) => a.atMs - b.atMs)
    const changed = new Map<string, Set<string>>()
    ordered.forEach((reading, at) => {
      for (const name of reading.failed) {
        if (READS_PULL_REQUEST_TEXT.test(name)) continue
        const later = ordered.slice(at + 1).find((next) => next.atMs > reading.atMs && !next.failed.includes(name))
        if (later) changed.set(name, (changed.get(name) ?? new Set()).add(reading.run).add(later.run))
      }
    })
    for (const [name, runs] of changed) {
      changedCommits.add(commit)
      const entry = perCheck.get(name) ?? { commits: 0, runs: new Set<string>() }
      entry.commits += 1
      for (const id of runs) entry.runs.add(id)
      perCheck.set(name, entry)
    }
  }

  const checks = sortedKeys(perCheck.keys())
    .map((check): ChangedCheck => {
      const entry = perCheck.get(check) as { commits: number; runs: Set<string> }
      return { check, count: entry.commits, runIds: sortedKeys(entry.runs) }
    })
    .sort((a, b) => b.count - a.count || byText(a.check, b.check))
  const changed: ChangedResultsAnswer['changed'] =
    byCommit.size === 0
      ? unknown(NO_CI_READING_REASON)
      : known({
          commits: changedCommits.size,
          commitsRead: byCommit.size,
          checks,
          runIds: distinctKeys(checks.flatMap((c) => c.runIds))
        })
  if (!changed.known) unknowns.push({ figure: 'changedResults', reason: changed.reason })
  return { changed, coverage: coverageOf(summaries, parts, unknowns) }
}

// ---------------------------------------------------------------------------
// Question 8 — which runs stop on a finding that was not fixed?

export type RepeatStopsAnswer = {
  /** Runs that met one of the two repeat rules at any point, even if taken up again. Zero is a known figure. */
  readonly stops: Counted
  /** The same runs, by rule. */
  readonly byRule: readonly { readonly rule: (typeof REPEAT_RULES)[number]; readonly runs: Counted }[]
  /**
   * Findings still open a reviewed round later, or resolved and open again, counted once per run over the runs that
   * recorded durable identities. Unknown when no run recorded them: such a run is not one with no repeat.
   */
  readonly repeated: Figure<{
    readonly findings: number
    readonly runsRecorded: number
    readonly runIds: readonly string[]
  }>
  readonly coverage: Coverage
}

/**
 * Question 8: the runs that stopped because a finding was not fixed or came back, and the findings seen again where a
 * run recorded durable identities. The wording lists of a comparison are not read: a reworded repeat reads as new there.
 */
export function repeatStops(summaries: readonly RunSummary[]): RepeatStopsAnswer {
  const parts = partition(summaries)
  const byRule = REPEAT_RULES.map((rule) => ({
    rule,
    runs: counted(
      parts.used
        .filter((u) => u.run.stopRulesMet?.includes(rule) || (u.run.stopRule.known && u.run.stopRule.value === rule))
        .map((u) => u.key)
    )
  }))
  let recorded = 0
  let findings = 0
  const withRepeat: string[] = []
  for (const { run, key } of parts.used) {
    const compared = run.roundSummaries.flatMap((r) =>
      r.comparison.known && r.comparison.value.identities ? [r.comparison.value.identities] : []
    )
    if (compared.length === 0) continue
    recorded += 1
    const mine = new Set(compared.flatMap((c) => [...c.carried, ...c.reopened]))
    findings += mine.size
    if (mine.size > 0) withRepeat.push(key)
  }
  const repeated: RepeatStopsAnswer['repeated'] =
    recorded === 0
      ? unknown(NO_IDENTITIES_REASON)
      : known({ findings, runsRecorded: recorded, runIds: sortedKeys(withRepeat) })
  return {
    stops: counted(distinctKeys(byRule.flatMap((r) => r.runs.runIds))),
    byRule,
    repeated,
    coverage: coverageOf(summaries, parts, repeated.known ? [] : [{ figure: 'repeated', reason: repeated.reason }])
  }
}

// ---------------------------------------------------------------------------
// Question 9 — is the instruction version the problem?

const NO_OBJECTIVES_REASON = 'verdicts record no objectives'

export type VersionOutcome = {
  /** A process version exactly as a run recorded it. */
  readonly version: string
  /** The flow versions the version's runs recorded, distinct. */
  readonly flowVersions: readonly string[]
  readonly runs: Counted
  /** Runs whose stop rule is `escalated`. */
  readonly escalated: Counted
  /** The round each green run went green in, counted, ascending by round. */
  readonly roundsToGreen: readonly RoundCount[]
  readonly unmetObjectives: Figure<never>
}

export type VersionAnswer = {
  /** Ascending by version. */
  readonly versions: readonly VersionOutcome[]
  readonly coverage: Coverage
}

/** Question 9: outcomes per process version. */
export function outcomesByInstructionVersion(summaries: readonly RunSummary[]): VersionAnswer {
  const parts = partition(summaries)
  const unknowns: UnknownFigure[] = []
  const perVersion = new Map<string, UsedRun[]>()
  for (const entry of parts.used) {
    if (!entry.run.processVersion.known) {
      unknowns.push({ figure: `run ${entry.key}.processVersion`, reason: entry.run.processVersion.reason })
      continue
    }
    const version = entry.run.processVersion.value
    perVersion.set(version, [...(perVersion.get(version) ?? []), entry])
  }
  const versions = sortedKeys(perVersion.keys()).map((version): VersionOutcome => {
    const runs = perVersion.get(version) as UsedRun[]
    unknowns.push({ figure: `version ${version}.unmetObjectives`, reason: NO_OBJECTIVES_REASON })
    return {
      version,
      flowVersions: distinctKeys(runs.flatMap((r) => (r.run.flowVersion.known ? [r.run.flowVersion.value] : []))),
      runs: counted(runs.map((r) => r.key)),
      escalated: counted(
        runs.filter((r) => r.run.stopRule.known && r.run.stopRule.value === ESCALATED_RULE).map((r) => r.key)
      ),
      roundsToGreen: roundCounts(
        runs.filter((r) => isGreen(r.run)).map((r) => ({ key: r.key, round: greenRoundOf(r.run) })),
        `version ${version}.roundsToGreen`,
        unknowns
      ),
      unmetObjectives: unknown(NO_OBJECTIVES_REASON)
    }
  })
  return { versions, coverage: coverageOf(summaries, parts, unknowns) }
}
