import {
  type AdviceUse,
  type CompletionAnswer,
  type Coverage,
  isGreen,
  NO_ADVICE_REASON,
  type RoundCount,
  type Samples,
  type UnknownFigure
} from '@harness/kernel/telemetry/statistics/answers-recorded'
import { STATISTICS_QUESTIONS } from '@harness/kernel/telemetry/statistics/questions'
import type { Figure, RunSummary } from '@harness/kernel/telemetry/statistics/summary'
import {
  STATISTICS_PERIOD_SPAN_MS,
  type StatisticsAnswer,
  type StatisticsAnswerDetail,
  type StatisticsAnswerId,
  type StatisticsBar,
  type StatisticsCell,
  type StatisticsCount,
  type StatisticsFilters,
  type StatisticsGap,
  type StatisticsPicture,
  STATISTICS_PROCESSES,
  type StatisticsProcess,
  type StatisticsProcessRuns,
  type StatisticsRow,
  type StatisticsRan,
  type StatisticsRun,
  type StatisticsTone,
  type StatisticsUnknown
} from '@vinaya/statistics'
import { countText } from '@vinaya/ui/format'
import { isVibeWork, presentVibe, type VibeMerge } from './vibe'
import { bar, durationWords, median, percent, plural, share, tokenWords } from './words'

export { median } from './words'

/**
 * The one translation from the harness's twelve Statistics answers to the picture the Statistics screens draw. A pure
 * function of run summaries, the filters and the time of reading: no I/O and no clock. The browser receives only what
 * this returns; it never counts, rounds or decides what is unknown.
 */

/** The answers the harness computes, keyed by question id. */
type Answers = { [K in StatisticsAnswerId]: ReturnType<(typeof STATISTICS_QUESTIONS)[K]['run']> }

/** One bar with the runs it was built from, so an opened answer can list them. */
type Item = { bar: StatisticsBar; runIds: readonly string[]; cells?: readonly StatisticsCell[] }

/** One answer before it is drawn: its card, the keys an opened answer lists, and the table's labels. */
type Presented = {
  answer: StatisticsAnswer
  items: Item[]
  summary: string
  keyLabel: string
  columns?: StatisticsAnswerDetail['columns']
  /** The reasons a figure of this answer is unknown, each counted once however many runs it touches. */
  unknownCount: number
}

/** Where the runs a picture read came from: each source named, reached or not. */
export type StatisticsReadSources = {
  /** The repository a run was read from, `owner/repo`, by run key; `null` when it has no remote. */
  readonly repositoryOf: (key: string) => string | null
  /** The repository's project registry rows, to name a run's project from its folder; none reads no row. */
  readonly registry?: readonly ProjectRegistryRow[]
  readonly sources: readonly { readonly name: string; readonly reached: boolean; readonly detail: string }[]
  /** The merges the Log records, by the work they name; none when this reading does not look for them. */
  readonly merges?: readonly VibeMerge[]
  /** Answers left out of the picture and of its counts, for a fixed copy taken without them. */
  readonly leaveOut?: readonly StatisticsAnswerId[]
}

// ---------------------------------------------------------------------------
// Filters

/** The process a run belongs to, from what its run start recorded; `null` when it names none the board knows. */
export function processOfRun(run: RunSummary): StatisticsProcess | null {
  // A summary stored before the process name was summarized has no such figure: a Vinaya run then shows by its version.
  const name = (run as Partial<RunSummary>).processName
  if (name?.known) {
    if (name.value === 'vinaya' || name.value === 'vinaya-strict') return 'vinaya-strict'
    if (name.value === 'superpowers') return 'superpowers'
    if (name.value === 'gsd') return 'gsd'
    return null
  }
  return run.processVersion.known ? 'vinaya-strict' : null
}

/** One row of the repository's project registry (`.vinaya/projects.md`): a project and the path it covers. */
export type ProjectRegistryRow = { readonly project: string; readonly path: string }

/** The segments of a registry or folder path: `.` and empty parts are no segment, so the root has none. */
const segmentsOf = (path: string): string[] =>
  path
    .replace(/\\/g, '/')
    .split('/')
    .filter((s) => s !== '' && s !== '.')

/**
 * The rows of a registry file's table: the `Project` and `Path` columns, the path's backticks removed. Read here for
 * its shape alone; the kernel never imports the process's own parser.
 */
