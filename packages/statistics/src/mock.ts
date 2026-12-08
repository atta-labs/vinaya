import { DEFAULT_STATISTICS_FILTERS, type StatisticsFilters, type StatisticsProcess } from './filters'
import type {
  StatisticsAnswer,
  StatisticsAnswerDetail,
  StatisticsAnswerId,
  StatisticsBar,
  StatisticsCount,
  StatisticsGap,
  StatisticsLinks,
  StatisticsPicture,
  StatisticsRow,
  StatisticsRun,
  StatisticsTone,
  StatisticsUnknown
} from './picture'

/**
 * A made-up statistics picture for a demo or a landing page, shaped like what the eleven answers really return: counts
 * per model, seat, check, process version and change size, each answer's coverage, and every figure the Log cannot give
 * shown as unknown with its reason. Vinaya strict, Superpowers 6.3.0 and GSD 1.42.3 runs are mixed on purpose. Nothing
 * here reads a file, the network or the clock.
 */

function bar(label: string, value: string, share: number, tone: StatisticsTone = 'primary'): StatisticsBar {
  return { label, value, share, tone, state: 'known' }
}

function tooFew(label: string, value: string): StatisticsBar {
  return { label, value, share: null, tone: 'muted', state: 'too-few' }
}

function unknown(what: string, why: string): StatisticsUnknown {
  return { what, why }
}

function answer(
  id: StatisticsAnswerId,
  number: string,
  question: string,
  figure: string | null,
  figureLabel: string,
  bars: StatisticsBar[],
  unknowns: StatisticsUnknown[],
  coverage: string,
  figureTone: StatisticsTone = figure === null ? 'muted' : 'foreground'
): StatisticsAnswer {
  return { id, number, question, figure, figureLabel, figureTone, bars, unknowns, note: null, coverage }
}

