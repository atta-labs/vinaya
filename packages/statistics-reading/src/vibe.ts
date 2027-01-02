import type { RunSummary } from '@harness/kernel/telemetry/statistics/summary'
import type { StatisticsBar, StatisticsCard, StatisticsUnknown, StatisticsVibe } from '@vinaya/statistics'
import { countText } from '@vinaya/ui/format'
import { bar, durationWords, median, percent, plural, share, tokenWords } from './words'

/**
 * Vibe issues: work a person and an agent do together in a chat session, which `vinaya vibe ship` reviews outside the
 * loop. The Log holds one run per ship, the Developer's work read from the sessions, and one per review, so every
 * figure here is of those runs and of the merge records that name the same Issue. Nothing here enters the eleven
 * answers, and what the Log does not hold is named, never guessed.
 */

/** One merge the Log records: the work reference it names, and when. */
export type VibeMerge = { readonly workRef: string; readonly atMs: number }

/** The process name a vibe issue's review run is started with. */
const VIBE_PROCESS = 'vibe'

type Issue = { key: string; reviews: RunSummary[]; work: RunSummary[]; firstMs: number }

/** Whether a run holds the Developer's work of one ship, not a review: its only seat is the Developer's. */
export const isVibeWork = (run: RunSummary): boolean =>
  run.seats.length > 0 && run.seats.every((seat) => seat.seat === 'developer')

/** The Issue number a reference names: a review names it with the repository in front, a merge by the number alone. */
const issueOf = (workRef: string): string => /(\d+)$/.exec(workRef)?.[1] ?? workRef

const startOf = (run: RunSummary): number => (run.startedAt.known ? Date.parse(run.startedAt.value) : Number.NaN)
const approved = (run: RunSummary): boolean => run.outcome.known && run.outcome.value === 'ready'

/** The Issues whose first review started inside the period, each with every review it had. */
function issuesOf(summaries: readonly RunSummary[], spanMs: number | null, nowMs: number): Issue[] {
  const byIssue = new Map<string, RunSummary[]>()
  for (const run of summaries) {
    if (run.testFile !== undefined || !run.processName.known || run.processName.value !== VIBE_PROCESS) continue
    if (!run.workRef.known || !Number.isFinite(startOf(run))) continue
    const key = issueOf(run.workRef.value)
    byIssue.set(key, [...(byIssue.get(key) ?? []), run])
  }
  return (
    [...byIssue]
      .map(([key, runs]) => ({
        key,
        reviews: runs.filter((run) => !isVibeWork(run)),
        work: runs.filter(isVibeWork),
        // The first review dates the issue: its work may have started long before.
        firstMs: Math.min(...runs.filter((run) => !isVibeWork(run)).map(startOf))
      }))
      // Every figure below is per reviewed issue: work shipped and not yet reviewed waits for its review.
      .filter((issue) => issue.reviews.length > 0)
      .filter((issue) => spanMs === null || issue.firstMs >= nowMs - spanMs)
  )
}

const NOT_RECORDED: readonly StatisticsUnknown[] = [
  { what: 'What the reviewers found', why: 'a review records neither its verdicts nor its findings' },
  { what: 'Work started and never shipped', why: 'an Issue is first recorded when it ships' },
  { what: 'Chat sessions per Issue', why: 'a ship records the work of its branch, not the sessions it was done in' },
  { what: 'Checks that failed', why: 'work is recorded only once its checks pass' },
  { what: 'Area changed', why: 'a review names no changed files and no project' }
]

