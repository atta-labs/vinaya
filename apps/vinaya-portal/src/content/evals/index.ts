/**
 * What the Evals page shows, and how its figures are added up. The data are files beside this one: `suites.json`, one
 * file per set of cases under `sets` and one per run under `runs`. README.md says how to add one; `parse.ts` refuses a
 * wrong one. Nothing here knows a set, a model or a case by name. Figures are only ever added up inside one set.
 */

/** `planted`: a defect written into a change. `real`: a defect from this repository's history. `clean`: nothing wrong. `task`: work
 * with a known right outcome, for the sets that are not about finding bugs. */
export type EvalCaseKind = 'planted' | 'real' | 'clean' | 'task'

/** What counts as right: the review `named` the real bug, it `blocked` the right file, or the agent `passed` the case. */
export type EvalScoring = 'named' | 'blocked' | 'passed'

export interface EvalCase {
  id: string
  /** The heading the case is listed under, by its id in the set's `groups`. */
  group: string
  kind: EvalCaseKind
  /** What is in the change the reviewer is given, or what the agent must do, in one plain line. */
  change: string
  /** What the bug did. */
  bug?: string
  /** The pull request the change comes from, and the commit that repaired it. */
  pullRequest?: number
  fix?: string
  /** What a reader must know to count this case right. */
  note?: string
  /** The same in a few words, shown beside the case. */
  flag?: string
}

/** A model on its way in a set. It leaves the page by itself once the set has a counted run of that model. */
export interface EvalPending {
  state: 'running' | 'queued'
  model: string
}

/** One kind of test, from one step to a whole project. */
export interface EvalSuite {
  id: string
  title: string
  line: string
  /** What the test measures. */
  tests: string
}

export interface EvalSet {
  id: string
  name: string
  /** The set's place among the tabs, the lowest first. */
  order: number
  /** The suite it belongs to. */
  suite: string
  /** Whether a reader can find the cases in the repository. */
  casesInRepository: boolean
  line: string
  scoring: EvalScoring
  /** What a set without a run waits for, when that is more than planned. */
  waiting?: { name: string; line: string }
  /** Another set to put beside this one, over the cases both have run. The figures are counted, never written. */
  compare?: { set: string; name: string; other: string; line: string }
  /** Runs on their way, in the order they go. */
  pending?: readonly EvalPending[]
  /** What the set's figures cannot show. */
  limits?: readonly string[]
  /** The name of every heading its cases use. */
  groups: Readonly<Record<string, string>>
  /** The set whose cases these are, when two sets give the same ones. */
  sameCasesAs?: string
  cases: readonly EvalCase[]
}

/** One case in one run. `tries` are the finished ones; every other try is in `outOfTime`, `unfinished`, `cutOff` or `notShown`, and nowhere else. */
export interface EvalTally {
  tries: number
  /** Tries that reached the time limit: never right, and always shown. */
  outOfTime?: number
  /** Tries that a fault in our own test stopped: not counted, and always shown. */
  unfinished: number
  /** Tries that a limit on our side ended, such as a usage limit: not counted, and always shown. */
  cutOff?: number
  /** Tries in which what the case checks never came up: never right, and always shown. */
  notShown?: number
  /** A case with a bug: tries that blocked the right file. */
  blocked?: number
  /** A case with a bug, in a judged set: tries that named the real bug. */
  named?: number
  /** A clean case: tries that wrongly blocked it, even over a true but minor point. */
  falseAlarms?: number
  /** A task: tries that passed. */
  passed?: number
}

export interface EvalRun {
  id: string
  set: string
  startedAt: string
  /** The model, or the side of a comparison on one model. */
  model: string
  /** The commit of Vinaya the run used, `null` when the run did not record it. */
  commit: string | null
  /** The run gives cases of an earlier run another try. */
  repeats?: boolean
  /** What the run had on top of that commit. */
  commitNote?: string
  /** Whether the results of each single try still exist. Left out when they do. */
  raw?: 'kept' | 'partly' | 'gone'
  /** Every token the agents wrote in the whole session, the summaries of a full context included. `null` when that is not known for every try. */
  outputTokens: number | null
  /** A case that is absent did not run. */
  cases: Readonly<Record<string, EvalTally | undefined>>
}

/** Tries that were right, out of those that count: the finished ones and `outOfTime`, the ones that reached the time limit. */
export interface EvalScore {
  right: number
  tries: number
  /** How many of `tries` reached the time limit. */
  outOfTime: number
  unfinished: number
  cutOff: number
  notShown: number
}

export interface Evals {
  suites: readonly EvalSuite[]
  sets: readonly EvalSet[]
  runs: readonly EvalRun[]
}

/** A set's runs, newest first. */
export function runsOf(set: EvalSet, runs: readonly EvalRun[]): readonly EvalRun[] {
  return runs.filter((run) => run.set === set.id).toSorted((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt))
}