const ALL_ANSWERS: readonly StatisticsAnswer[] = [
  answer(
    'q1',
    'Q1',
    'Does a cheaper model finish?',
    '22/24',
    'runs went green',
    [
      bar('sonnet', '13 of 14 green', 0.93, 'success'),
      bar('haiku', '5 of 6 green', 0.83, 'success'),
      bar('terra', '6 of 6 green', 1, 'success'),
      bar('opus', '2 of 2 green', 1, 'success'),
      bar('sol', '4 of 5 · 1 escalated', 0.8, 'warning')
    ],
    [],
    '24 runs · per model used'
  ),
  answer(
    'q2',
    'Q2',
    'Are reviewers strict?',
    '27%',
    'of 41 verdicts asked for changes',
    [
      bar('code reviewer', '8 of 21 sent back', 0.38, 'destructive'),
      bar('security', '1 of 11 sent back', 0.09, 'destructive'),
      bar('task reviewer', '0 of 6 sent back', 0, 'destructive'),
      bar('gsd code reviewer', '1 of 2 sent back', 0.5, 'destructive'),
      bar('gsd verifier', '0 of 2 sent back', 0, 'destructive')
    ],
    [unknown('Findings by severity, per seat', 'the Log records severity per round, not per seat')],
    '24 runs · 41 verdicts'
  ),
  answer(
    'q3',
    'Q3',
    'What does a unit of work cost?',
    '1.9M',
    'tokens for the median task, all seats',
    [
      bar('developer', '1.18M', 0.62),
      bar('code reviewer', '0.40M', 0.21),
      bar('security', '0.21M', 0.11),
      bar('task reviewer', '0.11M', 0.06)
    ],
    [unknown('Cost in money for 14 runs', 'their agents report tokens, not price')],
    '24 runs · 117 agent turns'
  ),
  answer(
    'q4',
    'Q4',
    'Where does the time go?',
    '23 min',
    'median task, start to ready',
    [bar('agents working', '13 min', 0.58), bar('checks', '5 min', 0.22), bar('waiting', '5 min', 0.2, 'muted')],
    [],
    '24 runs · overlapping agents counted once'
  ),
  answer(
    'q5',
    'Q5',
    'Does the product catch anything?',
    '40',
    'check failures and findings fixed',
    [
      bar('check failures', '9', 0.23, 'destructive'),
      bar('findings resolved', '31', 0.77, 'success'),
      bar('escapes: reverts', '1', 0.03, 'warning')
    ],
    [unknown('Incidents', 'no process recorded one')],
    '24 runs'
  ),
  answer(
    'q6',
    'Q6',
    'Which check catches most?',
    'bun-test',
    '5 of 9 check failures',
    [
      bar('bun-test', '5 failures', 0.56, 'destructive'),
      bar('biome', '2 failures', 0.22, 'destructive'),
      bar('typecheck', '1 failure', 0.11, 'destructive'),
      bar('doc claims', '1 failure', 0.11, 'destructive')
    ],
    [
      unknown('Time to fix a failure', 'a check passing is not recorded'),
      unknown('False rejections', 'no person labelled any')
    ],
    '19 runs ran checks · 214 ran, 205 passed'
  ),
  answer(
    'q7',
    'Q7',
    'Are checks deterministic?',
    null,
    'whether a check answers the same twice',
    [bar('bun-test', '5 failures · v1', 0.56, 'muted'), bar('biome', '2 failures · v1', 0.22, 'muted')],
    [unknown('Determinism', 'no input fingerprint is recorded')],
    '19 runs ran checks'
  ),
  answer(
    'q8',
    'Q8',
    'Which findings recur?',
    '3',
    'findings came back in a later round',
    [
      bar('same finding stop', '2 runs stopped on it', 0.4, 'destructive'),
      bar('recurred once', '2 findings', 0.67, 'warning'),
      bar('recurred twice', '1 finding', 0.33, 'warning')
    ],
    [unknown('Their severity', 'severity is counted per round, without ids')],
    '24 runs'
  ),
  answer(
    'q9',
    'Q9',
    'Is the instruction version the problem?',
    '3',
    'process versions seen',
    [
      bar('vinaya strict 0.41', '12 runs · 2 rounds', 0.75),
      bar('superpowers 6.3.0', '8 runs · 1 round', 0.5),
      bar('gsd 1.42.3', '4 runs · 1 round', 0.25)
    ],
    [unknown('Unmet objectives', 'verdicts record no objectives')],
    '24 runs · median rounds to green'
  ),
  {
    ...answer(
      'q10',
      'Q10',
      'What change size converges?',
      '1 round',
      'median, at 3 files or fewer',
      [
        bar('3 files or fewer', '11 runs · 1 round', 1, 'success'),
        bar('4 to 10 files', '8 runs · 2 rounds', 0.73, 'warning'),
        tooFew('11 files or more', '3 runs · too few')
      ],
      [],
      '22 green runs · a band needs 5 runs'
    ),
    note: { lead: 'Too few runs', text: 'a band needs 5 runs before it gets a figure' }
  },
  answer(
    'confidence',
    'Q11',
    'Does stated confidence predict review?',
    '78%',
    'of confident rounds were approved',
    [bar('80 or more', '7 of 9 approved', 0.78, 'success'), bar('under 80', '1 of 4 approved', 0.25, 'destructive')],
    [unknown('Rounds without a figure', '3 rounds stated none')],
    '13 rounds from round 2 on'
  )
]

/** Q2 as Superpowers alone records it: its own seats. */
const SUPERPOWERS_Q2: StatisticsAnswer = answer(
  'q2',
  'Q2',
  'Are reviewers strict?',
  '6%',
  'of 16 verdicts asked for changes',
  [
    bar('spec reviewer', '1 of 8 sent back', 0.12, 'destructive'),
    bar('code quality', '0 of 8 sent back', 0, 'destructive')
  ],
  [],
  '8 runs · superpowers 6.3.0 only · seats are its own'
)

