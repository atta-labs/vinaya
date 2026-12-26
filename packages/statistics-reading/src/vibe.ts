import type { RunSummary } from '@harness/kernel/telemetry/statistics/summary'
import type { StatisticsBar, StatisticsCard, StatisticsUnknown, StatisticsVibe } from '@vinaya/statistics'
import { countText } from '@vinaya/ui/format'
import { bar, durationWords, median, percent, plural, share, tokenWords } from './words'

/**
 * Vibe issues: work a person and an agent do together in a chat session, which `vinaya vibe ship` reviews outside the
 * loop. The Log holds one run per review, so every figure here is of the reviews and of the merge records that name the
 * same Issue. Nothing here enters the eleven answers, and what the Log does not hold is named, never guessed.
 */

/** One merge the Log records: the work reference it names, and when. */
export type VibeMerge = { readonly workRef: string; readonly atMs: number }

/** The process name a vibe issue's review run is started with. */
const VIBE_PROCESS = 'vibe'

type Issue = { key: string; reviews: RunSummary[]; firstMs: number }

/** The Issue number a reference names: a review names `owner/repo#12`, a merge `12`. */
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
  return [...byIssue]
    .map(([key, reviews]) => ({ key, reviews, firstMs: Math.min(...reviews.map(startOf)) }))
    .filter((issue) => spanMs === null || issue.firstMs >= nowMs - spanMs)
}

const NOT_RECORDED: readonly StatisticsUnknown[] = [
  { what: 'What the reviewers found', why: 'a review records neither its verdicts nor its findings' },
  { what: 'From the first work to the pull request', why: 'a chat session is tied to its Issue only once it ships' },
  { what: 'Work started and never shipped', why: 'an Issue is first recorded when it ships' },
  {
    what: 'Tokens and time of the chat session',
    why: 'one session can work on several Issues, and its turns are not split between them'
  },
  { what: 'Model that did the work', why: 'a chat session names the models of its helpers, and seldom its own' },
  { what: 'Chat sessions per Issue', why: 'only the session that ships is tied to the Issue' },
  { what: 'Checks that failed', why: 'a review holds no check results' },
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
    ...rest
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

  // Models
  const byModel = new Map<string, number>()
  let noModel = 0
  for (const run of ended) {
    const models = new Set(run.seats.flatMap((seat) => seat.models))
    if (models.size === 0) noModel += 1
    for (const model of models) byModel.set(model, (byModel.get(model) ?? 0) + 1)
  }
  const models = [...byModel].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))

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
      unknowns: mergeUnknown
    }),
    card('V2', 'How many reviews does one issue take?', {
      figure: countText(median(perIssue) ?? 0),
      figureLabel: 'reviews for the median issue, stopped ones included',
      bars: [
        withReviews('1 review', (n) => n === 1),
        withReviews('2 reviews', (n) => n === 2),
        withReviews('3 or more', (n) => n >= 3)
      ]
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
      note: running > 0 ? { lead: plural(running, 'review'), text: 'not ended, in none of these bars' } : null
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
      unknowns: mergeUnknown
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
          : []
    }),
    card('V6', 'Which models review?', {
      figure: countText(models.length),
      figureLabel: `${models.length === 1 ? 'model' : 'models'} named by the reviewers`,
      bars: models.map(([model, count]) =>
        bar(model, `${count} of ${ended.length} reviews`, share(count, ended.length), 'foreground')
      ),
      unknowns: noModel > 0 ? [{ what: `Model · ${plural(noModel, 'review')}`, why: 'no reviewer names one' }] : []
    })
  ]
  return {
    coverage: `${coverage}. A review by an older Vinaya that wrote no run start cannot be counted.`,
    cards,
    notRecorded: NOT_RECORDED
  }
}