/** A run that repeats cases counts for each case, and in the total that includes repeats, never in the first one. */
export const isRepeat = (run: EvalRun) => run.repeats === true

/** Where a set stands: it has a result, is running, waits for something it names, or is planned. */
export function standingOf(
  set: EvalSet,
  runs: readonly EvalRun[]
): { state: 'results' | 'running' | 'waiting' | 'planned'; name: string; line: string } {
  if (runsOf(set, runs).length > 0) return { state: 'results', name: 'Has results', line: '' }
  if (set.pending?.some((item) => item.state === 'running'))
    return { state: 'running', name: 'Running now', line: 'The first results appear here when every case has run.' }
  if (set.waiting) return { state: 'waiting', ...set.waiting }
  return { state: 'planned', name: 'Planned', line: 'No result that counts yet.' }
}

/** Where a suite stands: as far as the furthest of its sets. */
export function suiteStanding(suite: EvalSuite, { sets, runs }: Evals) {
  const all = sets.filter((set) => set.suite === suite.id).map((set) => standingOf(set, runs))
  for (const state of ['results', 'running', 'waiting'] as const) {
    const found = all.find((standing) => standing.state === state)
    if (found) return found
  }
  return { state: 'planned', name: 'Planned', line: '' } as const
}

/** The models still on their way in a set. */
export const pendingOf = (set: EvalSet, runs: readonly EvalRun[]) =>
  (set.pending ?? []).filter((item) => !runsOf(set, runs).some((run) => run.model === item.model))

/** One line of a comparison: the same cases, in this set and in the other one. */
export interface EvalComparisonRow {
  name: string
  score: EvalScore
  other: EvalScore
}

/** The set beside the one it names, model by model, over the cases that both have a try of. */
export function comparisonOf(set: EvalSet, { sets, runs }: Pick<Evals, 'sets' | 'runs'>): EvalComparisonRow[] {
  const other = sets.find((candidate) => candidate.id === set.compare?.set)
  if (!other) return []
  const mine = runsOf(set, runs)
  const theirs = runsOf(other, runs)
  const models = [...new Set(mine.map((run) => run.model))].filter((model) => theirs.some((run) => run.model === model))
  return models.flatMap((model) => {
    const of = (all: readonly EvalRun[], repeats: boolean) =>
      all.filter((run) => run.model === model && (repeats || !isRepeat(run)))
    const row = (name: string, repeats: boolean): EvalComparisonRow[] => {
      const both = set.cases.filter(
        (item) =>
          other.cases.some(({ id }) => id === item.id) &&
          scoreOf(of(mine, repeats), [item], set.scoring).tries > 0 &&
          scoreOf(of(theirs, repeats), [item], other.scoring).tries > 0
      )
      if (both.length === 0) return []
      return [
        {
          name,
          score: scoreOf(of(mine, repeats), both, set.scoring),
          other: scoreOf(of(theirs, repeats), both, other.scoring)
        }
      ]
    }
    const again = [...mine, ...theirs].some((run) => run.model === model && isRepeat(run))
    return [...row(`${model}, first tries`, false), ...(again ? row(`${model}, all tries`, true) : [])]
  })
}

/** The tries a tally got right: a clean change approved, or a bug caught by the given score. */
function rightIn(tally: EvalTally, item: EvalCase, by: EvalScoring): number {
  return item.kind === 'clean' ? tally.tries - (tally.falseAlarms ?? 0) : (tally[by] ?? 0)
}

/** Every try that counts, of the given cases in the given runs, added up. */
export function scoreOf(runs: readonly EvalRun[], cases: readonly EvalCase[], by: EvalScoring): EvalScore {
  const score = { right: 0, tries: 0, outOfTime: 0, unfinished: 0, cutOff: 0, notShown: 0 }
  for (const run of runs) {
    for (const item of cases) {
      const tally = run.cases[item.id]
      if (!tally) continue
      score.right += rightIn(tally, item, by)
      const outOfTime = tally.outOfTime ?? 0
      score.tries += tally.tries + outOfTime
      score.outOfTime += outOfTime
      score.unfinished += tally.unfinished
      score.cutOff += tally.cutOff ?? 0
      score.notShown += tally.notShown ?? 0
    }
  }
  return score
}

/** A set's cases under their headings, the least often right first, clean changes last. */
export function groupsOf(set: EvalSet, runs: readonly EvalRun[]) {
  const share = (item: EvalCase) => {
    const score = scoreOf(runs, [item], set.scoring)
    return score.tries === 0 ? 1 : score.right / score.tries
  }
  return [...new Set(set.cases.map((item) => item.group))].map((group) => ({
    id: group,
    name: set.groups[group] ?? group,
    cases: set.cases
      .filter((item) => item.group === group)
      .toSorted((a, b) => Number(a.kind === 'clean') - Number(b.kind === 'clean') || share(a) - share(b))
  }))
}