export function parseProjectRegistry(markdown: string): ProjectRegistryRow[] {
  const rows: ProjectRegistryRow[] = []
  let columns: { project: number; path: number } | null = null
  for (const line of markdown.split('\n')) {
    if (!line.trim().startsWith('|')) {
      columns = null
      continue
    }
    const cells = line
      .trim()
      .replace(/^\|/, '')
      .replace(/\|$/, '')
      .split('|')
      .map((c) => c.trim())
    if (columns === null) {
      const project = cells.findIndex((c) => c.toLowerCase() === 'project')
      const path = cells.findIndex((c) => c.toLowerCase() === 'path')
      if (project >= 0 && path >= 0) columns = { project, path }
      continue
    }
    const name = cells[columns.project]
    const path = cells[columns.path]?.replace(/`/g, '').trim()
    if (!name || !path || /^[-: ]+$/.test(name)) continue
    rows.push({ project: name, path })
  }
  return rows
}

/**
 * The project a run belongs to: its recorded project names when it has any, else the registry row whose path is the
 * longest whole-segment prefix of its recorded folder (a `.` row covers every folder), else unknown with the reason.
 */
export function projectsOfRun(run: RunSummary, registry: readonly ProjectRegistryRow[]): Figure<readonly string[]> {
  const recorded = (run as Partial<RunSummary>).projects
  if (recorded?.known && recorded.value.length > 0) return recorded
  const folder = (run as Partial<RunSummary>).folder
  if (!folder?.known)
    return { known: false, reason: recorded?.known === false ? recorded.reason : 'no project recorded' }
  const parts = segmentsOf(folder.value)
  let best: { project: string; length: number } | null = null
  for (const row of registry) {
    const prefix = segmentsOf(row.path)
    if (prefix.length > parts.length || !prefix.every((s, i) => s === parts[i])) continue
    if (best === null || prefix.length > best.length) best = { project: row.project, length: prefix.length }
  }
  return best === null
    ? { known: false, reason: 'the recorded folder is under no registered project' }
    : { known: true, value: [best.project] }
}

/** Whether the run started inside the period. */
function inPeriod(run: RunSummary, period: StatisticsFilters['period'], nowMs: number): boolean {
  const span = STATISTICS_PERIOD_SPAN_MS[period]
  if (span === null) return true
  if (!run.startedAt.known) return false
  const started = Date.parse(run.startedAt.value)
  return Number.isFinite(started) && started >= nowMs - span
}

/** The runs `filters` keeps: not written by a test file, started inside the period, of the chosen process, and of the chosen project when one is. */
export function filterRuns(
  summaries: readonly RunSummary[],
  filters: StatisticsFilters,
  nowMs: number,
  registry: readonly ProjectRegistryRow[] = []
): RunSummary[] {
  return summaries.filter((run) => {
    if (run.testFile !== undefined || !inPeriod(run, filters.period, nowMs)) return false
    if (processOfRun(run) !== filters.process) return false
    if (!filters.project) return true
    const projects = projectsOfRun(run, registry)
    return projects.known && projects.value.includes(filters.project)
  })
}

/** The projects the runs of the period name, distinct and sorted; a run with an unknown project adds none. */
export function projectsInPeriod(
  summaries: readonly RunSummary[],
  period: StatisticsFilters['period'],
  nowMs: number,
  registry: readonly ProjectRegistryRow[]
): string[] {
  const names = new Set<string>()
  for (const run of summaries) {
    if (run.testFile !== undefined || !inPeriod(run, period, nowMs)) continue
    const projects = projectsOfRun(run, registry)
    if (projects.known) for (const name of projects.value) names.add(name)
  }
  return [...names].sort()
}

/** How many runs of each process start inside the period: what the process chips count beside each name. */
export function processRunsOf(
  summaries: readonly RunSummary[],
  period: StatisticsFilters['period'],
  nowMs: number
): StatisticsProcessRuns {
  const runs = { 'vinaya-strict': 0, superpowers: 0, gsd: 0 }
  for (const process of STATISTICS_PROCESSES) {
    runs[process] = filterRuns(summaries, { repository: null, period, process }, nowMs).length
  }
  return runs
}

/**
 * What an unknown figure is counted in: the runs it names, or the seats when it is a seat's figure. A figure that names
 * neither is not counted, so a card never says "runs" for something that is not a run.
 */
function unitOf(figure: string): { unit: 'run' | 'seat'; key: string } | null {
  const run = /^run ([^.]+)/.exec(figure) ?? /, run (\S+)$/.exec(figure)
  if (run) return { unit: 'run', key: run[1] as string }
  const seat = /^seat ([^.]+)/.exec(figure)
  if (seat) return { unit: 'seat', key: seat[1] as string }
  return null
}

/**
 * An unknown figure's name without its run id, model, round number, seat's unit, check name or process version: what a
 * card calls it, so one figure missing on many runs, checks or versions is one gap.
 */
function figureName(figure: string): string {
  return (
    figure
      .replace(/, run .+$/, '')
      .replace(/^run [^.]+\.?/, '')
      .replace(/^round \d+\.?/, 'round ')
      .replace(/^unit .+ seat ([^.]+)\./, '$1 ')
      .replace(/^check .+\.(?=[a-zA-Z]+$)/, 'check ')
      .replace(/^version \S+\.(?=[a-zA-Z]+$)/, '')
      .replace(/^agentTime\.(.+)$/, 'agent time of the $1')
      .replace(/^.+\.(?=[a-zA-Z]+$)/, '')
      .trim() || 'model'
  )
}

type UnknownGroup = { what: string; why: string; count: number; unit: 'run' | 'seat' | null; keys: Set<string> }

/** A reason without the numbers it carries ("2 pause(s) not ended"), so one reason counted on many runs is one. */
function reasonKey(reason: string): string {
  return reason.replace(/\d+/g, '#')
}

/**
 * `unknowns` grouped by the figure they leave unknown and the reason it is unknown, most touched first. Reasons that
 * differ only by the number they carry ("2 pause(s) not ended", "1 pause(s) not ended") are one reason, shown as its
 * most common wording; a figure missing for two different reasons is two groups, each with its own reason.
 */
function groupUnknowns(unknowns: readonly UnknownFigure[]): UnknownGroup[] {
  const groups = new Map<string, UnknownGroup & { reasons: Map<string, number> }>()
  for (const u of unknowns) {
    const what = figureName(u.figure)
    const unit = unitOf(u.figure)
    const groupKey = `${what}\u0000${reasonKey(u.reason)}`
    const group = groups.get(groupKey) ?? {
      what,
      why: u.reason,
      count: 0,
      unit: unit?.unit ?? null,
      keys: new Set<string>(),
      reasons: new Map<string, number>()
    }
    group.count += 1
    group.reasons.set(u.reason, (group.reasons.get(u.reason) ?? 0) + 1)
    if (unit && unit.unit === group.unit) group.keys.add(unit.key)
    else group.unit = null
    groups.set(groupKey, group)
  }
  return [...groups.values()]
    .map(({ reasons, ...group }) => ({
      ...group,
      why: [...reasons.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0] ?? group.why
    }))
    .sort((a, b) => b.count - a.count || a.what.localeCompare(b.what))
}

/**
 * How many reasons an answer gives for a figure it cannot read, each once however many runs it touches: a figure with
 * the reason it is unknown, from the ones the answer names itself and the ones its coverage lists, a pair named in
 * both counted once. What the strip adds up.
 */
function reasonsIn(unknowns: readonly UnknownFigure[], named: readonly StatisticsUnknown[] = []): number {
  const key = (what: string, why: string) =>
    `${what.toLowerCase().replace(/[^a-z]/g, '')}:${reasonKey(why)
      .toLowerCase()
      .replace(/[^a-z#]/g, '')}`
  return new Set([
    ...named.map((u) => key(u.what, u.why)),
    ...groupUnknowns(unknowns).map((g) => key(humanFigure(g.what), g.why))
  ]).size
}

/** The unknowns a card lists: one per figure and reason, named without a run id, at most `limit`. Every one reaches the strip. */
function unknownsOf(unknowns: readonly UnknownFigure[], limit = 2): StatisticsUnknown[] {
  return groupUnknowns(unknowns)
    .slice(0, limit)
    .map(({ what, why, unit, keys }) => ({
      what: unit !== null && keys.size > 1 ? `${humanFigure(what)} · ${plural(keys.size, unit)}` : humanFigure(what),
      why
    }))
}

/** A harness figure name in words: `roundsToGreen` reads `rounds to green`. */
function humanFigure(name: string): string {
  return name
    .replace(/Ms$/, '')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .replace(/^./, (c) => c.toUpperCase())
}

/** What the strip's unknown count counts. */
const UNKNOWN_HINT = 'Each reason a figure could not be read, counted once however many runs it touches'

function coverageWords(coverage: Coverage, tail: string): string {
  return `${plural(coverage.runsUsed, 'run')}${tail ? ` · ${tail}` : ''}`
}

function roundsOf(rounds: readonly RoundCount[]): number[] {
  return rounds.flatMap((r) => Array.from({ length: r.runs }, () => r.round))
}

function roundsWords(rounds: number | null): string {
  return rounds === null ? 'rounds unknown' : plural(rounds, 'round')
}

function samplesOf(samples: Samples): number[] {
  return samples.values.known ? [...samples.values.value] : []
}

/** Green in round 1, round 2, and round 3 or later. */
function roundCells(rounds: readonly RoundCount[]): [number, number, number] {
  const cells: [number, number, number] = [0, 0, 0]
  for (const r of rounds) {
    const index = r.round <= 1 ? 0 : r.round === 2 ? 1 : 2
    cells[index] += r.runs
  }
  return cells
}

function text(value: string, tone: StatisticsTone = 'foreground'): StatisticsCell {
  return { kind: 'text', text: value, tone }
}

type Face = Pick<StatisticsAnswer, 'cardLabel' | 'segments' | 'line'>

/** What a card draws of an answer beside its figure; what the Log cannot give is left out, never written as zero. */
const face = (answer: StatisticsAnswer, { cardLabel, segments, line }: Face): StatisticsAnswer => ({
  ...answer,
  ...(cardLabel ? { cardLabel } : {}),
  ...(segments && segments.some((s) => s.share > 0) ? { segments } : {}),
  ...(line ? { line } : {})
})

const segment = (part: number, whole: number, tone: StatisticsTone = 'primary') => ({
  share: share(part, whole),
  tone
})

const sentence = (words: string): string => words.replace(/^./, (c) => c.toUpperCase())

/** A seat in words: `code-reviewer` reads `code review`, `developer` reads `developers`. */
const seatWords = (seat: string): string =>
  seat === 'code-reviewer' ? 'code review' : seat === 'developer' ? 'developers' : seat.replace(/-/g, ' ')

function card(
  id: StatisticsAnswerId,
  figure: string | null,
  figureLabel: string,
  items: readonly Item[],
  unknowns: StatisticsUnknown[],
  coverage: string,
  figureTone: StatisticsTone = figure === null ? 'muted' : 'foreground'
): StatisticsAnswer {
  const question = STATISTICS_QUESTIONS[id]
  return {
    id,
    number: id === 'confidence' ? 'Q11' : id === 'advisor' ? 'Q12' : `Q${question.number}`,
    question: question.title,
    figure,
    figureLabel,
    figureTone,
    bars: items.slice(0, 5).map((i) => i.bar),
    unknowns,
    note: null,
    coverage
  }
}

// ---------------------------------------------------------------------------
// The twelve answers

function q1(a: CompletionAnswer, used: readonly RunSummary[]): Presented {
  const green = used.filter(isGreen).length
  const takenOver = used.filter((r) => !isGreen(r) && r.sweptBecause?.startsWith('continued as run')).length
  const items = [...a.models]
    .sort((x, y) => y.started.count - x.started.count || (x.model < y.model ? -1 : 1))
    .map((m): Item => {
      const escalated = m.escalated.count
      const time = median(samplesOf(m.timeToGreenMs))
      return {
        bar: bar(
          m.model,
          `${m.green.count} of ${m.started.count} green${escalated > 0 ? ` · ${escalated} escalated` : ''}`,
          share(m.green.count, m.started.count),
          escalated > 0 ? 'warning' : 'success'
        ),
        runIds: m.started.runIds,
        cells: [
          text(String(m.started.count)),
          text(String(m.green.count), 'success'),
          text(String(m.paused.count), 'muted'),
          text(String(escalated), escalated > 0 ? 'warning' : 'muted'),
          { kind: 'rounds', counts: roundCells(m.roundsToGreen) },
          text(time === null ? 'unknown' : durationWords(time), 'muted')
        ]
      }
    })
  const answer = card(
    'q1',
    `${green}/${a.coverage.runsUsed}`,
    'runs went green',
    items,
    unknownsOf(a.coverage.unknowns),
    coverageWords(a.coverage, 'per model used')
  )
  const missed = used.length - green
  const line =
    missed === 0
      ? 'Every run went green'
      : takenOver === missed
        ? `The other ${countText(missed)} ${missed === 1 ? 'was' : 'were'} taken over by a later run`
        : takenOver > 0
          ? `${countText(missed)} did not, ${countText(takenOver)} of them taken over by a later run`
          : `${countText(missed)} did not go green`
  const drawn = face(answer, {
    segments: [segment(green, used.length, 'success'), segment(missed, used.length, 'muted')],
    line
  })
  return {
    answer:
      takenOver === 0
        ? drawn
        : {
            ...drawn,
            note: {
              lead: `${countText(takenOver)} of the ${countText(used.length - green)} not green`,
              text: 'were taken over by a later run of the same task'
            }
          },
    items,
    summary:
      'Runs started and finished per model, as each seat recorded it. A run counts under every model one of its seats used, so the rows add up to more than the runs read.',
    keyLabel: 'Model',
    columns: [
      { label: 'Started', kind: 'value' },
      { label: 'Green', kind: 'value' },
      { label: 'Paused', kind: 'value' },
      { label: 'Escalated', kind: 'value' },
      { label: 'Green in round 1, 2, 3 or later', kind: 'wide' },
      { label: 'Median time to green', kind: 'end' }
    ],
    unknownCount: reasonsIn(a.coverage.unknowns)
  }
}

function q2(a: Answers['q2']): Presented {
  const verdicts = a.seats.reduce((s, seat) => s + seat.verdictsRead, 0)
  const sentBack = a.seats.reduce((s, seat) => s + seat.changesRequested, 0)
  const items = a.seats.map(
    (seat): Item => ({
      bar: bar(
        seat.seat,
        `${seat.changesRequested} of ${seat.verdictsRead} sent back`,
        share(seat.changesRequested, seat.verdictsRead),
        'destructive'
      ),
      runIds: seat.runIds
    })
  )
  const perSeat = a.seats.find((s) => !s.findingsBySeverity.known)?.findingsBySeverity
  const unknowns = [
    ...(perSeat && !perSeat.known ? [{ what: 'Findings by severity, per seat', why: perSeat.reason }] : []),
    ...unknownsOf(a.coverage.unknowns, 1)
  ]
  const bySeat = a.seats.map(
    (seat, at) =>
      `${seatWords(seat.seat)} ${at === 0 ? 'sent back ' : ''}${countText(seat.changesRequested)} of ${countText(seat.verdictsRead)}`
  )
  return {
    answer: face(
      card(
        'q2',
        verdicts > 0 ? percent(sentBack, verdicts) : null,
        verdicts > 0 ? `of ${plural(verdicts, 'final round verdict')} asked for changes` : 'no verdict recorded',
        items,
        unknowns,
        coverageWords(a.coverage, plural(verdicts, 'verdict'))
      ),
      { segments: [segment(sentBack, verdicts, 'destructive')], line: sentence(bySeat.join(', ')) }
    ),
    items,
    summary:
      'Each review seat’s last verdict in each round, and how many asked for changes. A verdict replaced later in its round, and a review repeated after its round closed, are not counted. A seat is named as the run recorded it; findings that name no seat are counted apart.',
    keyLabel: 'Seat',
    unknownCount: reasonsIn(a.coverage.unknowns) + (perSeat && !perSeat.known ? 1 : 0)
  }
}

const knownValue = (f: Figure<number>): number | null => (f.known ? f.value : null)

function q3(a: Answers['q3']): Presented {
  const perUnit: number[] = []
  // A seat's bar adds only the tasks where that seat recorded every token figure, and names how many it left out: a
  // task with an unknown figure is never added as a smaller total. A seat with no complete task is drawn as unknown.
  const perSeat = new Map<string, { tokens: number; complete: number; leftOut: number; runIds: Set<string> }>()
  let costUnknown = 0
  for (const unit of a.units) {
    let unitTotal = 0
    let complete = true
    for (const seat of unit.seats) {
      const input = knownValue(seat.inputTokens)
      const output = knownValue(seat.outputTokens)
      // Input includes the cache reads, so they are asked for and never added a second time.
      const seatComplete = input !== null && output !== null && seat.cacheReadTokens.known
      const sum = (input ?? 0) + (output ?? 0)
      const acc = perSeat.get(seat.seat) ?? { tokens: 0, complete: 0, leftOut: 0, runIds: new Set() }
      if (seatComplete) {
        unitTotal += sum
        acc.tokens += sum
        acc.complete += 1
        for (const id of seat.runIds) acc.runIds.add(id)
      } else {
        complete = false
        acc.leftOut += 1
      }
      perSeat.set(seat.seat, acc)
      if (!seat.cost.known) costUnknown += 1
    }
    if (complete && unit.seats.length > 0) perUnit.push(unitTotal)
  }
  const all = [...perSeat.values()].reduce((s, v) => s + v.tokens, 0)
  const leftOut = [...perSeat.values()].reduce((s, v) => s + v.leftOut, 0)
  const items = [...perSeat.entries()]
    .sort((x, y) => Number(x[1].complete === 0) - Number(y[1].complete === 0) || y[1].tokens - x[1].tokens)
    .map(
      ([seat, v]): Item => ({
        bar:
          v.complete === 0
            ? { label: seat, value: 'unknown', share: null, tone: 'muted', state: 'unknown' }
            : bar(
                seat,
                v.leftOut > 0 ? `${tokenWords(v.tokens)} · ${v.leftOut} left out` : tokenWords(v.tokens),
                share(v.tokens, all)
              ),
        runIds: [...v.runIds].sort()
      })
    )
  const mid = median(perUnit)
  const unknowns: StatisticsUnknown[] = [
    ...(leftOut > 0
      ? [
          {
            what: `Tokens of ${plural(leftOut, 'seat on a task', 'seats on tasks')}`,
            why: 'the seat recorded no input, output or cache-read count there, so its bar leaves the task out'
          }
        ]
      : []),
    ...(costUnknown > 0
      ? [{ what: `Cost in money for ${plural(costUnknown, 'seat')}`, why: 'some of their turns recorded no price' }]
      : []),
    ...unknownsOf(
      a.coverage.unknowns.filter((u) => !u.figure.endsWith('.cost')),
      1
    )
  ]
  const spent = [...perSeat.entries()].filter(([, v]) => v.complete > 0).sort((x, y) => y[1].tokens - x[1].tokens)
  const spentWords = spent.map(
    ([seat, v], at) => `${seatWords(seat)} ${at === 0 ? `used ${tokenWords(v.tokens)} in all` : tokenWords(v.tokens)}`
  )
  return {
    answer: face(
      card(
        'q3',
        mid === null ? null : tokenWords(mid),
        'tokens for the median task, all seats, cache reads included',
        items,
        unknowns,
        coverageWords(a.coverage, `${perUnit.length} of ${plural(a.units.length, 'task')} recorded every seat`)
      ),
      {
        cardLabel: 'tokens for the median task',
        segments: spent.map(([, v], at) => segment(v.tokens, all, at === 0 ? 'primary' : 'muted')),
        line: sentence(spentWords.join(', '))
      }
    ),
    items,
    summary:
      'Tokens per task and seat (input, with its cache reads, and output), added over the task’s runs. A task’s total counts only when every seat recorded its usage.',
    keyLabel: 'Seat',
    unknownCount: reasonsIn(a.coverage.unknowns)
  }
}

/**
 * A run's clock time from its start to its end, everything in it counted; `null` for a run the sweep closed, whose end
 * is not its own. The recorded total is not used: some runs record their rounds alone, others their whole length.
 */
function lengthOfRun(run: RunSummary): number | null {
  if (!run.startedAt.known || !run.endedAt.known || run.sweptBecause !== undefined) return null
  const length = Date.parse(run.endedAt.value) - Date.parse(run.startedAt.value)
  return Number.isFinite(length) && length >= 0 ? length : null
}

function q4(a: Answers['q4'], used: readonly RunSummary[]): Presented {
  const totals = used.map(lengthOfRun).filter((ms): ms is number => ms !== null)
  // Most runs never pause: their zeros would make the middle value zero and hide what a pause costs.
  const paused = new Set(used.filter((r) => r.pauses > 0).map((r) => (r.runId.known ? r.runId.value : r.traceId)))
  const waits = a.runs.flatMap((r) => (paused.has(r.runId) && r.waitedMs.known ? [r.waitedMs.value] : []))
  const parts = [
    { label: 'agents working', values: a.runs.flatMap((r) => (r.agentClockMs.known ? [r.agentClockMs.value] : [])) },
    { label: 'checks', values: a.runs.flatMap((r) => (r.checkTime.known ? [r.checkTime.value.summedMs] : [])) },
    { label: 'paused', values: waits }
  ].map((p) => ({ ...p, mid: median(p.values) }))
  const whole = parts.reduce((s, p) => s + (p.mid ?? 0), 0)
  const runIds = a.runs.map((r) => r.runId)
  const items = parts.map(
    (p): Item => ({
      bar:
        p.mid === null
          ? { label: p.label, value: 'unknown', share: null, tone: 'muted', state: 'unknown' }
          : p.label === 'paused'
            ? bar(
                p.label,
                `${durationWords(p.mid)} · ${countText(paused.size)} of ${plural(used.length, 'run')} paused`,
                share(p.mid, whole),
                'muted'
              )
            : bar(p.label, durationWords(p.mid), share(p.mid, whole)),
      runIds: p.label === 'paused' ? runIds.filter((id) => paused.has(id)) : runIds
    })
  )
  const mid = median(totals)
  const [working, checking] = parts
  const timeWords = [
    working?.mid === null || working === undefined ? null : `agents work ${durationWords(working.mid)}`,
    checking?.mid === null || checking === undefined ? null : `checks take ${durationWords(checking.mid)}`
  ].filter((words) => words !== null)
  return {
    answer: face(
      card(
        'q4',
        mid === null ? null : durationWords(mid),
        'median run, start to end, pauses and merge wait included',
        items,
        unknownsOf(a.coverage.unknowns),
        coverageWords(a.coverage, 'overlapping agents counted once')
      ),
      {
        cardLabel: 'for the median run, start to end',
        segments: mid === null ? [] : [segment(working?.mid ?? 0, mid), segment(checking?.mid ?? 0, mid, 'muted')],
        line: sentence(timeWords.join(', '))
      }
    ),
    items,
    summary:
      'The middle value of each part on its own, so the parts do not add up to the whole: agents working (overlapping seats counted once), checks running, and pauses, over the runs that paused. A run that never wrote its own end is left out of the whole.',
    keyLabel: 'Part',
    unknownCount: reasonsIn(a.coverage.unknowns)
  }
}

type ResultCounts = readonly { readonly result: string; readonly count: number }[]
/** The results of a check that gave no answer about the change. Any other result that is not a pass is a failure. */
const UNJUDGED_RESULTS: ReadonlySet<string> = new Set([
  'action_required',
  'cancelled',
  'error',
  'invalid_input',
  'neutral',
  'skip',
  'skipped',
  'stale',
  'startup_failure',
  'timed_out',
  'timeout',
  'unavailable_dependency',
  'wait'
])
const failedIn = (counts: ResultCounts): number =>
  counts.reduce((sum, c) => sum + (UNJUDGED_RESULTS.has(c.result) ? 0 : c.count), 0)

/** The checks that did not pass and did not fail either, said beside the failures; `null` when there are none. */
function unjudgedNote(counts: ResultCounts): StatisticsAnswer['note'] {
  const others = counts.reduce((sum, c) => sum + c.count, 0) - failedIn(counts)
  return others === 0
    ? null
    : {
        lead: `${countText(others)} more`,
        text: 'were cancelled, timed out or gave no answer: not counted as failures'
      }
}

function q5(a: Answers['q5']): Presented {
  const failures = a.checkFailures.known ? failedIn(a.checkFailures.value.byResult) : null
  const resolved = a.findingsResolved.known ? a.findingsResolved.value.count : null
  const reverts = a.escapes.known ? a.escapes.value.reverts : null
  const whole = (failures ?? 0) + (resolved ?? 0) + (reverts ?? 0)
  const entry = (label: string, value: number | null, tone: StatisticsTone, runIds: readonly string[]): Item => ({
    bar:
      value === null
        ? { label, value: 'unknown', share: null, tone: 'muted', state: 'unknown' }
        : bar(label, String(value), share(value, whole), tone),
    runIds
  })
  const items = [
    entry('check failures', failures, 'destructive', a.checkFailures.known ? a.checkFailures.value.runIds : []),
    entry(
      'findings gone a round later',
      resolved,
      'success',
      a.findingsResolved.known ? a.findingsResolved.value.runIds : []
    ),
    entry('escapes: reverts', reverts, 'warning', a.escapes.known ? a.escapes.value.runIds : [])
  ]
  const unknowns: StatisticsUnknown[] = []
  if (!a.findingsResolved.known) unknowns.push({ what: 'Findings gone a round later', why: a.findingsResolved.reason })
  if (!a.escapes.known) unknowns.push({ what: 'Escapes', why: a.escapes.reason })
  if (!a.checkFailures.known) unknowns.push({ what: 'Check failures', why: a.checkFailures.reason })
  // The headline adds the two catches only when both are known; with one unknown it names the known one alone.
  const [figure, figureLabel] =
    failures !== null && resolved !== null
      ? [countText(failures + resolved), 'failed checks, and findings gone a round later']
      : failures !== null
        ? [String(failures), 'failed checks; findings gone a round later unknown']
        : resolved !== null
          ? [String(resolved), 'findings gone a round later; failed checks unknown']
          : [null, 'failed checks, and findings gone a round later']
  const caught = [
    failures === null ? null : `${plural(failures, 'failed check')}`,
    resolved === null ? null : `${plural(resolved, 'finding')} gone`
  ].filter((words) => words !== null)
  return {
    answer: face(
      {
        ...card('q5', figure, figureLabel, items, unknowns, coverageWords(a.coverage, '')),
        ...(a.checkFailures.known ? { note: unjudgedNote(a.checkFailures.value.byResult) } : {})
      },
      {
        ...(failures !== null && resolved !== null
          ? { cardLabel: 'things caught: failed checks and findings gone a round later' }
          : {}),
        segments: [segment(failures ?? 0, whole, 'destructive'), segment(resolved ?? 0, whole, 'success')],
        line: caught.join(', ')
      }
    ),
    items,
    summary:
      'What the runs caught before merge, and what escaped after it. A finding counts once the next review round no longer raises it, which does not prove the change fixed it.',
    keyLabel: 'Catch',
    unknownCount: unknowns.length
  }
}

function checkItems(checks: Answers['q6']['checks'], tone: StatisticsTone, withVersion: boolean): Item[] {
  const total = checks.reduce((s, c) => s + failedIn(c.byResult), 0)
  // A check that was only ever cancelled or timed out has no failure to show.
  return checks
    .filter((c) => !c.failures.known || failedIn(c.byResult) > 0)
    .sort((x, y) => failedIn(y.byResult) - failedIn(x.byResult))
    .map((c): Item => {
      const n = c.failures.known ? failedIn(c.byResult) : null
      const version =
        withVersion && c.versions.length > 0
          ? ` · ${c.versions.map((v) => (/^\d/.test(v) ? `v${v}` : v)).join(', ')}`
          : ''
      return {
        bar:
          n === null
            ? { label: c.check, value: 'unknown', share: null, tone: 'muted', state: 'unknown' }
            : bar(c.check, `${plural(n, 'failure')}${version}`, share(n, total), tone),
        runIds: c.runIds
      }
    })
}

function q6(a: Answers['q6']): Presented {
  const items = checkItems(a.checks, 'destructive', false)
  const total = a.checks.reduce((s, c) => s + failedIn(c.byResult), 0)
  const top = items[0]
  const topCount = top ? Number.parseInt(top.bar.value, 10) : 0
  const unknowns: StatisticsUnknown[] = []
  if (!a.correctionTimeMs.known) unknowns.push({ what: 'Time to fix a failure', why: a.correctionTimeMs.reason })
  if (!a.falseRejections.known) unknowns.push({ what: 'False rejections', why: a.falseRejections.reason })
  const ran = a.ran.value.known ? a.ran.value.value : null
  const passed = a.passed.value.known ? a.passed.value.value : null
  const next = items[1]
  return {
    answer: face(
      {
        ...card(
          'q6',
          top && total > 0 ? top.bar.label : null,
          top && total > 0 ? `${topCount} of ${plural(total, 'check failure')}` : 'no check failure recorded',
          items,
          unknowns,
          ran === null
            ? coverageWords(a.coverage, '')
            : `${plural(a.ran.runIds.length, 'run')} ran checks · ${countText(ran)} ran${passed === null ? '' : `, ${countText(passed)} passed`}`
        ),
        note: unjudgedNote(a.checks.flatMap((c) => c.byResult))
      },
      top && total > 0
        ? {
            cardLabel: `fails most: ${countText(topCount)} of ${plural(total, 'failure')}`,
            segments: [segment(topCount, total, 'destructive')],
            ...(next ? { line: `Next, ${next.bar.label}: ${next.bar.value}` } : {})
          }
        : {}
    ),
    items,
    summary:
      'Failures by check, as each run’s checks recorded them, and how many checks ran and passed. A check that was cancelled, timed out or gave no answer is not a failure.',
    keyLabel: 'Check',
    unknownCount: reasonsIn(a.coverage.unknowns, unknowns)
  }
}

function q7(a: Answers['q7']): Presented {
  const changed = a.changed.known ? a.changed.value : null
  const items: Item[] = (changed?.checks ?? []).map((c) => ({
    bar: bar(c.check, plural(c.count, 'commit'), share(c.count, changed?.commitsRead ?? 0), 'warning'),
    runIds: c.runIds
  }))
  const unknowns: StatisticsUnknown[] = a.changed.known ? [] : [{ what: 'Changed CI results', why: a.changed.reason }]
  return {
    answer: face(
      card(
        'q7',
        changed === null ? null : String(changed.commits),
        'commits passed CI after failing, with no new commit',
        items,
        unknowns,
        coverageWords(a.coverage, '')
      ),
      a.changed.known
        ? {
            line: `of ${plural(a.changed.value.commitsRead, 'commit')} with a CI result`,
            segments: [segment(a.changed.value.commits, a.changed.value.commitsRead, 'warning')]
          }
        : { cardLabel: 'whether a check passes on code it failed', line: sentence(a.changed.reason) }
    ),
    items,
    summary:
      'A check that failed in CI and passed later on the same commit. It does not show that any other check is deterministic: CI is read again only when its result changes. Vinaya Checks and vinaya check also read the pull request’s text, so their changes are left out.',
    keyLabel: 'Check',
    unknownCount: unknowns.length
  }
}

const REPEAT_RULE_WORDS = {
  same_finding: 'same finding, not fixed',
  fixed_finding_returned: 'fixed finding came back'
} as const

function q8(a: Answers['q8'], usedCount: number): Presented {
  const stops = a.stops.count
  const items: Item[] = a.byRule.map(({ rule, runs }) => ({
    bar: bar(REPEAT_RULE_WORDS[rule], plural(runs.count, 'run'), share(runs.count, usedCount), 'destructive'),
    runIds: runs.runIds
  }))
  const repeated = a.repeated.known ? a.repeated.value : null
  items.push(
    repeated === null
      ? {
          bar: { label: 'findings seen again', value: 'not recorded', share: null, tone: 'muted', state: 'unknown' },
          runIds: []
        }
      : {
          bar: bar(
            `findings seen again, in ${plural(repeated.runsRecorded, 'run')} that record them`,
            plural(repeated.findings, 'finding'),
            share(repeated.runIds.length, repeated.runsRecorded),
            'warning'
          ),
          runIds: repeated.runIds
        }
  )
  const unknowns: StatisticsUnknown[] = a.repeated.known
    ? []
    : [{ what: 'Findings seen again', why: a.repeated.reason }]
  return {
    answer: face(
      card(
        'q8',
        String(stops),
        'runs stopped on a finding not fixed or come back',
        items,
        unknowns,
        coverageWords(a.coverage, '')
      ),
      { segments: [segment(stops, usedCount, 'destructive')], line: `of ${plural(usedCount, 'run')}` }
    ),
    items,
    summary:
      'Runs the loop stopped because a finding was not fixed, or was fixed and came back. Findings seen again are blocking findings still open a round later, or resolved and open again, in runs that record a finding’s identity; a resolved one that returns in other words reads as new.',
    keyLabel: 'Stop or finding',
    unknownCount: unknowns.length
  }
}

function q9(a: Answers['q9']): Presented {
  const most = a.versions.reduce((m, v) => Math.max(m, v.runs.count), 0)
  // The versions with the most runs come first: a version with one or two runs says little.
  const items = [...a.versions]
    .sort((x, y) => y.runs.count - x.runs.count)
    .map((v): Item => {
      const rounds = median(roundsOf(v.roundsToGreen))
      return {
        bar: bar(v.version, `${plural(v.runs.count, 'run')} · ${roundsWords(rounds)}`, share(v.runs.count, most)),
        runIds: v.runs.runIds
      }
    })
  const unmet = a.versions.find((v) => !v.unmetObjectives.known)?.unmetObjectives
  const unknowns: StatisticsUnknown[] = unmet && !unmet.known ? [{ what: 'Unmet objectives', why: unmet.reason }] : []
  const unnamed = a.coverage.runsUsed - a.versions.reduce((s, v) => s + v.runs.count, 0)
  if (unnamed > 0) unknowns.push({ what: `Version of ${plural(unnamed, 'run')}`, why: 'the run recorded none' })
  const busiest = items[0]
  return {
    answer: face(
      card(
        'q9',
        a.versions.length > 0 ? String(a.versions.length) : null,
        a.versions.length === 1 ? 'process version seen' : 'process versions seen',
        items,
        unknowns,
        coverageWords(a.coverage, 'median rounds to green')
      ),
      busiest
        ? {
            segments: [segment(most, a.coverage.runsUsed)],
            line: `${busiest.bar.label} ran most: ${busiest.bar.value.replace(' · ', ', ')}`
          }
        : {}
    ),
    items,
    summary: 'Runs by the process version they started on, most runs first, with the median round each went green in.',
    keyLabel: 'Version',
    unknownCount: reasonsIn(a.coverage.unknowns, unknowns)
  }
}

const BAND_LABEL: Record<string, string> = {
  'at most 3': '3 files or fewer',
  '4 to 10': '4 to 10 files',
  '11 or more': '11 files or more'
}

function q10(a: Answers['q10'], used: readonly RunSummary[]): Presented {
  const greens = a.bands.reduce((s, b) => s + b.runs.count, 0)
  let figure: string | null = null
  let figureLabel = 'no band has enough runs yet'
  let figureBand = ''
  const measured: { label: string; runs: number; rounds: number | null }[] = []
  const items = a.bands.map((b): Item => {
    const label = BAND_LABEL[b.band] ?? b.band
    if (b.sample === 'insufficient') {
      return {
        bar: { label, value: `${plural(b.runs.count, 'run')} · too few`, share: null, tone: 'muted', state: 'too-few' },
        runIds: b.runs.runIds
      }
    }
    const rounds = median(roundsOf(b.roundsToGreen))
    if (figure === null && rounds !== null) {
      figure = plural(rounds, 'round')
      figureLabel = `median, at ${label}`
      figureBand = label
    }
    measured.push({ label, runs: b.runs.count, rounds })
    return {
      bar: bar(
        label,
        `${plural(b.runs.count, 'run')} · ${roundsWords(rounds)}`,
        share(b.runs.count, greens),
        rounds !== null && rounds <= 1 ? 'success' : 'warning'
      ),
      runIds: b.runs.runIds
    }
  })
  const unbanded = used.filter(isGreen).length - greens
  const unknowns: StatisticsUnknown[] =
    unbanded > 0
      ? [
          {
            what: `Size of ${plural(unbanded, 'green run')}`,
            why: 'the green round recorded no count of changed files'
          }
        ]
      : []
  const thin = a.bands.some((b) => b.sample === 'insufficient')
  const presented = card(
    'q10',
    figure,
    figureLabel,
    items,
    unknowns,
    `${plural(greens, 'green run')} · a band needs 5 runs`
  )
  const others = measured.filter((b) => b.label !== figureBand && b.rounds !== null)
  const drawn = face(presented, {
    ...(figureBand ? { cardLabel: `to green, at ${figureBand}` } : {}),
    segments: measured.map((b) => segment(b.runs, greens, b.rounds !== null && b.rounds <= 1 ? 'success' : 'warning')),
    line: others.length
      ? others.map((b) => `At ${b.label}, ${roundsWords(b.rounds)}`).join('. ')
      : 'A band needs 5 runs'
  })
  return {
    answer: thin
      ? { ...drawn, note: { lead: 'Too few runs', text: 'a band needs 5 runs before it gets a figure' } }
      : drawn,
    items,
    summary:
      'Green runs banded by how many files the green round changed, with the median round each band went green in. A band of fewer than 5 runs shows its count and no figure.',
    keyLabel: 'Band',
    unknownCount: reasonsIn(a.coverage.unknowns)
  }
}

const CONFIDENT = 80

function q11(a: Answers['confidence']): Presented {
  const read = a.rounds.filter((r) => r.confidence.known && r.allApproved.known)
  const groups = [
    {
      label: `${CONFIDENT} or more`,
      rounds: read.filter((r) => (r.confidence as { value: number }).value >= CONFIDENT)
    },
    { label: `under ${CONFIDENT}`, rounds: read.filter((r) => (r.confidence as { value: number }).value < CONFIDENT) }
  ]
  const items = groups.map((g): Item => {
    const approved = g.rounds.filter((r) => (r.allApproved as { value: boolean }).value).length
    return {
      bar: bar(
        g.label,
        `${approved} of ${g.rounds.length} approved`,
        share(approved, g.rounds.length),
        g.label.startsWith('under') ? 'destructive' : 'success'
      ),
      runIds: [...new Set(g.rounds.map((r) => r.runId))].sort()
    }
  })
  const confident = groups[0]?.rounds ?? []
  const approved = confident.filter((r) => (r.allApproved as { value: boolean }).value).length
  const missing = a.rounds.length - read.length
  const doubtful = groups[1]?.rounds ?? []
  const doubtfulApproved = doubtful.filter((r) => (r.allApproved as { value: boolean }).value).length
  const beside = doubtful.length > 0 ? `; under ${CONFIDENT}, ${percent(doubtfulApproved, doubtful.length)}` : ''
  const unknowns: StatisticsUnknown[] =
    missing > 0
      ? [{ what: 'Rounds without a figure', why: `${plural(missing, 'round')} stated no confidence or verdict` }]
      : []
  return {
    answer: face(
      card(
        'confidence',
        confident.length > 0 ? percent(approved, confident.length) : null,
        confident.length > 0
          ? `of rounds with confidence ${CONFIDENT} or more were approved${beside}`
          : 'no confident round recorded',
        items,
        unknowns,
        `${plural(a.rounds.length, 'round')} from round 2 on`
      ),
      {
        ...(confident.length > 0
          ? {
              cardLabel: `of rounds with confidence ${CONFIDENT} or more were approved`,
              segments: [segment(approved, confident.length, 'success')]
            }
          : {}),
        ...(doubtful.length > 0
          ? { line: `Under ${CONFIDENT}, ${percent(doubtfulApproved, doubtful.length)} were approved` }
          : {})
      }
    ),
    items,
    summary: `The confidence a developer stated in each round from round 2 on, beside whether every reviewer approved that round. ${CONFIDENT} or more counts as confident.`,
    keyLabel: 'Confidence',
    unknownCount: reasonsIn(a.coverage.unknowns)
  }
}

const ANSWER_WORDS: Record<string, string> = {
  ruling: 'a ruling',
  person: 'left to a person',
  refused: 'refused',
  no_answer: 'no answer'
}
const CHECK_WORDS: Record<string, string> = {
  holds: 'holds',
  wrong: 'wrong',
  not_proven: 'not proven',
  unchecked: 'not checked'
}
const DECISION_WORDS: Record<string, string> = {
  posted: 'posted as written',
  posted_changed: 'posted with changes',
  other_ruling: 'another ruling posted',
  accepted: 'accepted',
  dismissed: 'dismissed'
}
const SESSION_WORDS = { advisor: 'Advisor', checker: 'checking agent' } as const

/** A recorded code in words: the word it has here, else the code with its joins as spaces. */
const codeWords = (code: string, words: Record<string, string> = {}): string =>
  Object.hasOwn(words, code) ? (words[code] as string) : code.replace(/_/g, ' ')

function useBar(use: AdviceUse, sessions: number): StatisticsBar {
  const without = (missing: number): string =>
    missing > 0 ? `, ${plural(missing, 'session')} without that figure` : ''
  const time = use.durationMs.known
    ? `${durationWords(use.durationMs.value)}${without(use.sessionsWithoutDuration)}`
    : 'time unknown'
  // Input includes the cache reads, so they are never added a second time.
  const tokens =
    use.inputTokens.known && use.outputTokens.known
      ? `${tokenWords(use.inputTokens.value + use.outputTokens.value)} tokens${without(use.sessionsWithoutTokens)}`
      : 'tokens unknown'
  return bar(
    `${SESSION_WORDS[use.session]}: ${use.agent} ${use.model}`,
    `${use.sessions} of ${plural(sessions, `${SESSION_WORDS[use.session]} session`)} · ${time} · ${tokens}`,
    share(use.sessions, sessions),
    'muted'
  )
}

function q12(a: Answers['advisor']): Presented {
  const q = a.questions.known ? a.questions.value : null
  const items: Item[] = []
  const part = (
    label: string,
    counted: { count: number; runIds: readonly string[] },
    whole: number,
    of: string,
    tone: StatisticsTone = 'primary'
  ): void => {
    // A share of nothing is no share: nothing is drawn for it.
    if (whole === 0) return
    items.push({
      bar: bar(label, `${counted.count} of ${whole} ${of}`, share(counted.count, whole), tone),
      runIds: counted.runIds
    })
  }
  if (q !== null) {
    const asked = q.asked.count
    const notAsked = q.notAsked.count
    const checked = q.checked.count
    const ready = q.ready.count
    const questions = (n: number): string => (n === 1 ? 'question' : 'questions')
    part('asked', q.asked, q.total.count, questions(q.total.count))
    for (const r of q.notAskedByReason)
      part(`not asked: ${codeWords(r.reason)}`, r, notAsked, `${questions(notAsked)} not asked`, 'muted')
    for (const o of q.answersOfAsked)
      part(`answer: ${codeWords(o.outcome, ANSWER_WORDS)}`, o, asked, `${questions(asked)} asked`)
    for (const o of q.checksByOutcome)
      part(`check: ${codeWords(o.outcome, CHECK_WORDS)}`, o, checked, checked === 1 ? 'check' : 'checks')
    const readyAnswers = ready === 1 ? 'ready answer' : 'ready answers'
    for (const d of q.readyByDecision)
      part(`ready, ${codeWords(d.decision, DECISION_WORDS)}`, d, ready, readyAnswers, 'success')
    if (q.readyWithoutDecision.count > 0)
      part('ready, no decision recorded', q.readyWithoutDecision, ready, readyAnswers, 'muted')
    for (const use of q.use) {
      const sessions = q.use.filter((u) => u.session === use.session).reduce((s, u) => s + u.sessions, 0)
      items.push({ bar: useBar(use, sessions), runIds: use.runIds })
    }
  }
  const figure = q === null || q.asked.count === 0 ? null : `${q.ready.count}/${q.asked.count}`
  const figureLabel =
    q === null
      ? NO_ADVICE_REASON
      : q.asked.count === 0
        ? `the Advisor was asked about none of ${plural(q.total.count, 'question')}`
        : 'questions asked got a ready answer'
  const decided =
    q === null || q.ready.count === 0
      ? []
      : [
          ...q.readyByDecision.map((d) => `${countText(d.count)} ${codeWords(d.decision, DECISION_WORDS)}`),
          ...(q.readyWithoutDecision.count > 0
            ? [`${countText(q.readyWithoutDecision.count)} with no decision recorded`]
            : [])
        ]
  const line =
    decided.length > 0
      ? `Of ${plural(q?.ready.count ?? 0, 'ready answer')}: ${decided.join(', ')}`
      : q === null
        ? sentence(NO_ADVICE_REASON)
        : 'No ready answer is recorded'
  const answer = card(
    'advisor',
    figure,
    figureLabel,
    items,
    unknownsOf(a.coverage.unknowns),
    coverageWords(a.coverage, q === null ? '' : plural(q.total.count, 'question'))
  )
  return {
    // Every part is a figure of the answer, so the card holds them all.
    answer: face(
      { ...answer, bars: items.map((i) => i.bar) },
      {
        segments:
          q === null || q.asked.count === 0
            ? []
            : [
                segment(q.ready.count, q.asked.count, 'success'),
                segment(q.asked.count - q.ready.count, q.asked.count, 'muted')
              ],
        line
      }
    ),
    items,
    summary:
      'Each question of a pause: whether the Advisor was asked, what it answered, what the check of the answer found and what a person did with a ready one, which is a ruling whose check says it holds. Time and tokens are the Advisor’s and the checking agent’s own, and are in no other answer. The answer describes; it does not judge the Advisor.',
    keyLabel: 'Part',
    unknownCount: reasonsIn(a.coverage.unknowns)
  }
}

/** Every answer, presented, in screen order. */
function presentAll(
  summaries: readonly RunSummary[],
  leaveOut: readonly StatisticsAnswerId[] = []
): { answers: Answers; presented: Presented[] } {
  const answers = Object.fromEntries(
    Object.entries(STATISTICS_QUESTIONS).map(([id, q]) => [id, q.run(summaries)])
  ) as Answers
  const used = summaries.filter((r) => r.finished && r.workRef.known)
  return {
    answers,
    presented: [
      q1(answers.q1, used),
      q2(answers.q2),
      q3(answers.q3),
      q4(answers.q4, used),
      q5(answers.q5),
      q6(answers.q6),
      q7(answers.q7),
      q8(answers.q8, used.length),
      q9(answers.q9),
      q10(answers.q10, used),
      q11(answers.confidence),
      q12(answers.advisor)
    ].filter((p) => !leaveOut.includes(p.answer.id))
  }
}

// ---------------------------------------------------------------------------
// The picture

function gapOf(read: StatisticsReadSources): StatisticsGap | null {
  const missed = read.sources.filter((s) => !s.reached)
  if (missed.length === 0) return null
  return {
    title: missed.length === 1 ? `${missed[0]?.name} not reached.` : 'Some sources not reached.',
    text: 'Answers use the sources that were read. Runs only the missing source holds are not counted.',
    sources: read.sources
  }
}

/** The board's picture of `summaries` under `filters`, read at `nowMs` from `read`'s sources. */
/** The distinct values in order, all of them when few, else the first, the last and how many. */
function versionsWords(values: readonly string[]): string | null {
  const distinct = [...new Set(values)].sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))
  if (distinct.length === 0) return null
  return distinct.length <= 3
    ? distinct.join(', ')
    : `${distinct[0]} to ${distinct.at(-1)} · ${distinct.length} versions`
}

/** What ran `runs`, as they recorded it themselves. */
function ranOf(runs: readonly RunSummary[]): StatisticsRan[] {
  const parts: [string, (run: RunSummary) => RunSummary['cliVersion']][] = [
    ['Vinaya', (run) => run.cliVersion],
    ['Engine', (run) => run.engine],
    ['Loop', (run) => run.flowId],
    ['Loop rules', (run) => run.processVersion]
  ]
  return parts.map(([what, of]) => {
    const values = runs.flatMap((run) => {
      const figure = of(run)
      return figure?.known ? [figure.value] : []
    })
    return { what, value: versionsWords(values), notRecorded: runs.length - values.length }
  })
}

export function presentStatisticsPicture(
  summaries: readonly RunSummary[],
  filters: StatisticsFilters,
  nowMs: number,
  read: StatisticsReadSources
): StatisticsPicture {
  const registry = read.registry ?? []
  const kept = filterRuns(summaries, filters, nowMs, registry)
  const processRuns = processRunsOf(summaries, filters.period, nowMs)
  const projects = projectsInPeriod(summaries, filters.period, nowMs, registry)
  const gap = gapOf(read)
  const { answers, presented } = presentAll(kept, read.leaveOut)
  const coverage = answers.q1.coverage
  if (coverage.runsUsed === 0) return { kind: 'empty', filters, processRuns, projects, gap }
  const processes = new Set(kept.map((r) => processOfRun(r) ?? 'unnamed')).size
  const unknownReasons = presented.reduce((s, p) => s + p.unknownCount, 0)
  const escapes = answers.q5.escapes.known
    ? answers.q5.escapes.value.reverts + answers.q5.escapes.value.incidents
    : null
  const counts: StatisticsCount[] = [
    { value: String(presented.length), label: 'ANSWERS', tone: 'foreground' },
    { value: String(coverage.runsUsed), label: 'RUNS USED', tone: 'foreground' },
    { value: String(processes), label: processes === 1 ? 'PROCESS' : 'PROCESSES', tone: 'foreground' },
    { value: String(unknownReasons), label: 'REASONS UNKNOWN', tone: 'muted', hint: UNKNOWN_HINT },
    escapes === null
      ? { value: '?', label: 'ESCAPES', tone: 'muted', hint: 'No revert or incident is recorded yet' }
      : { value: String(escapes), label: escapes === 1 ? 'ESCAPE' : 'ESCAPES', tone: escapes > 0 ? 'warning' : 'muted' }
  ]
  const vibe =
    filters.process === 'vinaya-strict' && !filters.project
      ? presentVibe(summaries, STATISTICS_PERIOD_SPAN_MS[filters.period], nowMs, read.merges)
      : null
  return {
    kind: 'answers',
    filters,
    processRuns,
    projects,
    coverage: {
      read: coverage.runsRead,
      used: coverage.runsUsed,
      unfinished: coverage.unfinishedLeftOut,
      noWorkReference: coverage.noWorkRefLeftOut,
      tests: summaries.filter((r) => r.testFile !== undefined && inPeriod(r, filters.period, nowMs)).length,
      vibe: summaries.filter(
        (r) =>
          r.testFile === undefined &&
          r.processName.known &&
          r.processName.value === 'vibe' &&
          !isVibeWork(r) &&
          inPeriod(r, filters.period, nowMs)
      ).length
    },
    ran: ranOf(kept),
    counts,
    answers: presented.map((p) => ({ ...p.answer, notKnown: p.unknownCount })),
    footLine: `${presented.length} answers from ${plural(processes, 'process', 'processes')}. ${plural(unknownReasons, 'reason is', 'reasons are')} not known. ${
      escapes === null ? 'Escapes are not recorded.' : `${plural(escapes, 'escape')} recorded.`
    }`,
    ...(vibe === null ? {} : { vibe }),
    gap
  }
}

// ---------------------------------------------------------------------------
// One answer opened

const MAX_RUNS_LISTED = 20

function runStateOf(run: RunSummary): StatisticsRun['state'] {
  if (isGreen(run)) return 'green'
  if (run.stopRule.known && run.stopRule.value === 'escalated') return 'escalated'
  // A run the sweep closed is ended, not waiting: its pause ended with it.
  if (run.pauses > 0 && run.sweptBecause === undefined) return 'paused'
  return 'stopped'
}

function processWords(run: RunSummary): string {
  const name = processOfRun(run)
  const label = name === 'vinaya-strict' ? 'vinaya strict' : (name ?? 'unnamed process')
  const process = run.processVersion.known ? `${label} ${run.processVersion.value}` : label
  return run.cliVersion?.known ? `${process} · Vinaya ${run.cliVersion.value}` : process
}

/** One run behind a figure, as the run list shows it. */
export function presentRun(run: RunSummary, key: string, repository: string | null): StatisticsRun {
  const work = run.workRef.known ? run.workRef.value : 'no work reference'
  const taskNumber = /^\d+$/.test(work) ? Number(work) : null
  const state = runStateOf(run)
  return {
    id: key,
    state,
    title: taskNumber !== null ? `Task #${taskNumber}` : work,
    repository: repository ?? 'this repository',
    reference: taskNumber !== null ? `#${taskNumber}` : `run ${key.slice(0, 8)}`,
    taskNumber,
    process: processWords(run),
    rounds: run.rounds.known ? plural(run.rounds.value, 'round') : 'rounds unknown',
    time:
      state === 'green' && run.timeToGreenMs.known
        ? durationWords(run.timeToGreenMs.value)
        : run.totalMs.known
          ? durationWords(run.totalMs.value)
          : state,
    ...(run.sweptBecause === undefined ? {} : { sweptBecause: run.sweptBecause })
  }
}

/** The open answer `id` over `summaries` under `filters`; `null` when no run is used. */
export function presentStatisticsDetail(
  id: StatisticsAnswerId,
  summaries: readonly RunSummary[],
  filters: StatisticsFilters,
  nowMs: number,
  read: StatisticsReadSources
): StatisticsAnswerDetail | null {
  const kept = filterRuns(summaries, filters, nowMs, read.registry ?? [])
  const { answers, presented } = presentAll(kept, read.leaveOut)
  const coverage = answers.q1.coverage
  if (coverage.runsUsed === 0) return null
  const found = presented.find((p) => p.answer.id === id)
  if (!found) return null
  const byKey = new Map(kept.map((r) => [r.runId.known ? r.runId.value : r.traceId, r]))
  const rows = found.items.map((item): StatisticsRow => {
    const runs = item.runIds.flatMap((key) => {
      const run = byKey.get(key)
      return run ? [presentRun(run, key, read.repositoryOf(key))] : []
    })
    return {
      key: item.bar.label,
      cells: item.cells ?? [text(item.bar.value, item.bar.state === 'known' ? 'foreground' : 'muted')],
      runCount: item.runIds.length,
      runs: runs.slice(0, MAX_RUNS_LISTED)
    }
  })
  const strip: StatisticsCount[] = [
    { value: String(coverage.runsRead), label: 'Runs read', tone: 'foreground' },
    { value: String(coverage.runsUsed), label: 'Used', tone: 'foreground' },
    {
      value: String(coverage.unfinishedLeftOut),
      label: 'Unfinished, left out',
      tone: 'muted',
      hint: 'Their run has not ended yet'
    },
    {
      value: String(coverage.noWorkRefLeftOut),
      label: 'No work reference',
      tone: 'muted',
      hint: 'Finished, but named no task, plan task or phase'
    },
    { value: String(found.unknownCount), label: 'Reasons unknown', tone: 'muted', hint: UNKNOWN_HINT }
  ]
  return {
    answer: { ...found.answer, notKnown: found.unknownCount },
    summary: found.summary,
    coverage: strip,
    tableLabel: found.answer.question,
    keyLabel: found.keyLabel,
    columns: found.columns ?? [{ label: 'Value', kind: 'end' }],
    rows,
    gap: gapOf(read),
    footnote:
      'Each figure keeps the runs it was built from. Answers describe what the Log recorded; they never say one choice caused another.'
  }
}
