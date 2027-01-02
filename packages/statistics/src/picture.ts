import type { StatisticsFilters, StatisticsProcessRuns } from './filters'

/**
 * The statistics picture every Statistics screen draws: each answer ready to show, the coverage of what was read, and
 * the runs behind a figure. A server builds it from the Log, a demo's made-up Log included. Every value is already words or
 * a share: a screen never counts, rounds or decides what is unknown.
 */

/**
 * The twelve answers, under the harness's question ids: the ten numbered questions, the confidence comparison and
 * whether the Advisor helps.
 */
export const STATISTICS_ANSWER_IDS = [
  'q1',
  'q2',
  'q3',
  'q4',
  'q5',
  'q6',
  'q7',
  'q8',
  'q9',
  'q10',
  'confidence',
  'advisor'
] as const
export type StatisticsAnswerId = (typeof STATISTICS_ANSWER_IDS)[number]

export function isStatisticsAnswerId(value: string): value is StatisticsAnswerId {
  return (STATISTICS_ANSWER_IDS as readonly string[]).includes(value)
}

/** The colour role of a figure, a bar or a count: an outcome, never a mood. */
export type StatisticsTone = 'foreground' | 'muted' | 'primary' | 'success' | 'warning' | 'destructive'

/**
 * One bar: its label, its value in words, and its share of the bar's full width (0 to 1). A bar whose band has too few
 * runs keeps its count in `value` and has no share; a bar the Log cannot give has no share either.
 */
export type StatisticsBar = {
  readonly label: string
  readonly value: string
  readonly share: number | null
  readonly tone: StatisticsTone
  /** `known` draws the share; `too-few` draws a hatched bar with no figure; `unknown` a dashed outline. */
  readonly state: 'known' | 'too-few' | 'unknown'
}

/** A figure the Log cannot give: what is unknown, and why. Never drawn as zero. */
export type StatisticsUnknown = {
  readonly what: string
  readonly why: string
}

/** One part of the single bar a card draws: its share of the whole (0 to 1) and its colour role. */
export type StatisticsSegment = { readonly share: number; readonly tone: StatisticsTone }

/** One answer as its card shows it. */
export type StatisticsAnswer = {
  readonly id: StatisticsAnswerId
  /** The number the screen shows: `Q1` … `Q12`. */
  readonly number: string
  readonly question: string
  /** The headline figure in words; `null` when the Log cannot give the whole answer. */
  readonly figure: string | null
  readonly figureLabel: string
  readonly figureTone: StatisticsTone
  readonly bars: readonly StatisticsBar[]
  readonly unknowns: readonly StatisticsUnknown[]
  /** A line under the bars that explains them, such as why a band has no figure. */
  readonly note: { readonly lead: string; readonly text: string } | null
  /** What the answer was built from, in one line: `24 runs · per model used`. */
  readonly coverage: string
  /** The figure's words on a card, where they are shorter than `figureLabel`. */
  readonly cardLabel?: string
  /** The card's one bar; absent or empty draws a dashed outline, as a figure the Log cannot give does. */
  readonly segments?: readonly StatisticsSegment[]
  /** The one line under the card's bar, built from the answer's own figures. */
  readonly line?: string
  /** How many reasons the answer has for a figure it cannot give. */
  readonly notKnown?: number
}

/** One card outside the numbered questions, drawn as an answer's is and opening nothing. */
export type StatisticsCard = Omit<StatisticsAnswer, 'id'> & { readonly id: string }

/**
 * Vibe issues: work a person and an agent do together in a chat session, reviewed outside the loop. Measured apart; no
 * figure here is part of an answer, and none of the answers' runs is part of a figure here.
 */
export type StatisticsVibe = {
  /** What the cards were built from, in one line. */
  readonly coverage: string
  readonly cards: readonly StatisticsCard[]
  /** What the Log does not hold of this work yet, and why. */
  readonly notRecorded: readonly StatisticsUnknown[]
}

/** One count in a strip: `24 RUNS USED`. */
export type StatisticsCount = {
  readonly value: string
  readonly label: string
  readonly tone: StatisticsTone
  /** Why the count is what it is, shown on hover. */
  readonly hint?: string
}

/** How many runs the picture read, and which it left out and why. */
export type StatisticsCoverage = {
  readonly read: number
  readonly used: number
  /** Their run has not ended yet. */
  readonly unfinished: number
  /** Finished, but named no task, plan task or phase. */
  readonly noWorkReference: number
  /** Review runs of paired work in the period, which are no runs of the loop and stand behind no figure. */
  readonly vibe?: number
  /** Runs of the period a test file wrote into the Log: no work of the repository, and behind no figure. */
  readonly tests?: number
}

/** One part of what ran the runs of the picture: its versions in words, and how many runs named none. */
export type StatisticsRan = {
  readonly what: string
  /** `0.49.0, 0.50.0`, or `0.5.1 to 0.5.9 · 9 versions`; `null` when no run recorded it. */
  readonly value: string | null
  /** Runs that did not record it. */
  readonly notRecorded: number
}

/** One Log source a picture read from, and whether it was reached. */
export type StatisticsSource = {
  readonly name: string
  readonly reached: boolean
  /** `read · 32 runs`, or `not reached · last 09:40 UTC`. */
  readonly detail: string
}