/** How many runs each process stands for in the mock, and its version. */
const PROCESS_RUNS: Record<StatisticsProcess, { runs: number; version: string }> = {
  'vinaya-strict': { runs: 12, version: 'vinaya strict 0.41' },
  superpowers: { runs: 8, version: 'superpowers 6.3.0' },
  gsd: { runs: 4, version: 'gsd 1.42.3' }
}

/** The chips' counts in the mock: each process's runs. */
const MOCK_PROCESS_RUNS = {
  'vinaya-strict': PROCESS_RUNS['vinaya-strict'].runs,
  superpowers: PROCESS_RUNS.superpowers.runs,
  gsd: PROCESS_RUNS.gsd.runs
}

function counts(used: number, processes: number, unknownReasons: number, escapes: number): StatisticsCount[] {
  return [
    { value: '11', label: 'ANSWERS', tone: 'foreground' },
    { value: String(used), label: 'RUNS USED', tone: 'foreground' },
    { value: String(processes), label: processes === 1 ? 'PROCESS' : 'PROCESSES', tone: 'foreground' },
    { value: String(unknownReasons), label: 'REASONS UNKNOWN', tone: 'muted', hint: UNKNOWN_HINT },
    { value: String(escapes), label: escapes === 1 ? 'ESCAPE' : 'ESCAPES', tone: escapes > 0 ? 'warning' : 'muted' }
  ]
}

/** What the strip's unknown count counts, as Studio's server words it. */
const UNKNOWN_HINT = 'Each reason a figure could not be read, counted once however many runs it touches'

function unknownReasons(answers: readonly StatisticsAnswer[]): number {
  return answers.reduce((sum, a) => sum + a.unknowns.length, 0)
}

/** The mock picture for `filters`. Every process reads the same made-up answers, with its own coverage. */
export function mockStatisticsPicture(filters: StatisticsFilters = DEFAULT_STATISTICS_FILTERS): StatisticsPicture {
  const { runs, version } = PROCESS_RUNS[filters.process]
  const answers = ALL_ANSWERS.map((a) =>
    a.id === 'q2' && filters.process === 'superpowers'
      ? SUPERPOWERS_Q2
      : { ...a, coverage: `${runs} runs · ${version} only` }
  )
  return {
    kind: 'answers',
    filters,
    processRuns: MOCK_PROCESS_RUNS,
    coverage: { read: runs + 2, used: runs, unfinished: 1, noWorkReference: 1 },
    counts: counts(runs, 1, unknownReasons(answers), filters.process === 'vinaya-strict' ? 1 : 0),
    answers,
    gap: null
  }
}

/** The mock picture while its runs are still being read. */
export function mockReadingPicture(filters: StatisticsFilters = DEFAULT_STATISTICS_FILTERS): StatisticsPicture {
  return { kind: 'reading', filters, progress: { read: 18, total: 32 } }
}

/** The mock picture of a Log with no finished run. */
export function mockEmptyPicture(filters: StatisticsFilters = DEFAULT_STATISTICS_FILTERS): StatisticsPicture {
  return { kind: 'empty', filters, processRuns: { 'vinaya-strict': 0, superpowers: 0, gsd: 0 }, gap: null }
}

/** A Log server the mock could not reach, its local copy read. */
export const MOCK_STATISTICS_GAP: StatisticsGap = {
  title: 'Log server not reached.',
  text: "Answers use this machine's copy only, read 11:06 UTC. Runs written elsewhere since then are not counted.",
  sources: [
    { name: "this machine's copy", reached: true, detail: 'read · 32 runs' },
    { name: 'Log server', reached: false, detail: 'not reached · last 09:40 UTC' }
  ]
}

/** The mock picture with one source not reached: the answers stay, and the gap is named. */
export function mockGapPicture(filters: StatisticsFilters = DEFAULT_STATISTICS_FILTERS): StatisticsPicture {
  const picture = mockStatisticsPicture(filters)
  return picture.kind === 'answers' ? { ...picture, gap: MOCK_STATISTICS_GAP } : picture
}

const VINAYA = 'atta-labs/vinaya'
const PROOF = 'atta-labs/log-proof'