/** The vibe part of the picture; `null` when no vibe issue was first reviewed in the period. */
export function presentVibe(
  summaries: readonly RunSummary[],
  spanMs: number | null,
  nowMs: number,
  merges?: readonly VibeMerge[]
): StatisticsVibe | null {
  const issues = issuesOf(summaries, spanMs, nowMs)
  if (issues.length === 0) return null
  const all = issues.flatMap((issue) => issue.reviews)
  const ended = all.filter((run) => run.finished)
  const running = all.length - ended.length
  const coverage = `${plural(issues.length, 'issue')} · ${plural(ended.length, 'review')}`

  const card = (
    number: string,
    question: string,
    rest: Pick<StatisticsCard, 'figure' | 'figureLabel' | 'bars'> & Partial<StatisticsCard>
  ): StatisticsCard => ({
    id: `vibe-${number.toLowerCase()}`,
    number,
    question,
    figureTone: 'foreground',
    unknowns: [],
    note: null,
    coverage,
    ...rest,
    notKnown: rest.unknowns?.length ?? 0
  })

  // Approved and merged
  const mergedAt = new Map<string, number>()
  for (const { workRef, atMs } of merges ?? []) {
    const key = issueOf(workRef)
    mergedAt.set(key, Math.min(atMs, mergedAt.get(key) ?? Number.POSITIVE_INFINITY))
  }
  const passed = issues.filter((issue) => issue.reviews.some(approved)).length
  const toMerge = issues.flatMap((issue) => {
    const at = mergedAt.get(issue.key)
    return at !== undefined && at >= issue.firstMs ? [at - issue.firstMs] : []
  })
  const noMerge = issues.length - toMerge.length
  const mergeUnknown: StatisticsUnknown[] =
    merges === undefined
      ? [{ what: 'Merges', why: 'this page does not read the merge records' }]
      : noMerge > 0
        ? [
            {
              what: `Merge of ${plural(noMerge, 'issue')}`,
              why: 'no merge record names it: not merged, or not recorded'
            }
          ]
        : []

  // Reviews per issue
  const perIssue = issues.map((issue) => issue.reviews.length)
  const withReviews = (label: string, test: (count: number) => boolean): StatisticsBar => {
    const count = perIssue.filter(test).length
    return bar(label, plural(count, 'issue'), share(count, issues.length), 'foreground')
  }

  // How reviews ended
  const endedWell = ended.filter(approved).length
  const refused = ended.filter((run) => !approved(run) && run.exitError === 'review_refused').length
  const stopped = ended.length - endedWell - refused

  // Time
  const lengths = ended.flatMap((run) => (run.totalMs.known ? [run.totalMs.value] : []))
  const midMerge = median(toMerge)
  const midReview = median(lengths)
  const longest = Math.max(midMerge ?? 0, midReview ?? 0)

  // Tokens of the reviewers: an Issue with a review that lacks a figure is left out, never added as a smaller total.
  const tokensOf = (run: RunSummary): number | null => {
    let sum = 0
    for (const seat of run.seats) {
      if (!seat.inputTokens.known || !seat.outputTokens.known) return null
      sum += seat.inputTokens.value + seat.outputTokens.value
    }
    return run.seats.length === 0 ? null : sum
  }
  const issueTokens: number[] = []
  const seatTokens = new Map<string, number>()
  for (const issue of issues) {
    const each = issue.reviews.map(tokensOf)
    if (each.some((tokens) => tokens === null)) continue
    issueTokens.push(each.reduce<number>((sum, tokens) => sum + (tokens ?? 0), 0))
    for (const seat of issue.reviews.flatMap((run) => run.seats)) {
      const tokens =
        (seat.inputTokens.known ? seat.inputTokens.value : 0) + (seat.outputTokens.known ? seat.outputTokens.value : 0)
      seatTokens.set(seat.seat, (seatTokens.get(seat.seat) ?? 0) + tokens)
    }
  }
  const midTokens = median(issueTokens)
  const allTokens = [...seatTokens.values()].reduce((sum, tokens) => sum + tokens, 0)

  // The Developer's work: an Issue with a ship that lacks a figure is left out, never counted as a smaller total.
  const developerTokens: number[] = []
  const developerTimes: number[] = []
  const developerModels = new Map<string, number>()
  let noWork = 0
  let noWorkModel = 0
  for (const issue of issues) {
    const seats = issue.work.flatMap((run) => run.seats)
    // One agent with no usage makes the ship's count a smaller total, not a count.
    const each = issue.work.map((run) => (run.seats.some((seat) => seat.unknownUsageSpans > 0) ? null : tokensOf(run)))
    if (issue.work.length === 0 || each.some((tokens) => tokens === null)) noWork += 1
    else developerTokens.push(each.reduce<number>((sum, tokens) => sum + (tokens ?? 0), 0))
    // The sessions' own times: a work run also lasts while it waits to be shipped.
    const timed = seats.map((seat) => seat.agentTimeMs)
    if (issue.work.length > 0 && timed.length === issue.work.length && timed.every((time) => time.known))
      developerTimes.push(timed.reduce((sum, time) => sum + (time.known ? time.value : 0), 0))
    const named = new Set(seats.flatMap((seat) => seat.models))
    if (named.size === 0) noWorkModel += 1
    for (const model of named) developerModels.set(model, (developerModels.get(model) ?? 0) + 1)
  }
  const workModels = [...developerModels].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
  const midWorkTokens = median(developerTokens)
  const midWorkTime = median(developerTimes)

  // Models
  const byModel = new Map<string, number>()
  let noModel = 0
  for (const run of ended) {
    const models = new Set(run.seats.flatMap((seat) => seat.models))
    if (models.size === 0) noModel += 1
    for (const model of models) byModel.set(model, (byModel.get(model) ?? 0) + 1)
  }
  const models = [...byModel].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))

  const drawn = (part: number, whole: number, tone: StatisticsBar['tone'] = 'primary') => ({
    share: share(part, whole),
    tone
  })
  const took = (test: (count: number) => boolean): number => perIssue.filter(test).length
  const spent = [...seatTokens].sort((a, b) => b[1] - a[1])
  const [busiest] = models

  const cards: StatisticsCard[] = [
    card('V1', 'How many vibe issues are approved?', {
      figure: `${passed}/${issues.length}`,
      figureLabel: 'reviewed issues were approved by both reviewers',
      bars: [
        bar('approved', `${passed} of ${issues.length}`, share(passed, issues.length), 'success'),
        ...(merges === undefined
          ? []
          : [bar('merge recorded', `${toMerge.length} of ${issues.length}`, share(toMerge.length, issues.length))])
      ],
      unknowns: mergeUnknown,
      segments: [drawn(passed, issues.length, 'success')],
      ...(merges === undefined
        ? {}
        : { line: `The merge is recorded for ${countText(toMerge.length)} of ${countText(issues.length)}` })
    }),
    card('V2', 'How many reviews does one issue take?', {
      figure: countText(median(perIssue) ?? 0),
      figureLabel: 'reviews for the median issue, stopped ones included',
      bars: [
        withReviews('1 review', (n) => n === 1),
        withReviews('2 reviews', (n) => n === 2),
        withReviews('3 or more', (n) => n >= 3)
      ],
      segments: [
        drawn(
          took((n) => n === 1),
          issues.length
        ),
        drawn(
          took((n) => n === 2),
          issues.length,
          'muted'
        ),
        drawn(
          took((n) => n >= 3),
          issues.length,
          'muted'
        )
      ],
      line: `${plural(
        took((n) => n === 1),
        'issue'
      )} took 1, ${countText(took((n) => n === 2))} took 2, ${countText(took((n) => n >= 3))} took 3 or more`
    }),
    card('V3', 'How do the reviews end?', {
      figure: ended.length === 0 ? null : percent(endedWell, ended.length),
      figureLabel: `of ${plural(ended.length, 'review')} ended with both approvals`,
      bars: [
        bar('both approved', countText(endedWell), share(endedWell, ended.length), 'success'),
        bar('a reviewer did not approve or finish', countText(refused), share(refused, ended.length), 'destructive'),
        bar('the review itself stopped', countText(stopped), share(stopped, ended.length), 'warning')
      ],
      unknowns:
        stopped > 0
          ? [{ what: `Why ${plural(stopped, 'review')} stopped`, why: 'the run records that it failed, not the cause' }]
          : [],
      note: running > 0 ? { lead: plural(running, 'review'), text: 'not ended, in none of these bars' } : null,
      segments: [
        drawn(endedWell, ended.length, 'success'),
        drawn(refused, ended.length, 'destructive'),
        drawn(stopped, ended.length, 'muted')
      ],
      line: `${countText(endedWell)} approved, ${countText(refused)} not, ${plural(stopped, 'review')} stopped`
    }),
    card('V4', 'How long from the first review to the merge?', {
      figure: midMerge === null ? null : durationWords(midMerge),
      figureLabel:
        midMerge === null
          ? 'no merge record to measure to'
          : `median, over the ${plural(toMerge.length, 'issue')} with a recorded merge`,
      bars: [
        ...(midMerge === null ? [] : [bar('first review to merge', durationWords(midMerge), share(midMerge, longest))]),
        ...(midReview === null ? [] : [bar('one review', durationWords(midReview), share(midReview, longest))])
      ],
      unknowns: mergeUnknown,
      ...(midMerge === null ? {} : { segments: [drawn(1, 1)] }),
      ...(midReview === null ? {} : { line: `One review takes ${durationWords(midReview)}` })
    }),
    card('V5', 'What do the reviews cost?', {
      figure: midTokens === null ? null : tokenWords(midTokens),
      figureLabel: 'tokens for all reviews of the median issue, cache reads included',
      bars: [...seatTokens]
        .sort((a, b) => b[1] - a[1])
        .map(([seat, tokens]) => bar(seat, tokenWords(tokens), share(tokens, allTokens))),
      unknowns:
        issueTokens.length < issues.length
          ? [
              {
                what: `Tokens of ${plural(issues.length - issueTokens.length, 'issue')}`,
                why: 'a review recorded no input or output count, so the issue is left out'
              }
            ]
          : [],
      segments: spent.map(([, tokens], at) => drawn(tokens, allTokens, at === 0 ? 'primary' : 'muted')),
      ...(spent.length === 0
        ? {}
        : {
            line: spent
              .map(([seat, tokens], at) => {
                const who = seat === 'code-reviewer' ? 'Code review' : seat.replace(/-/g, ' ')
                return `${who} ${tokenWords(tokens)}${at === 0 ? ' in all' : ''}`
              })
              .join(', ')
          })
    }),
    card('V6', 'Which models review?', {
      figure: countText(models.length),
      figureLabel: `${models.length === 1 ? 'model' : 'models'} named by the reviewers`,
      bars: models.map(([model, count]) =>
        bar(model, `${count} of ${ended.length} reviews`, share(count, ended.length), 'foreground')
      ),
      unknowns: noModel > 0 ? [{ what: `Model · ${plural(noModel, 'review')}`, why: 'no reviewer names one' }] : [],
      segments: models.map(([, count], at) =>
        drawn(
          count,
          models.reduce((sum, [, n]) => sum + n, 0),
          at === 0 ? 'primary' : 'muted'
        )
      ),
      ...(busiest
        ? { line: `${busiest[0]} most often: ${countText(busiest[1])} of ${plural(ended.length, 'review')}` }
        : {})
    }),
    card('V7', 'What does the work cost?', {
      figure: midWorkTokens === null ? null : tokenWords(midWorkTokens),
      figureLabel: 'tokens of the developer for the median issue, cache reads included',
      bars: [],
      unknowns:
        noWork > 0
          ? [{ what: `Tokens of ${plural(noWork, 'issue')}`, why: 'no record of the work, or no count in it' }]
          : [],
      ...(midWorkTime === null ? {} : { line: `The median issue’s sessions ran for ${durationWords(midWorkTime)}` })
    }),
    card('V8', 'Which models do the work?', {
      figure: countText(workModels.length),
      figureLabel: `${workModels.length === 1 ? 'model' : 'models'} named for the developer`,
      bars: workModels.map(([model, count]) =>
        bar(model, `${count} of ${plural(issues.length, 'issue')}`, share(count, issues.length), 'foreground')
      ),
      unknowns:
        noWorkModel > 0
          ? [{ what: `Model · ${plural(noWorkModel, 'issue')}`, why: 'no record of the work names one' }]
          : []
    })
  ]
  return {
    coverage: `${coverage}. A review by an older Vinaya that wrote no run start cannot be counted.`,
    cards,
    notRecorded: NOT_RECORDED
  }
}