/** A source a picture could not reach: the answers from the sources that were read stay, and the gap is named. */
export type StatisticsGap = {
  readonly title: string
  readonly text: string
  readonly sources: readonly StatisticsSource[]
}

export type StatisticsPicture =
  | {
      readonly kind: 'reading'
      readonly filters: StatisticsFilters
      /** Runs read so far and in all, when the reader knows them. */
      readonly progress: { readonly read: number; readonly total: number } | null
      /** How much of the Log is read so far, and the day it is read from (`null` for all of it). */
      readonly log?: { readonly read: number; readonly total: number; readonly since: string | null }
    }
  | {
      readonly kind: 'empty'
      readonly filters: StatisticsFilters
      /** Runs of each process in the repository and period: the chips' counts; `null` when nothing was read. */
      readonly processRuns: StatisticsProcessRuns | null
      /** The projects of the repository's runs in the period, for the project menu; absent or empty draws no menu. */
      readonly projects?: readonly string[]
      readonly gap: StatisticsGap | null
    }
  | {
      readonly kind: 'answers'
      readonly filters: StatisticsFilters
      /** Runs of each process in the repository and period: the chips' counts. */
      readonly processRuns: StatisticsProcessRuns
      /** The projects of the repository's runs in the period, for the project menu; absent or empty draws no menu. */
      readonly projects?: readonly string[]
      readonly coverage: StatisticsCoverage
      /** What ran the runs used: the release, the engine, the loop and its rules. */
      readonly ran?: readonly StatisticsRan[]
      /** Every answer at a glance, as counts. */
      readonly counts: readonly StatisticsCount[]
      /** The same in one sentence, for the foot of the page. */
      readonly footLine?: string
      readonly answers: readonly StatisticsAnswer[]
      /** The vibe issues of the period, apart from the answers; absent when none was reviewed or another process or a project is chosen. */
      readonly vibe?: StatisticsVibe
      readonly gap: StatisticsGap | null
    }

/** The state a run behind a figure ended in. */
export type StatisticsRunState = 'green' | 'escalated' | 'paused' | 'stopped'

/** One run behind a figure. */
export type StatisticsRun = {
  readonly id: string
  readonly state: StatisticsRunState
  readonly title: string
  /** `owner/repo`. */
  readonly repository: string
  /** The work it named: an Issue number, or a numbered task or phase of a plan. */
  readonly reference: string
  /** The task number Mission Control knows it by; `null` when the work was not a task. */
  readonly taskNumber: number | null
  /** `vinaya strict 0.41 · Vinaya 0.50.0`. */
  readonly process: string
  readonly rounds: string
  readonly time: string
  /** Present when no runner wrote the run's end and the sweep closed it: the rule, in words. */
  readonly sweptBecause?: string
}

/** A cell of the open answer's table: words, or the rounds a key went green in (round 1, round 2, round 3 or later). */
export type StatisticsCell =
  | { readonly kind: 'text'; readonly text: string; readonly tone: StatisticsTone }
  | { readonly kind: 'rounds'; readonly counts: readonly [number, number, number] }

export type StatisticsColumn = {
  readonly label: string
  /** `value` is a short figure; `wide` takes the free width; `end` sits at the right edge. */
  readonly kind: 'value' | 'wide' | 'end'
}

/** One key of the open answer (a model, a seat, a check, a band) with its figures and the runs behind them. */
export type StatisticsRow = {
  readonly key: string
  readonly cells: readonly StatisticsCell[]
  /** How many runs stand behind this key. */
  readonly runCount: number
  readonly runs: readonly StatisticsRun[]
}

/** One answer opened: what it reads, its coverage, its per-key table and the runs behind each key. */
export type StatisticsAnswerDetail = {
  readonly answer: StatisticsAnswer
  /** What the figures count and how, in a sentence or two. */
  readonly summary: string
  readonly coverage: readonly StatisticsCount[]
  /** The table's caption and the key column's heading: `Runs per model`, `MODEL`. */
  readonly tableLabel: string
  readonly keyLabel: string
  readonly columns: readonly StatisticsColumn[]
  readonly rows: readonly StatisticsRow[]
  /** A source the figures could not read, named as the board names it; `null` when every source was read. */
  readonly gap: StatisticsGap | null
  /** The words under the page. */
  readonly footnote: string
}

/** Where a Statistics screen's links go. */
export type StatisticsLinks = {
  readonly answerHref: (id: StatisticsAnswerId) => string
  readonly boardHref: string
  /** A run's Mission Control page; `null` draws no link. */
  readonly runHref: (run: StatisticsRun) => string | null
  /** How to connect a workflow to the Log, for the empty state. */
  readonly connectHref: string
}

/**
 * The Brain server's Statistics route. `GET` with `repository` (`owner/repo`), `period` and `process` answers the
 * board's picture of that one repository and process; a missing repository, or one the launch does not have, reads
 * the launch's first by `owner/repo`, and a missing process reads Vinaya strict. The picture's filters name what was
 * read; add `answer` (a question id) for that answer opened. The answer is a `StatisticsReply`: the finished picture,
 * never a run summary or a credential.
 */
export const STATISTICS_ROUTE = '/api/statistics'

export type StatisticsReply =
  | { readonly kind: 'picture'; readonly picture: StatisticsPicture }
  | { readonly kind: 'detail'; readonly detail: StatisticsAnswerDetail | null }
