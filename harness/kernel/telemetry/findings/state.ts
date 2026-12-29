/**
 * The state of a finding, judged against the runs that came later (`harness/kernel/telemetry/findings.md`). A pure
 * function: no I/O, no clock. It reads every recorded run, whatever period or filter the findings shown were computed
 * over, and stores nothing. Silence alone is never called fixed or quiet: enough work has to have run.
 */

import type { FindingRecord, JudgementFact, StartFact } from '../statistics/store'
import type { RunSummary } from '../statistics/summary'
import {
  computeFindings,
  type Finding,
  type FindingKind,
  type FindingsExposure,
  type FindingsThresholds
} from './findings'
import { judgementsOf, type TaskLink, type ValidValue } from './judgements'

export type FindingStateName = 'dismissed' | 'planned' | 'merged-too-early' | 'fixed' | 'came-back' | 'quiet' | 'open'

export type FindingState = {
  readonly name: FindingStateName
  /** The state in words, as the command prints it. */
  readonly words: string
  /** The moment the silence is counted from: the last merge, or the last time the finding was seen. */
  readonly since: string | null
  /** The runs after `since` that could have shown the finding; `null` when no silence is counted. */
  readonly laterRuns: number | null
  /** The linked tasks with no recorded merge time, by Issue number. */
  readonly mergeNotRecorded: readonly number[]
}

export type LinkedTask = TaskLink & { readonly mergedAt: string | null }

/** One stored investigation of one finding. */
export type Investigation = {
  readonly kind: string
  readonly key: string
  readonly proposalId: string
  readonly at: string
}

export type HistoryEntry =
  | { readonly event: 'first-seen'; readonly at: string }
  | { readonly event: 'investigation'; readonly at: string; readonly proposalId: string }
  | {
      readonly event: 'judgement'
      readonly at: string
      readonly judged: 'valid' | 'state'
      readonly value: string
      readonly name: string
      readonly reason: string
      readonly issue: number | null
      readonly proposalId: string | null
    }
  | { readonly event: 'merge'; readonly at: string; readonly issue: number }
  | { readonly event: 'return'; readonly at: string; readonly runId: string }

export type JudgedFinding = {
  /** The newest mark of `valid`; `null` when nobody judged it. */
  readonly valid: ValidValue | null
  readonly state: FindingState
  readonly linkedTasks: readonly LinkedTask[]
  /** Oldest first. */
  readonly history: readonly HistoryEntry[]
}

export type FindingStatesInput = {
  /** The findings to judge, as shown. */
  readonly findings: readonly Finding[]
  /** Every recorded run. */
  readonly summaries: readonly RunSummary[]
  readonly starts: readonly StartFact[]
  readonly records: readonly FindingRecord[]
  readonly investigations: readonly Investigation[]
  readonly thresholds: FindingsThresholds
}

/** Findings about one task or run, and about a start or a build: silence says nothing about them. */
const NEVER_COUNTED: ReadonlySet<FindingKind> = new Set([
  'task-over-threshold',
  'severe-run',
  'refused-start',
  'stopped-build'
])

const HISTORY_ORDER: readonly HistoryEntry['event'][] = ['first-seen', 'investigation', 'judgement', 'merge', 'return']

const timeOf = (at: string | null | undefined): number | null => {
  const time = Date.parse(at ?? '')
  return Number.isFinite(time) ? time : null
}

const runIdOf = (run: RunSummary): string => (run.runId.known ? run.runId.value : run.traceId)
const startOf = (run: RunSummary): number | null => (run.startedAt.known ? timeOf(run.startedAt.value) : null)
const endOf = (run: RunSummary): number | null => (run.endedAt.known ? timeOf(run.endedAt.value) : null)