function run(
  id: string,
  state: StatisticsRun['state'],
  title: string,
  repository: string,
  reference: string,
  process: string,
  rounds: string,
  time: string
): StatisticsRun {
  const taskNumber = reference.startsWith('#') ? Number.parseInt(reference.slice(1), 10) : null
  return { id, state, title, repository, reference, taskNumber, process, rounds, time }
}

const RUNS_BY_MODEL: Record<string, StatisticsRun[]> = {
  sonnet: [
    run('s1', 'green', 'case utils implementation and tests', PROOF, 'Phase 1', 'gsd 1.42.3', '1 round', '10m 02s'),
    run('s2', 'green', 'padLeft', PROOF, 'Task 1', 'superpowers 6.3.0', '1 round', '41s'),
    run('s3', 'green', 'padRight', PROOF, 'Task 2', 'superpowers 6.3.0', '1 round', '33s'),
    run('s4', 'green', 'Log server adapter', VINAYA, '#897', 'vinaya strict 0.41', '2 rounds', '16m 20s'),
    run('s5', 'paused', 'Doc owners sweep', VINAYA, '#899', 'vinaya strict 0.41', '2 rounds', 'paused')
  ],
  terra: [
    run('t1', 'green', 'slugify', PROOF, 'Task 3', 'superpowers 6.3.0', '1 round', '1m 02s'),
    run('t2', 'green', 'Status line width', VINAYA, '#901', 'vinaya strict 0.41', '1 round', '1m 26s')
  ],
  haiku: [
    run('h1', 'green', 'truncate', PROOF, 'Task 4', 'superpowers 6.3.0', '1 round', '38s'),
    run('h2', 'green', 'Spec typo pass', VINAYA, '#903', 'vinaya strict 0.41', '2 rounds', '4m 11s'),
    run('h3', 'paused', 'Brief render cache', VINAYA, '#904', 'vinaya strict 0.41', '2 rounds', 'paused')
  ],
  sol: [
    run('o1', 'escalated', 'Archive sweep', VINAYA, '#911', 'vinaya strict 0.41', '3 rounds', 'escalated'),
    run('o2', 'green', 'indent', PROOF, 'Task 1', 'superpowers 6.3.0', '1 round', '1m 14s'),
    run('o3', 'green', 'wrapWords', PROOF, 'Task 2', 'superpowers 6.3.0', '1 round', '52s'),
    run('o4', 'green', 'Report export', VINAYA, '#907', 'vinaya strict 0.41', '2 rounds', '18m 30s'),
    run('o5', 'green', 'Follow filters', VINAYA, '#909', 'vinaya strict 0.41', '3 rounds', '24m 05s')
  ],
  opus: [
    run('p1', 'green', 'Round two resume', VINAYA, '#913', 'vinaya strict 0.41', '1 round', '9m 50s'),
    run('p2', 'green', 'case utils review fixes', PROOF, 'Phase 2', 'gsd 1.42.3', '2 rounds', '13m 30s')
  ]
}

const ALL_RUNS: StatisticsRun[] = Object.values(RUNS_BY_MODEL).flat()

function text(value: string, tone: StatisticsTone = 'foreground') {
  return { kind: 'text' as const, text: value, tone }
}

function modelRow(
  key: string,
  started: number,
  green: number,
  paused: number,
  escalated: number,
  rounds: [number, number, number],
  timeToGreen: string
): StatisticsRow {
  return {
    key,
    cells: [
      text(String(started)),
      text(String(green), 'success'),
      text(String(paused), 'muted'),
      text(String(escalated), escalated > 0 ? 'warning' : 'muted'),
      { kind: 'rounds', counts: rounds },
      text(timeToGreen, 'muted')
    ],
    runCount: started,
    runs: RUNS_BY_MODEL[key] ?? []
  }
}

function strip(answer: StatisticsAnswer, coverage: StatisticsPicture & { kind: 'answers' }): StatisticsCount[] {
  const { read, used, unfinished, noWorkReference } = coverage.coverage
  return [
    { value: String(read), label: 'RUNS READ', tone: 'foreground' },
    { value: String(used), label: 'USED', tone: 'foreground' },
    { value: String(unfinished), label: 'UNFINISHED · LEFT OUT', tone: 'muted', hint: 'Their run has not ended yet' },
    {
      value: String(noWorkReference),
      label: 'NO WORK REFERENCE · LEFT OUT',
      tone: 'muted',
      hint: 'Finished, but named no task, plan task or phase'
    },
    { value: String(answer.unknowns.length), label: 'REASONS UNKNOWN', tone: 'muted', hint: UNKNOWN_HINT }
  ]
}

const SUMMARIES: Partial<Record<StatisticsAnswerId, string>> = {
  q1: 'Runs started and finished per model, as each seat recorded it. A run counts under every model one of its seats used, so the rows add up to more than the runs read.'
}

/** The mock's opened answer for `id`, under `filters`; `null` when the picture holds no such answer. */
export function mockStatisticsDetail(
  id: StatisticsAnswerId,
  filters: StatisticsFilters = DEFAULT_STATISTICS_FILTERS
): StatisticsAnswerDetail | null {
  const picture = mockStatisticsPicture(filters)
  if (picture.kind !== 'answers') return null
  const found = picture.answers.find((a) => a.id === id)
  if (!found) return null
  if (id === 'q1') {
    return {
      answer: found,
      summary: SUMMARIES.q1 ?? '',
      coverage: strip(found, picture),
      tableLabel: 'Runs per model',
      keyLabel: 'MODEL',
      columns: [
        { label: 'STARTED', kind: 'value' },
        { label: 'GREEN', kind: 'value' },
        { label: 'PAUSED', kind: 'value' },
        { label: 'ESCALATED', kind: 'value' },
        { label: 'GREEN IN ROUND 1 · 2 · 3+', kind: 'wide' },
        { label: 'TIME TO GREEN', kind: 'end' }
      ],
      rows: [
        modelRow('sonnet', 14, 13, 1, 0, [9, 3, 1], '4m 10s median'),
        modelRow('terra', 6, 6, 0, 0, [6, 0, 0], '1m 14s median'),
        modelRow('haiku', 6, 5, 1, 0, [3, 2, 0], '38s median'),
        modelRow('sol', 5, 4, 0, 1, [2, 1, 1], '9m 02s median'),
        modelRow('opus', 2, 2, 0, 0, [1, 1, 0], '11m 40s median')
      ],
      gap: null,
      footnote:
        'Each figure keeps the runs it was built from. Answers describe; they never say a model caused an outcome.'
    }
  }
  // Every other answer opens on its own bars, one row per bar, with a share of the mock's runs behind each.
  return {
    answer: found,
    summary: `${found.figureLabel.charAt(0).toUpperCase()}${found.figureLabel.slice(1)}, as the Log recorded it. ${found.coverage}.`,
    coverage: strip(found, picture),
    tableLabel: found.question,
    keyLabel: 'KEY',
    columns: [{ label: 'VALUE', kind: 'end' }],
    rows: found.bars.map((b, index) => {
      const runs = ALL_RUNS.slice(index * 3, index * 3 + 4)
      return {
        key: b.label,
        cells: [text(b.value, b.state === 'known' ? 'foreground' : 'muted')],
        runCount: runs.length,
        runs
      }
    }),
    gap: null,
    footnote:
      'Each figure keeps the runs it was built from. Answers describe what the Log recorded; they never say one choice caused another.'
  }
}

/** The mock's links: answers under `base`, and a run's task page under `taskBase` when it names a task. */
export function mockStatisticsLinks(base: string, taskBase: string | null): StatisticsLinks {
  return {
    answerHref: (id) => `${base}/${id}`,
    boardHref: base,
    runHref: (r) => (taskBase !== null && r.taskNumber !== null ? `${taskBase}/${r.taskNumber}` : null),
    connectHref: 'https://vinaya.attalabs.dev/docs/start'
  }
}