/** The latest recorded merge time of each task, by Issue number: a work reference is `<n>` or `owner/repo#<n>`. */
function mergesByIssue(summaries: readonly RunSummary[]): Map<number, string> {
  const merges = new Map<number, string>()
  for (const run of summaries) {
    if (!run.workRef.known || !run.mergedAt?.known) continue
    const issue = /^(?:[^/#\s]+\/[^/#\s]+#)?([1-9]\d*)$/.exec(run.workRef.value)?.[1]
    const at = timeOf(run.mergedAt.value)
    if (issue === undefined || at === null) continue
    const held = timeOf(merges.get(Number(issue)))
    if (held === null || at > held) merges.set(Number(issue), run.mergedAt.value)
  }
  return merges
}

const counted = (n: number): string => `${n} later run${n === 1 ? '' : 's'}`

type Silence = { readonly laterRuns: number; readonly enough: boolean }

/**
 * The silence after a moment: the runs started after it that could have shown the finding, and whether that many would
 * have held at least `expected` affected runs at the old rate. `isOld` says which runs make the old rate. A run that
 * could not have shown the finding, or records no start, is on neither side.
 */
function silenceAfter(
  moment: number,
  couldShow: readonly RunSummary[],
  behind: ReadonlySet<string>,
  isOld: (run: RunSummary, start: number) => boolean,
  expected: number
): Silence {
  let old = 0
  let affected = 0
  let later = 0
  for (const run of couldShow) {
    const start = startOf(run)
    if (start === null) continue
    if (start > moment) later += 1
    else if (isOld(run, start)) {
      old += 1
      if (behind.has(runIdOf(run))) affected += 1
    }
  }
  // `affected / old * later >= expected`, without a division.
  return { laterRuns: later, enough: old > 0 && affected * later >= expected * old }
}

/** The first run behind the finding that started after `moment`. */
function firstAfter(
  moment: number,
  summaries: readonly RunSummary[],
  behind: ReadonlySet<string>
): { at: number; runId: string } | null {
  let first: { at: number; runId: string } | null = null
  for (const run of summaries) {
    const at = startOf(run)
    if (at === null || at <= moment || !behind.has(runIdOf(run))) continue
    if (first === null || at < first.at) first = { at, runId: runIdOf(run) }
  }
  return first
}

function stateOf(
  finding: Finding,
  couldShow: readonly RunSummary[],
  behind: ReadonlySet<string>,
  summaries: readonly RunSummary[],
  dismissed: boolean,
  linked: readonly LinkedTask[],
  expected: number
): { state: FindingState; returned: { at: number; runId: string } | null } {
  const countable = !NEVER_COUNTED.has(finding.kind)
  const notRecorded = [...new Set(linked.filter((task) => task.mergedAt === null).map((task) => task.issue))]
  const merges = linked.flatMap((task) => timeOf(task.mergedAt) ?? [])
  const lastMerge = linked.length > 0 && notRecorded.length === 0 ? Math.max(...merges) : null
  const returned = lastMerge === null || !countable ? null : firstAfter(lastMerge, summaries, behind)

  const state = (
    name: FindingStateName,
    words: string,
    since: number | null = null,
    laterRuns: number | null = null
  ): { state: FindingState; returned: { at: number; runId: string } | null } => ({
    state: {
      name,
      words,
      since: since === null ? null : new Date(since).toISOString(),
      laterRuns,
      mergeNotRecorded: notRecorded
    },
    returned
  })

  if (dismissed) return state('dismissed', 'dismissed')
  if (notRecorded.length > 0) {
    const tasks = notRecorded.map((issue) => `#${issue}`).join(', ')
    return state('planned', `planned: the merge of task ${tasks} is not recorded`)
  }

  if (lastMerge !== null) {
    const day = new Date(lastMerge).toISOString().slice(0, 10)
    const silent = `not seen since the task was merged on ${day}`
    // A wait, say, is dated when it ended: it can be seen after the merge with no later run showing it.
    const lastSeen = timeOf(finding.lastSeen)
    const seenSince = lastSeen !== null && lastSeen > lastMerge
    if (!countable) {
      const again = seenSince || firstAfter(lastMerge, summaries, behind) !== null
      if (again) return state('open', 'open')
      return state(
        'merged-too-early',
        `merged, too early to tell: ${silent}; later runs are not counted for a finding of this kind`,
        lastMerge
      )
    }
    if (returned !== null)
      return state('came-back', `came back: seen in a run that started after the task was merged on ${day}`, lastMerge)
    if (seenSince) return state('open', 'open')
    const { laterRuns, enough } = silenceAfter(
      lastMerge,
      couldShow,
      behind,
      // A run that was still going when the task merged is on neither side.
      (run, start) => start < lastMerge && (endOf(run) ?? start) <= lastMerge,
      expected
    )
    const words = `${silent}; ${counted(laterRuns)} could have shown it`
    return enough
      ? state('fixed', `fixed: ${words}`, lastMerge, laterRuns)
      : state('merged-too-early', `merged, too early to tell: ${words}`, lastMerge, laterRuns)
  }

  if (countable) {
    // The last time it was seen: a loss's own time, or the start of a run behind it when that is later.
    const times = summaries.flatMap((run) => (behind.has(runIdOf(run)) ? (startOf(run) ?? []) : []))
    const lastSeen = timeOf(finding.lastSeen)
    if (lastSeen !== null) times.push(lastSeen)
    if (times.length > 0) {
      const moment = times.reduce((a, b) => Math.max(a, b))
      const { laterRuns, enough } = silenceAfter(moment, couldShow, behind, () => true, expected)
      if (enough) {
        const day = new Date(moment).toISOString().slice(0, 10)
        return state(
          'quiet',
          `quiet: not seen since ${day}; ${counted(laterRuns)} could have shown it`,
          moment,
          laterRuns
        )
      }
    }
  }
  return state('open', 'open')
}

function historyOf(
  finding: Finding,
  judgements: readonly JudgementFact[],
  investigations: readonly Investigation[],
  merges: ReadonlyMap<number, string>,
  returned: { at: number; runId: string } | null
): HistoryEntry[] {
  const planned = new Set(judgements.flatMap((r) => (r.value === 'planned' && r.issue !== null ? [r.issue] : [])))
  const entries: HistoryEntry[] = [
    ...(finding.firstSeen === null ? [] : [{ event: 'first-seen' as const, at: finding.firstSeen }]),
    ...investigations
      .filter((i) => i.kind === finding.kind && i.key === finding.key)
      .map(({ at, proposalId }) => ({ event: 'investigation' as const, at, proposalId })),
    ...judgements.map(({ at, judged, value, name, reason, issue, proposalId }) => ({
      event: 'judgement' as const,
      at,
      judged,
      value,
      name,
      reason,
      issue,
      proposalId
    })),
    ...[...planned].flatMap((issue) => {
      const at = merges.get(issue)
      return at === undefined ? [] : [{ event: 'merge' as const, at, issue }]
    }),
    ...(returned === null
      ? []
      : [{ event: 'return' as const, at: new Date(returned.at).toISOString(), runId: returned.runId }])
  ]
  return entries.sort(
    (a, b) =>
      (timeOf(a.at) ?? 0) - (timeOf(b.at) ?? 0) || HISTORY_ORDER.indexOf(a.event) - HISTORY_ORDER.indexOf(b.event)
  )
}

/** Each finding's valid mark, state, linked tasks and history, by finding key. */
export function findingStates(input: FindingStatesInput): Map<string, JudgedFinding> {
  const { summaries, records, thresholds } = input
  const exposure: FindingsExposure = new Map()
  // Over all recorded runs, and with no minimum of runs, so no finding is left out.
  const every = new Map(
    computeFindings(summaries, {}, { ...thresholds, minRuns: 0 }, false, input.starts, exposure).findings.map(
      (finding) => [finding.key, finding]
    )
  )
  const merges = mergesByIssue(summaries)
  return new Map(
    input.findings.map((shown) => {
      // A finding shaped only by the runs shown has no old rate, so it is never said to be fixed or quiet.
      const finding = every.get(shown.key) ?? shown
      const { valid, dismissed, links } = judgementsOf(records, finding)
      const linkedTasks = links.map((link) => ({ ...link, mergedAt: merges.get(link.issue) ?? null }))
      const exposed = exposure.get(finding.key)
      const { state, returned } = stateOf(
        finding,
        exposed?.couldShow ?? [],
        // A start or a build has no run; any other finding missing here is judged by the runs it names.
        new Set(exposed?.showed.map(runIdOf) ?? finding.runIds),
        summaries,
        dismissed,
        linkedTasks,
        thresholds.expectedRuns
      )
      const judgements = records
        .filter(
          (r): r is JudgementFact =>
            r.record === 'judgement' && r.finding.kind === finding.kind && r.finding.key === finding.key
        )
        .sort((a, b) => (a.eventId < b.eventId ? -1 : a.eventId > b.eventId ? 1 : 0))
      return [
        shown.key,
        {
          valid: (valid?.value ?? null) as ValidValue | null,
          state,
          linkedTasks,
          history: historyOf(finding, judgements, input.investigations, merges, returned)
        }
      ]
    })
  )
}
