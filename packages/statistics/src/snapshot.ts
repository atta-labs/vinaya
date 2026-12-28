import type { StatisticsFilters } from './filters'
import type { StatisticsAnswerDetail, StatisticsAnswerId, StatisticsPicture } from './picture'

/**
 * A fixed copy of the real Statistics answers, taken from Vinaya's own Log (`atta-labs/vinaya`) on 2026-12-09 with the Brain's
 * server translation: every figure, bar and unknown is what that Log recorded then. A landing page shows it so a visitor
 * sees real answers, not made-up ones. One repository and one process at a time, never mixed: a process with no
 * named runs in that Log reads as empty. Each opened answer keeps the first 5 runs behind each row. Generated, not written by
 * hand: to refresh it, take the answers again.
 */

export const STATISTICS_SNAPSHOT_TAKEN = '2026-12-09'

type Shown =
  | Omit<Extract<StatisticsPicture, { kind: 'answers' }>, 'filters'>
  | Omit<Extract<StatisticsPicture, { kind: 'empty' }>, 'filters'>

const PICTURES: readonly Shown[] = [
  {
    kind: 'answers',
    processRuns: { 'vinaya-strict': 63, superpowers: 0, gsd: 0 },
    coverage: { read: 63, used: 63, unfinished: 0, noWorkReference: 0 },
    counts: [
      { value: '11', label: 'ANSWERS', tone: 'foreground' },
      { value: '63', label: 'RUNS USED', tone: 'foreground' },
      { value: '1', label: 'PROCESS', tone: 'foreground' },
      {
        value: '39',
        label: 'REASONS UNKNOWN',
        tone: 'muted',
        hint: 'Each reason a figure could not be read, counted once however many runs it touches'
      },
      { value: '?', label: 'ESCAPES', tone: 'muted', hint: 'No revert or incident is recorded yet' }
    ],
    answers: [
      {
        id: 'q1',
        number: 'Q1',
        question: 'How often do runs reach green, by model?',
        figure: '53/63',
        figureLabel: 'runs went green',
        figureTone: 'foreground',
        bars: [
          { label: 'claude', value: '43 of 47 green', share: 0.9148936170212766, tone: 'success', state: 'known' },
          { label: 'sonnet', value: '22 of 24 green', share: 0.9166666666666666, tone: 'success', state: 'known' },
          {
            label: 'claude-sonnet-5-5',
            value: '16 of 17 green',
            share: 0.9411764705882353,
            tone: 'success',
            state: 'known'
          },
          { label: 'codex', value: '10 of 16 green', share: 0.625, tone: 'success', state: 'known' },
          { label: 'opus', value: '5 of 7 green', share: 0.7142857142857143, tone: 'success', state: 'known' }
        ],
        unknowns: [{ what: 'Time to green', why: 'no time to green recorded' }],
        note: null,
        coverage: '63 runs · per model used'
      },
      {
        id: 'q2',
        number: 'Q2',
        question: 'How often do reviewers ask for changes?',
        figure: '13%',
        figureLabel: 'of 216 verdicts asked for changes',
        figureTone: 'foreground',
        bars: [
          { label: 'code-reviewer', value: '27 of 108 sent back', share: 0.25, tone: 'destructive', state: 'known' },
          {
            label: 'security',
            value: '2 of 108 sent back',
            share: 0.018518518518518517,
            tone: 'destructive',
            state: 'known'
          }
        ],
        unknowns: [
          { what: 'Findings by severity, per seat', why: 'the run summary records severity per round, not per seat' },
          { what: 'Round findings · 4 runs', why: 'no review verdicts recorded for the round' }
        ],
        note: null,
        coverage: '63 runs · 216 verdicts'
      },
      {
        id: 'q3',
        number: 'Q3',
        question: 'What does a unit of work cost?',
        figure: '4.5M',
        figureLabel: 'tokens for the median task, all seats',
        figureTone: 'foreground',
        bars: [
          { label: 'developer', value: '722M · 8 left out', share: 0.844623252136379, tone: 'primary', state: 'known' },
          {
            label: 'code-reviewer',
            value: '80M · 4 left out',
            share: 0.09369069115070588,
            tone: 'primary',
            state: 'known'
          },
          { label: 'security', value: '53M · 3 left out', share: 0.061686056712915105, tone: 'primary', state: 'known' }
        ],
        unknowns: [
          {
            what: 'Tokens of 15 seats on tasks',
            why: 'the seat recorded no input, output or cache-read count there, so its bar leaves the task out'
          },
          { what: 'Cost in money for 70 seats', why: 'their agents report tokens, not price' },
          { what: 'Developer cache-read tokens', why: '1 of 1 runs record no complete cache-read tokens' }
        ],
        note: null,
        coverage: '63 runs · 49 of 57 tasks recorded every seat'
      },
      {
        id: 'q4',
        number: 'Q4',
        question: 'Where does the time go?',
        figure: '28m 28s',
        figureLabel: 'median task, start to ready',
        figureTone: 'foreground',
        bars: [
          { label: 'agents working', value: '12m 10s', share: 0.5288199966973466, tone: 'primary', state: 'known' },
          { label: 'checks', value: '10m 51s', share: 0.4711800033026534, tone: 'primary', state: 'known' },
          { label: 'waiting', value: '0s', share: 0, tone: 'muted', state: 'known' }
        ],
        unknowns: [
          { what: 'Agent time.code-reviewer · 3 runs', why: 'no agent span for the seat' },
          { what: 'Security · 3 runs', why: 'no agent span for the seat' }
        ],
        note: null,
        coverage: '63 runs · overlapping agents counted once'
      },
      {
        id: 'q5',
        number: 'Q5',
        question: 'Does the product catch anything?',
        figure: '98',
        figureLabel: 'check failures; findings resolved unknown',
        figureTone: 'foreground',
        bars: [
          { label: 'check failures', value: '98', share: 1, tone: 'destructive', state: 'known' },
          { label: 'findings resolved', value: 'unknown', share: null, tone: 'muted', state: 'unknown' },
          { label: 'escapes: reverts', value: 'unknown', share: null, tone: 'muted', state: 'unknown' }
        ],
        unknowns: [
          {
            what: 'Findings resolved',
            why: "the comparison's lists stay empty while review reports carry no finding state"
          },
          { what: 'Escapes', why: 'nothing in the harness records a revert or an incident yet' }
        ],
        note: null,
        coverage: '63 runs'
      },
      {
        id: 'q6',
        number: 'Q6',
        question: 'Which checks fail most often?',
        figure: 'pr-premise-reassert',
        figureLabel: '26 of 98 check failures',
        figureTone: 'foreground',
        bars: [
          {
            label: 'pr-premise-reassert',
            value: '26 failures',
            share: 0.2653061224489796,
            tone: 'destructive',
            state: 'known'
          },
          {
            label: 'changeset-coverage',
            value: '10 failures',
            share: 0.10204081632653061,
            tone: 'destructive',
            state: 'known'
          },
          {
            label: 'pr-report-density',
            value: '9 failures',
            share: 0.09183673469387756,
            tone: 'destructive',
            state: 'known'
          },
          {
            label: 'evidence-fresh',
            value: '8 failures',
            share: 0.08163265306122448,
            tone: 'destructive',
            state: 'known'
          },
          {
            label: 'vinaya check --all --diff-only',
            value: '5 failures',
            share: 0.05102040816326531,
            tone: 'destructive',
            state: 'known'
          }
        ],
        unknowns: [
          { what: 'Time to fix a failure', why: "a check's pass is not recorded" },
          { what: 'False rejections', why: 'no labels recorded' }
        ],
        note: null,
        coverage: '61 runs ran checks · 12239 ran, 12122 passed'
      },
      {
        id: 'q7',
        number: 'Q7',
        question: 'Are checks deterministic?',
        figure: null,
        figureLabel: 'whether a check answers the same twice',
        figureTone: 'muted',
        bars: [
          {
            label: 'pr-premise-reassert',
            value: '26 failures · v1',
            share: 0.2653061224489796,
            tone: 'muted',
            state: 'known'
          },
          {
            label: 'changeset-coverage',
            value: '10 failures · v1',
            share: 0.10204081632653061,
            tone: 'muted',
            state: 'known'
          },
          {
            label: 'pr-report-density',
            value: '9 failures · v1',
            share: 0.09183673469387756,
            tone: 'muted',
            state: 'known'
          },
          {
            label: 'evidence-fresh',
            value: '8 failures · v1',
            share: 0.08163265306122448,
            tone: 'muted',
            state: 'known'
          },
          {
            label: 'vinaya check --all --diff-only',
            value: '5 failures',
            share: 0.05102040816326531,
            tone: 'muted',
            state: 'known'
          }
        ],
        unknowns: [
          {
            what: 'Determinism',
            why: 'no input fingerprint is recorded, and the recorded check version is one constant'
          }
        ],
        note: null,
        coverage: '63 runs · failures by check version'
      },
      {
        id: 'q8',
        number: 'Q8',
        question: 'Which findings recur?',
        figure: null,
        figureLabel: 'findings came back in a later round',
        figureTone: 'muted',
        bars: [
          {
            label: 'same finding stop',
            value: '1 run stopped on it',
            share: 0.015873015873015872,
            tone: 'destructive',
            state: 'known'
          },
          { label: 'recurring findings', value: 'unknown', share: null, tone: 'muted', state: 'unknown' }
        ],
        unknowns: [
          {
            what: 'Recurring findings',
            why: "the comparison's lists stay empty while review reports carry no finding state"
          }
        ],
        note: null,
        coverage: '63 runs'
      },
      {
        id: 'q9',
        number: 'Q9',
        question: 'Is the instruction version the problem?',
        figure: '2',
        figureLabel: 'process versions seen',
        figureTone: 'foreground',
        bars: [
          { label: '0.5.23', value: '62 runs · 2 rounds', share: 1, tone: 'primary', state: 'known' },
          { label: '0.5.24', value: '1 run · 2 rounds', share: 0.016129032258064516, tone: 'primary', state: 'known' }
        ],
        unknowns: [{ what: 'Unmet objectives', why: 'verdicts record no objectives' }],
        note: null,
        coverage: '63 runs · median rounds to green'
      },
      {
        id: 'q10',
        number: 'Q10',
        question: 'What change size converges?',
        figure: '1 round',
        figureLabel: 'median, at 3 files or fewer',
        figureTone: 'foreground',
        bars: [
          {
            label: '3 files or fewer',
            value: '6 runs · 1 round',
            share: 0.16216216216216217,
            tone: 'success',
            state: 'known'
          },
          {
            label: '4 to 10 files',
            value: '23 runs · 1 round',
            share: 0.6216216216216216,
            tone: 'success',
            state: 'known'
          },
          {
            label: '11 files or more',
            value: '8 runs · 1 round',
            share: 0.21621621621621623,
            tone: 'success',
            state: 'known'
          }
        ],
        unknowns: [],
        note: null,
        coverage: '37 green runs · a band needs 5 runs'
      },
      {
        id: 'confidence',
        number: 'Q11',
        question: 'Does stated confidence predict review outcome?',
        figure: '69%',
        figureLabel: 'of confident rounds were approved',
        figureTone: 'foreground',
        bars: [
          {
            label: '80 or more',
            value: '24 of 35 approved',
            share: 0.6857142857142857,
            tone: 'success',
            state: 'known'
          },
          {
            label: 'under 80',
            value: '13 of 14 approved',
            share: 0.9285714285714286,
            tone: 'destructive',
            state: 'known'
          }
        ],
        unknowns: [{ what: 'Rounds without a figure', why: '1 round stated no confidence or verdict' }],
        note: null,
        coverage: '50 rounds from round 2 on'
      }
    ],
    gap: null
  },
  { kind: 'empty', processRuns: { 'vinaya-strict': 63, superpowers: 0, gsd: 0 }, gap: null },
  {
    kind: 'answers',
    processRuns: { 'vinaya-strict': 216, superpowers: 0, gsd: 0 },
    coverage: { read: 216, used: 216, unfinished: 0, noWorkReference: 0 },
    counts: [
      { value: '11', label: 'ANSWERS', tone: 'foreground' },
      { value: '216', label: 'RUNS USED', tone: 'foreground' },
      { value: '1', label: 'PROCESS', tone: 'foreground' },
      {
        value: '44',
        label: 'REASONS UNKNOWN',
        tone: 'muted',
        hint: 'Each reason a figure could not be read, counted once however many runs it touches'
      },
      { value: '?', label: 'ESCAPES', tone: 'muted', hint: 'No revert or incident is recorded yet' }
    ],
    answers: [
      {
        id: 'q1',
        number: 'Q1',
        question: 'How often do runs reach green, by model?',
        figure: '193/216',
        figureLabel: 'runs went green',
        figureTone: 'foreground',
        bars: [
          { label: 'claude', value: '141 of 151 green', share: 0.9337748344370861, tone: 'success', state: 'known' },
          { label: 'claude-sonnet-5-5', value: '57 of 60 green', share: 0.95, tone: 'success', state: 'known' },
          { label: 'sonnet', value: '54 of 59 green', share: 0.9152542372881356, tone: 'success', state: 'known' },
          { label: 'opus', value: '40 of 42 green', share: 0.9523809523809523, tone: 'success', state: 'known' },
          { label: 'codex', value: '16 of 22 green', share: 0.7272727272727273, tone: 'success', state: 'known' }
        ],
        unknowns: [
          { what: 'Model · 36 runs', why: 'no seat of the run names a model' },
          { what: 'Time to green · 12 runs', why: 'no time to green recorded' }
        ],
        note: null,
        coverage: '216 runs · per model used'
      },
      {
        id: 'q2',
        number: 'Q2',
        question: 'How often do reviewers ask for changes?',
        figure: '9%',
        figureLabel: 'of 572 verdicts asked for changes',
        figureTone: 'foreground',
        bars: [
          {
            label: 'code-reviewer',
            value: '48 of 286 sent back',
            share: 0.16783216783216784,
            tone: 'destructive',
            state: 'known'
          },
          {
            label: 'security',
            value: '5 of 286 sent back',
            share: 0.017482517482517484,
            tone: 'destructive',
            state: 'known'
          }
        ],
        unknowns: [
          { what: 'Findings by severity, per seat', why: 'the run summary records severity per round, not per seat' },
          { what: 'Round findings · 9 runs', why: 'no review verdicts recorded for the round' }
        ],
        note: null,
        coverage: '216 runs · 572 verdicts'
      },
      {
        id: 'q3',
        number: 'Q3',
        question: 'What does a unit of work cost?',
        figure: '5.4M',
        figureLabel: 'tokens for the median task, all seats',
        figureTone: 'foreground',
        bars: [
          {
            label: 'developer',
            value: '2.0B · 42 left out',
            share: 0.895979405035028,
            tone: 'primary',
            state: 'known'
          },
          {
            label: 'code-reviewer',
            value: '143M · 38 left out',
            share: 0.06326840222883595,
            tone: 'primary',
            state: 'known'
          },
          { label: 'security', value: '92M · 36 left out', share: 0.04075219273613598, tone: 'primary', state: 'known' }
        ],
        unknowns: [
          {
            what: 'Tokens of 116 seats on tasks',
            why: 'the seat recorded no input, output or cache-read count there, so its bar leaves the task out'
          },
          { what: 'Cost in money for 340 seats', why: 'their agents report tokens, not price' },
          { what: 'Developer cache-read tokens', why: '1 of 1 runs record no complete cache-read tokens' }
        ],
        note: null,
        coverage: '216 runs · 157 of 201 tasks recorded every seat'
      },
      {
        id: 'q4',
        number: 'Q4',
        question: 'Where does the time go?',
        figure: '33m 25s',
        figureLabel: 'median task, start to ready',
        figureTone: 'foreground',
        bars: [
          { label: 'agents working', value: '13m 17s', share: 0.5561139437395811, tone: 'primary', state: 'known' },
          { label: 'checks', value: '10m 36s', share: 0.44388605626041894, tone: 'primary', state: 'known' },
          { label: 'waiting', value: '0s', share: 0, tone: 'muted', state: 'known' }
        ],
        unknowns: [
          { what: 'Waited · 14 runs', why: '1 pause(s) not ended' },
          { what: 'Agent time.code-reviewer · 5 runs', why: 'no agent span for the seat' }
        ],
        note: null,
        coverage: '216 runs · overlapping agents counted once'
      },
      {
        id: 'q5',
        number: 'Q5',
        question: 'Does the product catch anything?',
        figure: '171',
        figureLabel: 'check failures; findings resolved unknown',
        figureTone: 'foreground',
        bars: [
          { label: 'check failures', value: '171', share: 1, tone: 'destructive', state: 'known' },
          { label: 'findings resolved', value: 'unknown', share: null, tone: 'muted', state: 'unknown' },
          { label: 'escapes: reverts', value: 'unknown', share: null, tone: 'muted', state: 'unknown' }
        ],
        unknowns: [
          {
            what: 'Findings resolved',
            why: "the comparison's lists stay empty while review reports carry no finding state"
          },
          { what: 'Escapes', why: 'nothing in the harness records a revert or an incident yet' }
        ],
        note: null,
        coverage: '216 runs'
      },
      {
        id: 'q6',
        number: 'Q6',
        question: 'Which checks fail most often?',
        figure: 'pr-premise-reassert',
        figureLabel: '63 of 171 check failures',
        figureTone: 'foreground',
        bars: [
          {
            label: 'pr-premise-reassert',
            value: '63 failures',
            share: 0.3684210526315789,
            tone: 'destructive',
            state: 'known'
          },
          {
            label: 'pr-report-density',
            value: '17 failures',
            share: 0.09941520467836257,
            tone: 'destructive',
            state: 'known'
          },
          {
            label: 'changeset-coverage',
            value: '11 failures',
            share: 0.06432748538011696,
            tone: 'destructive',
            state: 'known'
          },
          {
            label: 'evidence-fresh',
            value: '11 failures',
            share: 0.06432748538011696,
            tone: 'destructive',
            state: 'known'
          },
          {
            label: 'dispatch-readiness',
            value: '7 failures',
            share: 0.04093567251461988,
            tone: 'destructive',
            state: 'known'
          }
        ],
        unknowns: [
          { what: 'Time to fix a failure', why: "a check's pass is not recorded" },
          { what: 'False rejections', why: 'no labels recorded' }
        ],
        note: null,
        coverage: '170 runs ran checks · 25231 ran, 25041 passed'
      },
      {
        id: 'q7',
        number: 'Q7',
        question: 'Are checks deterministic?',
        figure: null,
        figureLabel: 'whether a check answers the same twice',
        figureTone: 'muted',
        bars: [
          {
            label: 'pr-premise-reassert',
            value: '63 failures · v1',
            share: 0.3684210526315789,
            tone: 'muted',
            state: 'known'
          },
          {
            label: 'pr-report-density',
            value: '17 failures · v1',
            share: 0.09941520467836257,
            tone: 'muted',
            state: 'known'
          },
          {
            label: 'changeset-coverage',
            value: '11 failures · v1',
            share: 0.06432748538011696,
            tone: 'muted',
            state: 'known'
          },
          {
            label: 'evidence-fresh',
            value: '11 failures · v1',
            share: 0.06432748538011696,
            tone: 'muted',
            state: 'known'
          },
          {
            label: 'dispatch-readiness',
            value: '7 failures · v1',
            share: 0.04093567251461988,
            tone: 'muted',
            state: 'known'
          }
        ],
        unknowns: [
          {
            what: 'Determinism',
            why: 'no input fingerprint is recorded, and the recorded check version is one constant'
          }
        ],
        note: null,
        coverage: '216 runs · failures by check version'
      },
      {
        id: 'q8',
        number: 'Q8',
        question: 'Which findings recur?',
        figure: null,
        figureLabel: 'findings came back in a later round',
        figureTone: 'muted',
        bars: [
          {
            label: 'same finding stop',
            value: '2 runs stopped on it',
            share: 0.009259259259259259,
            tone: 'destructive',
            state: 'known'
          },
          { label: 'recurring findings', value: 'unknown', share: null, tone: 'muted', state: 'unknown' }
        ],
        unknowns: [
          {
            what: 'Recurring findings',
            why: "the comparison's lists stay empty while review reports carry no finding state"
          }
        ],
        note: null,
        coverage: '216 runs'
      },
      {
        id: 'q9',
        number: 'Q9',
        question: 'Is the instruction version the problem?',
        figure: '14',
        figureLabel: 'process versions seen',
        figureTone: 'foreground',
        bars: [
          { label: '0.5.10', value: '6 runs · 2 rounds', share: 0.09230769230769231, tone: 'primary', state: 'known' },
          { label: '0.5.11', value: '24 runs · 3 rounds', share: 0.36923076923076925, tone: 'primary', state: 'known' },
          { label: '0.5.12', value: '11 runs · 2 rounds', share: 0.16923076923076924, tone: 'primary', state: 'known' },
          { label: '0.5.14', value: '2 runs · 1 round', share: 0.03076923076923077, tone: 'primary', state: 'known' },
          { label: '0.5.15', value: '1 run · 1 round', share: 0.015384615384615385, tone: 'primary', state: 'known' }
        ],
        unknowns: [{ what: 'Unmet objectives', why: 'verdicts record no objectives' }],
        note: null,
        coverage: '216 runs · median rounds to green'
      },
      {
        id: 'q10',
        number: 'Q10',
        question: 'What change size converges?',
        figure: '1 round',
        figureLabel: 'median, at 3 files or fewer',
        figureTone: 'foreground',
        bars: [
          {
            label: '3 files or fewer',
            value: '18 runs · 1 round',
            share: 0.14173228346456693,
            tone: 'success',
            state: 'known'
          },
          {
            label: '4 to 10 files',
            value: '72 runs · 1 round',
            share: 0.5669291338582677,
            tone: 'success',
            state: 'known'
          },
          {
            label: '11 files or more',
            value: '37 runs · 2 rounds',
            share: 0.29133858267716534,
            tone: 'warning',
            state: 'known'
          }
        ],
        unknowns: [],
        note: null,
        coverage: '127 green runs · a band needs 5 runs'
      },
      {
        id: 'confidence',
        number: 'Q11',
        question: 'Does stated confidence predict review outcome?',
        figure: '84%',
        figureLabel: 'of confident rounds were approved',
        figureTone: 'foreground',
        bars: [
          {
            label: '80 or more',
            value: '72 of 86 approved',
            share: 0.8372093023255814,
            tone: 'success',
            state: 'known'
          },
          {
            label: 'under 80',
            value: '34 of 36 approved',
            share: 0.9444444444444444,
            tone: 'destructive',
            state: 'known'
          }
        ],
        unknowns: [{ what: 'Rounds without a figure', why: '44 rounds stated no confidence or verdict' }],
        note: null,
        coverage: '166 rounds from round 2 on'
      }
    ],
    gap: null
  },
  { kind: 'empty', processRuns: { 'vinaya-strict': 216, superpowers: 0, gsd: 0 }, gap: null }
] as unknown as readonly Shown[]

/** Which picture each `period|process` pair shows. */
const BY_FILTERS: Readonly<Record<string, number>> = {
  '7d|vinaya-strict': 0,
  '7d|superpowers': 1,
  '7d|gsd': 1,
  '30d|vinaya-strict': 2,
  '30d|superpowers': 3,
  '30d|gsd': 3,
  '90d|vinaya-strict': 2,
  '90d|superpowers': 3,
  '90d|gsd': 3,
  'all|vinaya-strict': 2,
  'all|superpowers': 3,
  'all|gsd': 3
}

/** The snapshot's picture under `filters`, always of `atta-labs/vinaya`, the one repository it holds. */
export function snapshotStatisticsPicture(filters: StatisticsFilters): StatisticsPicture {
  const shown = PICTURES[BY_FILTERS[`${filters.period}|${filters.process}`] ?? 0] as Shown
  return { ...shown, filters: { ...filters, repository: 'atta-labs/vinaya' } } as StatisticsPicture
}

/** Every answer opened, over the last 30 days of Vinaya strict runs, with the first runs behind each row. */
const DETAILS: Readonly<Partial<Record<StatisticsAnswerId, StatisticsAnswerDetail>>> = {
  q1: {
    answer: {
      id: 'q1',
      number: 'Q1',
      question: 'How often do runs reach green, by model?',
      figure: '193/216',
      figureLabel: 'runs went green',
      figureTone: 'foreground',
      bars: [
        { label: 'claude', value: '141 of 151 green', share: 0.9337748344370861, tone: 'success', state: 'known' },
        { label: 'claude-sonnet-5-5', value: '57 of 60 green', share: 0.95, tone: 'success', state: 'known' },
        { label: 'sonnet', value: '54 of 59 green', share: 0.9152542372881356, tone: 'success', state: 'known' },
        { label: 'opus', value: '40 of 42 green', share: 0.9523809523809523, tone: 'success', state: 'known' },
        { label: 'codex', value: '16 of 22 green', share: 0.7272727272727273, tone: 'success', state: 'known' }
      ],
      unknowns: [
        { what: 'Model · 36 runs', why: 'no seat of the run names a model' },
        { what: 'Time to green · 12 runs', why: 'no time to green recorded' }
      ],
      note: null,
      coverage: '216 runs · per model used'
    },
    summary:
      'Runs started and finished per model, as each seat recorded it. A run counts under every model one of its seats used, so the rows add up to more than the runs read.',
    coverage: [
      { value: '216', label: 'RUNS READ', tone: 'foreground' },
      { value: '216', label: 'USED', tone: 'foreground' },
      { value: '0', label: 'UNFINISHED · LEFT OUT', tone: 'muted', hint: 'Their run has not ended yet' },
      {
        value: '0',
        label: 'NO WORK REFERENCE · LEFT OUT',
        tone: 'muted',
        hint: 'Finished, but named no task, plan task or phase'
      },
      {
        value: '2',
        label: 'REASONS UNKNOWN',
        tone: 'muted',
        hint: 'Each reason a figure could not be read, counted once however many runs it touches'
      }
    ],
    tableLabel: 'How often do runs reach green, by model?',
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
      {
        key: 'claude',
        cells: [
          { kind: 'text', text: '151', tone: 'foreground' },
          { kind: 'text', text: '141', tone: 'success' },
          { kind: 'text', text: '48', tone: 'muted' },
          { kind: 'text', text: '0', tone: 'muted' },
          { kind: 'rounds', counts: [51, 55, 35] },
          { kind: 'text', text: '33m 28s median', tone: 'muted' }
        ],
        runCount: 151,
        runs: [
          {
            id: '00fd3a20-9bf2-4330-9930-62ca070ad85c',
            state: 'green',
            title: 'Task #2497',
            repository: 'atta-labs/vinaya',
            reference: '#2497',
            taskNumber: 2497,
            process: 'vinaya strict 0.5.23',
            rounds: '1 round',
            time: '19m 34s'
          },
          {
            id: '02546828-3b02-40aa-8078-cdeb646c4c47',
            state: 'green',
            title: 'Task #2387',
            repository: 'atta-labs/vinaya',
            reference: '#2387',
            taskNumber: 2387,
            process: 'vinaya strict 0.5.18',
            rounds: '2 rounds',
            time: '41m 54s'
          },
          {
            id: '03cb7096-78d2-46e0-be60-5d9c5f7a7ef5',
            state: 'green',
            title: 'Task #2305',
            repository: 'atta-labs/vinaya',
            reference: '#2305',
            taskNumber: 2305,
            process: 'vinaya strict 0.5.14',
            rounds: '1 round',
            time: '25m 35s'
          },
          {
            id: '057d096e-78b1-4a71-a1cf-6d188248cf45',
            state: 'green',
            title: 'Task #2418',
            repository: 'atta-labs/vinaya',
            reference: '#2418',
            taskNumber: 2418,
            process: 'vinaya strict 0.5.18',
            rounds: '1 round',
            time: '5m 34s'
          },
          {
            id: '06c9c2f7-d1c1-45c5-8b8e-3ce81b9ff44c',
            state: 'green',
            title: 'Task #2499',
            repository: 'atta-labs/vinaya',
            reference: '#2499',
            taskNumber: 2499,
            process: 'vinaya strict 0.5.23',
            rounds: '2 rounds',
            time: '39m 04s'
          }
        ]
      },
      {
        key: 'claude-sonnet-5-5',
        cells: [
          { kind: 'text', text: '60', tone: 'foreground' },
          { kind: 'text', text: '57', tone: 'success' },
          { kind: 'text', text: '24', tone: 'muted' },
          { kind: 'text', text: '0', tone: 'muted' },
          { kind: 'rounds', counts: [16, 16, 25] },
          { kind: 'text', text: '35m 33s median', tone: 'muted' }
        ],
        runCount: 60,
        runs: [
          {
            id: '03cb7096-78d2-46e0-be60-5d9c5f7a7ef5',
            state: 'green',
            title: 'Task #2305',
            repository: 'atta-labs/vinaya',
            reference: '#2305',
            taskNumber: 2305,
            process: 'vinaya strict 0.5.14',
            rounds: '1 round',
            time: '25m 35s'
          },
          {
            id: '074eef54-ea82-460b-81cb-87ae299ccd5b',
            state: 'green',
            title: 'Task #2309',
            repository: 'atta-labs/vinaya',
            reference: '#2309',
            taskNumber: 2309,
            process: 'vinaya strict 0.5.12',
            rounds: '1 round',
            time: '19m 57s'
          },
          {
            id: '0d147d87-bf11-4f98-ac0e-efcb4404ff05',
            state: 'green',
            title: 'Task #2263',
            repository: 'atta-labs/vinaya',
            reference: '#2263',
            taskNumber: 2263,
            process: 'vinaya strict',
            rounds: '3 rounds',
            time: '1h 15m'
          },
          {
            id: '0d7906e1-bc30-4ea0-a9db-93b40a7f78a6',
            state: 'green',
            title: 'Task #2296',
            repository: 'atta-labs/vinaya',
            reference: '#2296',
            taskNumber: 2296,
            process: 'vinaya strict 0.5.11',
            rounds: '2 rounds',
            time: '1h 05m'
          },
          {
            id: '12900a45-7a61-40ad-a794-736ffe3444d0',
            state: 'green',
            title: 'Task #2212',
            repository: 'atta-labs/vinaya',
            reference: '#2212',
            taskNumber: 2212,
            process: 'vinaya strict 0.5.11',
            rounds: '4 rounds',
            time: '3h 03m'
          }
        ]
      },
      {
        key: 'sonnet',
        cells: [
          { kind: 'text', text: '59', tone: 'foreground' },
          { kind: 'text', text: '54', tone: 'success' },
          { kind: 'text', text: '22', tone: 'muted' },
          { kind: 'text', text: '0', tone: 'muted' },
          { kind: 'rounds', counts: [24, 19, 11] },
          { kind: 'text', text: '25m 34s median', tone: 'muted' }
        ],
        runCount: 59,
        runs: [
          {
            id: '00fd3a20-9bf2-4330-9930-62ca070ad85c',
            state: 'green',
            title: 'Task #2497',
            repository: 'atta-labs/vinaya',
            reference: '#2497',
            taskNumber: 2497,
            process: 'vinaya strict 0.5.23',
            rounds: '1 round',
            time: '19m 34s'
          },
          {
            id: '092020ab-dde4-45a2-a5ee-4c425f6baea9',
            state: 'green',
            title: 'Task #2457',
            repository: 'atta-labs/vinaya',
            reference: '#2457',
            taskNumber: 2457,
            process: 'vinaya strict 0.5.21',
            rounds: '3 rounds',
            time: '1h 25m'
          },
          {
            id: '0f325ac9-b11b-4903-a784-7837891c7a2a',
            state: 'green',
            title: 'Task #2510',
            repository: 'atta-labs/vinaya',
            reference: '#2510',
            taskNumber: 2510,
            process: 'vinaya strict 0.5.23',
            rounds: '1 round',
            time: '20m 11s'
          },
          {
            id: '15ba207a-0faa-47a8-a523-a515b3d5fd98',
            state: 'paused',
            title: 'Task #2426',
            repository: 'atta-labs/vinaya',
            reference: '#2426',
            taskNumber: 2426,
            process: 'vinaya strict 0.5.18',
            rounds: '1 round',
            time: '16m 25s'
          },
          {
            id: '19d152d2-e9b6-4be5-857d-445980b273df',
            state: 'green',
            title: 'Task #2458',
            repository: 'atta-labs/vinaya',
            reference: '#2458',
            taskNumber: 2458,
            process: 'vinaya strict 0.5.22',
            rounds: '2 rounds',
            time: '23m 30s'
          }
        ]
      },
      {
        key: 'opus',
        cells: [
          { kind: 'text', text: '42', tone: 'foreground' },
          { kind: 'text', text: '40', tone: 'success' },
          { kind: 'text', text: '12', tone: 'muted' },
          { kind: 'text', text: '0', tone: 'muted' },
          { kind: 'rounds', counts: [11, 23, 6] },
          { kind: 'text', text: '37m 47s median', tone: 'muted' }
        ],
        runCount: 42,
        runs: [
          {
            id: '02546828-3b02-40aa-8078-cdeb646c4c47',
            state: 'green',
            title: 'Task #2387',
            repository: 'atta-labs/vinaya',
            reference: '#2387',
            taskNumber: 2387,
            process: 'vinaya strict 0.5.18',
            rounds: '2 rounds',
            time: '41m 54s'
          },
          {
            id: '057d096e-78b1-4a71-a1cf-6d188248cf45',
            state: 'green',
            title: 'Task #2418',
            repository: 'atta-labs/vinaya',
            reference: '#2418',
            taskNumber: 2418,
            process: 'vinaya strict 0.5.18',
            rounds: '1 round',
            time: '5m 34s'
          },
          {
            id: '06c9c2f7-d1c1-45c5-8b8e-3ce81b9ff44c',
            state: 'green',
            title: 'Task #2499',
            repository: 'atta-labs/vinaya',
            reference: '#2499',
            taskNumber: 2499,
            process: 'vinaya strict 0.5.23',
            rounds: '2 rounds',
            time: '39m 04s'
          },
          {
            id: '0ad2d110-4191-4b10-8572-22979ce3377a',
            state: 'paused',
            title: 'Task #2541',
            repository: 'atta-labs/vinaya',
            reference: '#2541',
            taskNumber: 2541,
            process: 'vinaya strict 0.5.23',
            rounds: '3 rounds',
            time: '20h 24m',
            sweptBecause: 'pull request merged'
          },
          {
            id: '15c251a5-715e-49ef-a6b3-4070d5139664',
            state: 'green',
            title: 'Task #2453',
            repository: 'atta-labs/vinaya',
            reference: '#2453',
            taskNumber: 2453,
            process: 'vinaya strict 0.5.20',
            rounds: '2 rounds',
            time: '10m 48s'
          }
        ]
      },
      {
        key: 'codex',
        cells: [
          { kind: 'text', text: '22', tone: 'foreground' },
          { kind: 'text', text: '16', tone: 'success' },
          { kind: 'text', text: '18', tone: 'muted' },
          { kind: 'text', text: '0', tone: 'muted' },
          { kind: 'rounds', counts: [3, 3, 10] },
          { kind: 'text', text: '27m 12s median', tone: 'muted' }
        ],
        runCount: 22,
        runs: [
          {
            id: '25074c36-761c-4b67-8c94-a9d91c4819e1',
            state: 'paused',
            title: 'Task #2571',
            repository: 'atta-labs/vinaya',
            reference: '#2571',
            taskNumber: 2571,
            process: 'vinaya strict 0.5.23',
            rounds: '4 rounds',
            time: '22h 03m',
            sweptBecause: 'issue closed'
          },
          {
            id: '2746febe-fc07-4679-acf6-5a121b5cfac1',
            state: 'paused',
            title: 'Task #2503',
            repository: 'atta-labs/vinaya',
            reference: '#2503',
            taskNumber: 2503,
            process: 'vinaya strict 0.5.23',
            rounds: '4 rounds',
            time: '11h 26m',
            sweptBecause: 'issue closed'
          },
          {
            id: '2f47f539-c773-4fe8-8268-545b1d6e846d',
            state: 'green',
            title: 'Task #2532',
            repository: 'atta-labs/vinaya',
            reference: '#2532',
            taskNumber: 2532,
            process: 'vinaya strict 0.5.23',
            rounds: '4 rounds',
            time: '27m 12s'
          },
          {
            id: '3c0a5b7f-3b26-41da-8a69-260a0009ee88',
            state: 'paused',
            title: 'Task #2566',
            repository: 'atta-labs/vinaya',
            reference: '#2566',
            taskNumber: 2566,
            process: 'vinaya strict 0.5.23',
            rounds: '1 round',
            time: '33m 42s',
            sweptBecause: 'pull request merged'
          },
          {
            id: '3e3b7462-35d7-4bf9-9e67-a78126fb84ed',
            state: 'green',
            title: 'Task #2530',
            repository: 'atta-labs/vinaya',
            reference: '#2530',
            taskNumber: 2530,
            process: 'vinaya strict 0.5.23',
            rounds: '3 rounds',
            time: '28m 28s'
          }
        ]
      },
      {
        key: 'gpt-6.2-sol',
        cells: [
          { kind: 'text', text: '12', tone: 'foreground' },
          { kind: 'text', text: '11', tone: 'success' },
          { kind: 'text', text: '10', tone: 'muted' },
          { kind: 'text', text: '0', tone: 'muted' },
          { kind: 'rounds', counts: [1, 2, 8] },
          { kind: 'text', text: '28m 28s median', tone: 'muted' }
        ],
        runCount: 12,
        runs: [
          {
            id: '2f47f539-c773-4fe8-8268-545b1d6e846d',
            state: 'green',
            title: 'Task #2532',
            repository: 'atta-labs/vinaya',
            reference: '#2532',
            taskNumber: 2532,
            process: 'vinaya strict 0.5.23',
            rounds: '4 rounds',
            time: '27m 12s'
          },
          {
            id: '3e3b7462-35d7-4bf9-9e67-a78126fb84ed',
            state: 'green',
            title: 'Task #2530',
            repository: 'atta-labs/vinaya',
            reference: '#2530',
            taskNumber: 2530,
            process: 'vinaya strict 0.5.23',
            rounds: '3 rounds',
            time: '28m 28s'
          },
          {
            id: '45cbaab7-a777-495c-be28-0742eeabc290',
            state: 'green',
            title: 'Task #2526',
            repository: 'atta-labs/vinaya',
            reference: '#2526',
            taskNumber: 2526,
            process: 'vinaya strict 0.5.23',
            rounds: '5 rounds',
            time: '42m 02s'
          },
          {
            id: '52459a0a-40ae-45ae-b690-bd4bf786d33b',
            state: 'green',
            title: 'Task #2582',
            repository: 'atta-labs/vinaya',
            reference: '#2582',
            taskNumber: 2582,
            process: 'vinaya strict 0.5.23',
            rounds: '1 round',
            time: '3m 34s'
          },
          {
            id: '59d4a8df-180e-4ae2-829c-8bf77615b51b',
            state: 'green',
            title: 'Task #2294',
            repository: 'atta-labs/vinaya',
            reference: '#2294',
            taskNumber: 2294,
            process: 'vinaya strict 0.5.11',
            rounds: '4 rounds',
            time: '29m 00s'
          }
        ]
      },
      {
        key: 'haiku',
        cells: [
          { kind: 'text', text: '1', tone: 'foreground' },
          { kind: 'text', text: '1', tone: 'success' },
          { kind: 'text', text: '1', tone: 'muted' },
          { kind: 'text', text: '0', tone: 'muted' },
          { kind: 'rounds', counts: [1, 0, 0] },
          { kind: 'text', text: 'unknown', tone: 'muted' }
        ],
        runCount: 1,
        runs: [
          {
            id: '8d9315ff-f88b-46e1-87f8-d3f7585b2b5c',
            state: 'green',
            title: 'Task #2358',
            repository: 'atta-labs/vinaya',
            reference: '#2358',
            taskNumber: 2358,
            process: 'vinaya strict 0.5.16',
            rounds: '1 round',
            time: '30m 42s',
            sweptBecause: 'pull request merged'
          }
        ]
      }
    ],
    gap: null,
    footnote:
      'Each figure keeps the runs it was built from. Answers describe what the Log recorded; they never say one choice caused another.'
  },
  q2: {
    answer: {
      id: 'q2',
      number: 'Q2',
      question: 'How often do reviewers ask for changes?',
      figure: '9%',
      figureLabel: 'of 572 verdicts asked for changes',
      figureTone: 'foreground',
      bars: [
        {
          label: 'code-reviewer',
          value: '48 of 286 sent back',
          share: 0.16783216783216784,
          tone: 'destructive',
          state: 'known'
        },
        {
          label: 'security',
          value: '5 of 286 sent back',
          share: 0.017482517482517484,
          tone: 'destructive',
          state: 'known'
        }
      ],
      unknowns: [
        { what: 'Findings by severity, per seat', why: 'the run summary records severity per round, not per seat' },
        { what: 'Round findings · 9 runs', why: 'no review verdicts recorded for the round' }
      ],
      note: null,
      coverage: '216 runs · 572 verdicts'
    },
    summary:
      'Each review seat’s verdicts, and how many asked for changes. A seat is named as the run recorded it; findings that name no seat are counted apart.',
    coverage: [
      { value: '216', label: 'RUNS READ', tone: 'foreground' },
      { value: '216', label: 'USED', tone: 'foreground' },
      { value: '0', label: 'UNFINISHED · LEFT OUT', tone: 'muted', hint: 'Their run has not ended yet' },
      {
        value: '0',
        label: 'NO WORK REFERENCE · LEFT OUT',
        tone: 'muted',
        hint: 'Finished, but named no task, plan task or phase'
      },
      {
        value: '4',
        label: 'REASONS UNKNOWN',
        tone: 'muted',
        hint: 'Each reason a figure could not be read, counted once however many runs it touches'
      }
    ],
    tableLabel: 'How often do reviewers ask for changes?',
    keyLabel: 'SEAT',
    columns: [{ label: 'VALUE', kind: 'end' }],
    rows: [
      {
        key: 'code-reviewer',
        cells: [{ kind: 'text', text: '48 of 286 sent back', tone: 'foreground' }],
        runCount: 166,
        runs: [
          {
            id: '00fd3a20-9bf2-4330-9930-62ca070ad85c',
            state: 'green',
            title: 'Task #2497',
            repository: 'atta-labs/vinaya',
            reference: '#2497',
            taskNumber: 2497,
            process: 'vinaya strict 0.5.23',
            rounds: '1 round',
            time: '19m 34s'
          },
          {
            id: '02546828-3b02-40aa-8078-cdeb646c4c47',
            state: 'green',
            title: 'Task #2387',
            repository: 'atta-labs/vinaya',
            reference: '#2387',
            taskNumber: 2387,
            process: 'vinaya strict 0.5.18',
            rounds: '2 rounds',
            time: '41m 54s'
          },
          {
            id: '03cb7096-78d2-46e0-be60-5d9c5f7a7ef5',
            state: 'green',
            title: 'Task #2305',
            repository: 'atta-labs/vinaya',
            reference: '#2305',
            taskNumber: 2305,
            process: 'vinaya strict 0.5.14',
            rounds: '1 round',
            time: '25m 35s'
          },
          {
            id: '057d096e-78b1-4a71-a1cf-6d188248cf45',
            state: 'green',
            title: 'Task #2418',
            repository: 'atta-labs/vinaya',
            reference: '#2418',
            taskNumber: 2418,
            process: 'vinaya strict 0.5.18',
            rounds: '1 round',
            time: '5m 34s'
          },
          {
            id: '06c9c2f7-d1c1-45c5-8b8e-3ce81b9ff44c',
            state: 'green',
            title: 'Task #2499',
            repository: 'atta-labs/vinaya',
            reference: '#2499',
            taskNumber: 2499,
            process: 'vinaya strict 0.5.23',
            rounds: '2 rounds',
            time: '39m 04s'
          }
        ]
      },
      {
        key: 'security',
        cells: [{ kind: 'text', text: '5 of 286 sent back', tone: 'foreground' }],
        runCount: 166,
        runs: [
          {
            id: '00fd3a20-9bf2-4330-9930-62ca070ad85c',
            state: 'green',
            title: 'Task #2497',
            repository: 'atta-labs/vinaya',
            reference: '#2497',
            taskNumber: 2497,
            process: 'vinaya strict 0.5.23',
            rounds: '1 round',
            time: '19m 34s'
          },
          {
            id: '02546828-3b02-40aa-8078-cdeb646c4c47',
            state: 'green',
            title: 'Task #2387',
            repository: 'atta-labs/vinaya',
            reference: '#2387',
            taskNumber: 2387,
            process: 'vinaya strict 0.5.18',
            rounds: '2 rounds',
            time: '41m 54s'
          },
          {
            id: '03cb7096-78d2-46e0-be60-5d9c5f7a7ef5',
            state: 'green',
            title: 'Task #2305',
            repository: 'atta-labs/vinaya',
            reference: '#2305',
            taskNumber: 2305,
            process: 'vinaya strict 0.5.14',
            rounds: '1 round',
            time: '25m 35s'
          },
          {
            id: '057d096e-78b1-4a71-a1cf-6d188248cf45',
            state: 'green',
            title: 'Task #2418',
            repository: 'atta-labs/vinaya',
            reference: '#2418',
            taskNumber: 2418,
            process: 'vinaya strict 0.5.18',
            rounds: '1 round',
            time: '5m 34s'
          },
          {
            id: '06c9c2f7-d1c1-45c5-8b8e-3ce81b9ff44c',
            state: 'green',
            title: 'Task #2499',
            repository: 'atta-labs/vinaya',
            reference: '#2499',
            taskNumber: 2499,
            process: 'vinaya strict 0.5.23',
            rounds: '2 rounds',
            time: '39m 04s'
          }
        ]
      }
    ],
    gap: null,
    footnote:
      'Each figure keeps the runs it was built from. Answers describe what the Log recorded; they never say one choice caused another.'
  },
  q3: {
    answer: {
      id: 'q3',
      number: 'Q3',
      question: 'What does a unit of work cost?',
      figure: '5.4M',
      figureLabel: 'tokens for the median task, all seats',
      figureTone: 'foreground',
      bars: [
        { label: 'developer', value: '2.0B · 42 left out', share: 0.895979405035028, tone: 'primary', state: 'known' },
        {
          label: 'code-reviewer',
          value: '143M · 38 left out',
          share: 0.06326840222883595,
          tone: 'primary',
          state: 'known'
        },
        { label: 'security', value: '92M · 36 left out', share: 0.04075219273613598, tone: 'primary', state: 'known' }
      ],
      unknowns: [
        {
          what: 'Tokens of 116 seats on tasks',
          why: 'the seat recorded no input, output or cache-read count there, so its bar leaves the task out'
        },
        { what: 'Cost in money for 340 seats', why: 'their agents report tokens, not price' },
        { what: 'Developer cache-read tokens', why: '1 of 1 runs record no complete cache-read tokens' }
      ],
      note: null,
      coverage: '216 runs · 157 of 201 tasks recorded every seat'
    },
    summary:
      'Tokens per task and seat (input, output and cache reads), added over the task’s runs. A task’s total counts only when every seat recorded its usage.',
    coverage: [
      { value: '216', label: 'RUNS READ', tone: 'foreground' },
      { value: '216', label: 'USED', tone: 'foreground' },
      { value: '0', label: 'UNFINISHED · LEFT OUT', tone: 'muted', hint: 'Their run has not ended yet' },
      {
        value: '0',
        label: 'NO WORK REFERENCE · LEFT OUT',
        tone: 'muted',
        hint: 'Finished, but named no task, plan task or phase'
      },
      {
        value: '12',
        label: 'REASONS UNKNOWN',
        tone: 'muted',
        hint: 'Each reason a figure could not be read, counted once however many runs it touches'
      }
    ],
    tableLabel: 'What does a unit of work cost?',
    keyLabel: 'SEAT',
    columns: [{ label: 'VALUE', kind: 'end' }],
    rows: [
      {
        key: 'developer',
        cells: [{ kind: 'text', text: '2.0B · 42 left out', tone: 'foreground' }],
        runCount: 161,
        runs: [
          {
            id: '00fd3a20-9bf2-4330-9930-62ca070ad85c',
            state: 'green',
            title: 'Task #2497',
            repository: 'atta-labs/vinaya',
            reference: '#2497',
            taskNumber: 2497,
            process: 'vinaya strict 0.5.23',
            rounds: '1 round',
            time: '19m 34s'
          },
          {
            id: '02546828-3b02-40aa-8078-cdeb646c4c47',
            state: 'green',
            title: 'Task #2387',
            repository: 'atta-labs/vinaya',
            reference: '#2387',
            taskNumber: 2387,
            process: 'vinaya strict 0.5.18',
            rounds: '2 rounds',
            time: '41m 54s'
          },
          {
            id: '03cb7096-78d2-46e0-be60-5d9c5f7a7ef5',
            state: 'green',
            title: 'Task #2305',
            repository: 'atta-labs/vinaya',
            reference: '#2305',
            taskNumber: 2305,
            process: 'vinaya strict 0.5.14',
            rounds: '1 round',
            time: '25m 35s'
          },
          {
            id: '057d096e-78b1-4a71-a1cf-6d188248cf45',
            state: 'green',
            title: 'Task #2418',
            repository: 'atta-labs/vinaya',
            reference: '#2418',
            taskNumber: 2418,
            process: 'vinaya strict 0.5.18',
            rounds: '1 round',
            time: '5m 34s'
          },
          {
            id: '06c9c2f7-d1c1-45c5-8b8e-3ce81b9ff44c',
            state: 'green',
            title: 'Task #2499',
            repository: 'atta-labs/vinaya',
            reference: '#2499',
            taskNumber: 2499,
            process: 'vinaya strict 0.5.23',
            rounds: '2 rounds',
            time: '39m 04s'
          }
        ]
      },
      {
        key: 'code-reviewer',
        cells: [{ kind: 'text', text: '143M · 38 left out', tone: 'foreground' }],
        runCount: 166,
        runs: [
          {
            id: '00fd3a20-9bf2-4330-9930-62ca070ad85c',
            state: 'green',
            title: 'Task #2497',
            repository: 'atta-labs/vinaya',
            reference: '#2497',
            taskNumber: 2497,
            process: 'vinaya strict 0.5.23',
            rounds: '1 round',
            time: '19m 34s'
          },
          {
            id: '02546828-3b02-40aa-8078-cdeb646c4c47',
            state: 'green',
            title: 'Task #2387',
            repository: 'atta-labs/vinaya',
            reference: '#2387',
            taskNumber: 2387,
            process: 'vinaya strict 0.5.18',
            rounds: '2 rounds',
            time: '41m 54s'
          },
          {
            id: '03cb7096-78d2-46e0-be60-5d9c5f7a7ef5',
            state: 'green',
            title: 'Task #2305',
            repository: 'atta-labs/vinaya',
            reference: '#2305',
            taskNumber: 2305,
            process: 'vinaya strict 0.5.14',
            rounds: '1 round',
            time: '25m 35s'
          },
          {
            id: '057d096e-78b1-4a71-a1cf-6d188248cf45',
            state: 'green',
            title: 'Task #2418',
            repository: 'atta-labs/vinaya',
            reference: '#2418',
            taskNumber: 2418,
            process: 'vinaya strict 0.5.18',
            rounds: '1 round',
            time: '5m 34s'
          },
          {
            id: '06c9c2f7-d1c1-45c5-8b8e-3ce81b9ff44c',
            state: 'green',
            title: 'Task #2499',
            repository: 'atta-labs/vinaya',
            reference: '#2499',
            taskNumber: 2499,
            process: 'vinaya strict 0.5.23',
            rounds: '2 rounds',
            time: '39m 04s'
          }
        ]
      },
      {
        key: 'security',
        cells: [{ kind: 'text', text: '92M · 36 left out', tone: 'foreground' }],
        runCount: 168,
        runs: [
          {
            id: '00fd3a20-9bf2-4330-9930-62ca070ad85c',
            state: 'green',
            title: 'Task #2497',
            repository: 'atta-labs/vinaya',
            reference: '#2497',
            taskNumber: 2497,
            process: 'vinaya strict 0.5.23',
            rounds: '1 round',
            time: '19m 34s'
          },
          {
            id: '02546828-3b02-40aa-8078-cdeb646c4c47',
            state: 'green',
            title: 'Task #2387',
            repository: 'atta-labs/vinaya',
            reference: '#2387',
            taskNumber: 2387,
            process: 'vinaya strict 0.5.18',
            rounds: '2 rounds',
            time: '41m 54s'
          },
          {
            id: '03cb7096-78d2-46e0-be60-5d9c5f7a7ef5',
            state: 'green',
            title: 'Task #2305',
            repository: 'atta-labs/vinaya',
            reference: '#2305',
            taskNumber: 2305,
            process: 'vinaya strict 0.5.14',
            rounds: '1 round',
            time: '25m 35s'
          },
          {
            id: '057d096e-78b1-4a71-a1cf-6d188248cf45',
            state: 'green',
            title: 'Task #2418',
            repository: 'atta-labs/vinaya',
            reference: '#2418',
            taskNumber: 2418,
            process: 'vinaya strict 0.5.18',
            rounds: '1 round',
            time: '5m 34s'
          },
          {
            id: '06c9c2f7-d1c1-45c5-8b8e-3ce81b9ff44c',
            state: 'green',
            title: 'Task #2499',
            repository: 'atta-labs/vinaya',
            reference: '#2499',
            taskNumber: 2499,
            process: 'vinaya strict 0.5.23',
            rounds: '2 rounds',
            time: '39m 04s'
          }
        ]
      }
    ],
    gap: null,
    footnote:
      'Each figure keeps the runs it was built from. Answers describe what the Log recorded; they never say one choice caused another.'
  },
  q4: {
    answer: {
      id: 'q4',
      number: 'Q4',
      question: 'Where does the time go?',
      figure: '33m 25s',
      figureLabel: 'median task, start to ready',
      figureTone: 'foreground',
      bars: [
        { label: 'agents working', value: '13m 17s', share: 0.5561139437395811, tone: 'primary', state: 'known' },
        { label: 'checks', value: '10m 36s', share: 0.44388605626041894, tone: 'primary', state: 'known' },
        { label: 'waiting', value: '0s', share: 0, tone: 'muted', state: 'known' }
      ],
      unknowns: [
        { what: 'Waited · 14 runs', why: '1 pause(s) not ended' },
        { what: 'Agent time.code-reviewer · 5 runs', why: 'no agent span for the seat' }
      ],
      note: null,
      coverage: '216 runs · overlapping agents counted once'
    },
    summary:
      'The median run’s time: agents working (overlapping seats counted once), checks running, and waiting on a person.',
    coverage: [
      { value: '216', label: 'RUNS READ', tone: 'foreground' },
      { value: '216', label: 'USED', tone: 'foreground' },
      { value: '0', label: 'UNFINISHED · LEFT OUT', tone: 'muted', hint: 'Their run has not ended yet' },
      {
        value: '0',
        label: 'NO WORK REFERENCE · LEFT OUT',
        tone: 'muted',
        hint: 'Finished, but named no task, plan task or phase'
      },
      {
        value: '7',
        label: 'REASONS UNKNOWN',
        tone: 'muted',
        hint: 'Each reason a figure could not be read, counted once however many runs it touches'
      }
    ],
    tableLabel: 'Where does the time go?',
    keyLabel: 'PART',
    columns: [{ label: 'VALUE', kind: 'end' }],
    rows: [
      {
        key: 'agents working',
        cells: [{ kind: 'text', text: '13m 17s', tone: 'foreground' }],
        runCount: 216,
        runs: [
          {
            id: '4fc6ae36-a781-4961-9eea-8f95f6e823c0',
            state: 'green',
            title: 'Task #2129',
            repository: 'atta-labs/vinaya',
            reference: '#2129',
            taskNumber: 2129,
            process: 'vinaya strict 0.5.10',
            rounds: '2 rounds',
            time: '9h 04m'
          },
          {
            id: '3353be99-e9cd-4fa1-bbbf-c9aac4cb3886',
            state: 'paused',
            title: 'Task #2146',
            repository: 'atta-labs/vinaya',
            reference: '#2146',
            taskNumber: 2146,
            process: 'vinaya strict',
            rounds: '1 round',
            time: '5m 39s',
            sweptBecause: 'continued as run e8561eb1-53eb-460d-b8ef-c50567111c37'
          },
          {
            id: 'e8561eb1-53eb-460d-b8ef-c50567111c37',
            state: 'green',
            title: 'Task #2146',
            repository: 'atta-labs/vinaya',
            reference: '#2146',
            taskNumber: 2146,
            process: 'vinaya strict 0.5.20',
            rounds: '4 rounds',
            time: '2h 01m'
          },
          {
            id: '24c48bcb-b026-41f2-b30b-ce2fa2280aec',
            state: 'paused',
            title: 'Task #2147',
            repository: 'atta-labs/vinaya',
            reference: '#2147',
            taskNumber: 2147,
            process: 'vinaya strict 0.5.22',
            rounds: '1 round',
            time: '1h 21m',
            sweptBecause: 'pull request merged'
          },
          {
            id: '3f0f1bc4-154a-4b18-a07c-f11d5c27eb71',
            state: 'green',
            title: 'Task #2148',
            repository: 'atta-labs/vinaya',
            reference: '#2148',
            taskNumber: 2148,
            process: 'vinaya strict 0.5.23',
            rounds: '1 round',
            time: '10m 59s'
          }
        ]
      },
      {
        key: 'checks',
        cells: [{ kind: 'text', text: '10m 36s', tone: 'foreground' }],
        runCount: 216,
        runs: [
          {
            id: '4fc6ae36-a781-4961-9eea-8f95f6e823c0',
            state: 'green',
            title: 'Task #2129',
            repository: 'atta-labs/vinaya',
            reference: '#2129',
            taskNumber: 2129,
            process: 'vinaya strict 0.5.10',
            rounds: '2 rounds',
            time: '9h 04m'
          },
          {
            id: '3353be99-e9cd-4fa1-bbbf-c9aac4cb3886',
            state: 'paused',
            title: 'Task #2146',
            repository: 'atta-labs/vinaya',
            reference: '#2146',
            taskNumber: 2146,
            process: 'vinaya strict',
            rounds: '1 round',
            time: '5m 39s',
            sweptBecause: 'continued as run e8561eb1-53eb-460d-b8ef-c50567111c37'
          },
          {
            id: 'e8561eb1-53eb-460d-b8ef-c50567111c37',
            state: 'green',
            title: 'Task #2146',
            repository: 'atta-labs/vinaya',
            reference: '#2146',
            taskNumber: 2146,
            process: 'vinaya strict 0.5.20',
            rounds: '4 rounds',
            time: '2h 01m'
          },
          {
            id: '24c48bcb-b026-41f2-b30b-ce2fa2280aec',
            state: 'paused',
            title: 'Task #2147',
            repository: 'atta-labs/vinaya',
            reference: '#2147',
            taskNumber: 2147,
            process: 'vinaya strict 0.5.22',
            rounds: '1 round',
            time: '1h 21m',
            sweptBecause: 'pull request merged'
          },
          {
            id: '3f0f1bc4-154a-4b18-a07c-f11d5c27eb71',
            state: 'green',
            title: 'Task #2148',
            repository: 'atta-labs/vinaya',
            reference: '#2148',
            taskNumber: 2148,
            process: 'vinaya strict 0.5.23',
            rounds: '1 round',
            time: '10m 59s'
          }
        ]
      },
      {
        key: 'waiting',
        cells: [{ kind: 'text', text: '0s', tone: 'foreground' }],
        runCount: 216,
        runs: [
          {
            id: '4fc6ae36-a781-4961-9eea-8f95f6e823c0',
            state: 'green',
            title: 'Task #2129',
            repository: 'atta-labs/vinaya',
            reference: '#2129',
            taskNumber: 2129,
            process: 'vinaya strict 0.5.10',
            rounds: '2 rounds',
            time: '9h 04m'
          },
          {
            id: '3353be99-e9cd-4fa1-bbbf-c9aac4cb3886',
            state: 'paused',
            title: 'Task #2146',
            repository: 'atta-labs/vinaya',
            reference: '#2146',
            taskNumber: 2146,
            process: 'vinaya strict',
            rounds: '1 round',
            time: '5m 39s',
            sweptBecause: 'continued as run e8561eb1-53eb-460d-b8ef-c50567111c37'
          },
          {
            id: 'e8561eb1-53eb-460d-b8ef-c50567111c37',
            state: 'green',
            title: 'Task #2146',
            repository: 'atta-labs/vinaya',
            reference: '#2146',
            taskNumber: 2146,
            process: 'vinaya strict 0.5.20',
            rounds: '4 rounds',
            time: '2h 01m'
          },
          {
            id: '24c48bcb-b026-41f2-b30b-ce2fa2280aec',
            state: 'paused',
            title: 'Task #2147',
            repository: 'atta-labs/vinaya',
            reference: '#2147',
            taskNumber: 2147,
            process: 'vinaya strict 0.5.22',
            rounds: '1 round',
            time: '1h 21m',
            sweptBecause: 'pull request merged'
          },
          {
            id: '3f0f1bc4-154a-4b18-a07c-f11d5c27eb71',
            state: 'green',
            title: 'Task #2148',
            repository: 'atta-labs/vinaya',
            reference: '#2148',
            taskNumber: 2148,
            process: 'vinaya strict 0.5.23',
            rounds: '1 round',
            time: '10m 59s'
          }
        ]
      }
    ],
    gap: null,
    footnote:
      'Each figure keeps the runs it was built from. Answers describe what the Log recorded; they never say one choice caused another.'
  },
  q5: {
    answer: {
      id: 'q5',
      number: 'Q5',
      question: 'Does the product catch anything?',
      figure: '171',
      figureLabel: 'check failures; findings resolved unknown',
      figureTone: 'foreground',
      bars: [
        { label: 'check failures', value: '171', share: 1, tone: 'destructive', state: 'known' },
        { label: 'findings resolved', value: 'unknown', share: null, tone: 'muted', state: 'unknown' },
        { label: 'escapes: reverts', value: 'unknown', share: null, tone: 'muted', state: 'unknown' }
      ],
      unknowns: [
        {
          what: 'Findings resolved',
          why: "the comparison's lists stay empty while review reports carry no finding state"
        },
        { what: 'Escapes', why: 'nothing in the harness records a revert or an incident yet' }
      ],
      note: null,
      coverage: '216 runs'
    },
    summary: 'What the runs caught before merge (check failures, findings resolved) and what escaped after it.',
    coverage: [
      { value: '216', label: 'RUNS READ', tone: 'foreground' },
      { value: '216', label: 'USED', tone: 'foreground' },
      { value: '0', label: 'UNFINISHED · LEFT OUT', tone: 'muted', hint: 'Their run has not ended yet' },
      {
        value: '0',
        label: 'NO WORK REFERENCE · LEFT OUT',
        tone: 'muted',
        hint: 'Finished, but named no task, plan task or phase'
      },
      {
        value: '2',
        label: 'REASONS UNKNOWN',
        tone: 'muted',
        hint: 'Each reason a figure could not be read, counted once however many runs it touches'
      }
    ],
    tableLabel: 'Does the product catch anything?',
    keyLabel: 'CATCH',
    columns: [{ label: 'VALUE', kind: 'end' }],
    rows: [
      {
        key: 'check failures',
        cells: [{ kind: 'text', text: '171', tone: 'foreground' }],
        runCount: 170,
        runs: [
          {
            id: '00fd3a20-9bf2-4330-9930-62ca070ad85c',
            state: 'green',
            title: 'Task #2497',
            repository: 'atta-labs/vinaya',
            reference: '#2497',
            taskNumber: 2497,
            process: 'vinaya strict 0.5.23',
            rounds: '1 round',
            time: '19m 34s'
          },
          {
            id: '02546828-3b02-40aa-8078-cdeb646c4c47',
            state: 'green',
            title: 'Task #2387',
            repository: 'atta-labs/vinaya',
            reference: '#2387',
            taskNumber: 2387,
            process: 'vinaya strict 0.5.18',
            rounds: '2 rounds',
            time: '41m 54s'
          },
          {
            id: '03cb7096-78d2-46e0-be60-5d9c5f7a7ef5',
            state: 'green',
            title: 'Task #2305',
            repository: 'atta-labs/vinaya',
            reference: '#2305',
            taskNumber: 2305,
            process: 'vinaya strict 0.5.14',
            rounds: '1 round',
            time: '25m 35s'
          },
          {
            id: '057d096e-78b1-4a71-a1cf-6d188248cf45',
            state: 'green',
            title: 'Task #2418',
            repository: 'atta-labs/vinaya',
            reference: '#2418',
            taskNumber: 2418,
            process: 'vinaya strict 0.5.18',
            rounds: '1 round',
            time: '5m 34s'
          },
          {
            id: '06c9c2f7-d1c1-45c5-8b8e-3ce81b9ff44c',
            state: 'green',
            title: 'Task #2499',
            repository: 'atta-labs/vinaya',
            reference: '#2499',
            taskNumber: 2499,
            process: 'vinaya strict 0.5.23',
            rounds: '2 rounds',
            time: '39m 04s'
          }
        ]
      },
      { key: 'findings resolved', cells: [{ kind: 'text', text: 'unknown', tone: 'muted' }], runCount: 0, runs: [] },
      { key: 'escapes: reverts', cells: [{ kind: 'text', text: 'unknown', tone: 'muted' }], runCount: 0, runs: [] }
    ],
    gap: null,
    footnote:
      'Each figure keeps the runs it was built from. Answers describe what the Log recorded; they never say one choice caused another.'
  },
  q6: {
    answer: {
      id: 'q6',
      number: 'Q6',
      question: 'Which checks fail most often?',
      figure: 'pr-premise-reassert',
      figureLabel: '63 of 171 check failures',
      figureTone: 'foreground',
      bars: [
        {
          label: 'pr-premise-reassert',
          value: '63 failures',
          share: 0.3684210526315789,
          tone: 'destructive',
          state: 'known'
        },
        {
          label: 'pr-report-density',
          value: '17 failures',
          share: 0.09941520467836257,
          tone: 'destructive',
          state: 'known'
        },
        {
          label: 'changeset-coverage',
          value: '11 failures',
          share: 0.06432748538011696,
          tone: 'destructive',
          state: 'known'
        },
        {
          label: 'evidence-fresh',
          value: '11 failures',
          share: 0.06432748538011696,
          tone: 'destructive',
          state: 'known'
        },
        {
          label: 'dispatch-readiness',
          value: '7 failures',
          share: 0.04093567251461988,
          tone: 'destructive',
          state: 'known'
        }
      ],
      unknowns: [
        { what: 'Time to fix a failure', why: "a check's pass is not recorded" },
        { what: 'False rejections', why: 'no labels recorded' }
      ],
      note: null,
      coverage: '170 runs ran checks · 25231 ran, 25041 passed'
    },
    summary: 'Check failures by check, as each run’s checks recorded them, and how many checks ran and passed.',
    coverage: [
      { value: '216', label: 'RUNS READ', tone: 'foreground' },
      { value: '216', label: 'USED', tone: 'foreground' },
      { value: '0', label: 'UNFINISHED · LEFT OUT', tone: 'muted', hint: 'Their run has not ended yet' },
      {
        value: '0',
        label: 'NO WORK REFERENCE · LEFT OUT',
        tone: 'muted',
        hint: 'Finished, but named no task, plan task or phase'
      },
      {
        value: '7',
        label: 'REASONS UNKNOWN',
        tone: 'muted',
        hint: 'Each reason a figure could not be read, counted once however many runs it touches'
      }
    ],
    tableLabel: 'Which checks fail most often?',
    keyLabel: 'CHECK',
    columns: [{ label: 'VALUE', kind: 'end' }],
    rows: [
      {
        key: 'pr-premise-reassert',
        cells: [{ kind: 'text', text: '63 failures', tone: 'foreground' }],
        runCount: 55,
        runs: [
          {
            id: '00fd3a20-9bf2-4330-9930-62ca070ad85c',
            state: 'green',
            title: 'Task #2497',
            repository: 'atta-labs/vinaya',
            reference: '#2497',
            taskNumber: 2497,
            process: 'vinaya strict 0.5.23',
            rounds: '1 round',
            time: '19m 34s'
          },
          {
            id: '02546828-3b02-40aa-8078-cdeb646c4c47',
            state: 'green',
            title: 'Task #2387',
            repository: 'atta-labs/vinaya',
            reference: '#2387',
            taskNumber: 2387,
            process: 'vinaya strict 0.5.18',
            rounds: '2 rounds',
            time: '41m 54s'
          },
          {
            id: '057d096e-78b1-4a71-a1cf-6d188248cf45',
            state: 'green',
            title: 'Task #2418',
            repository: 'atta-labs/vinaya',
            reference: '#2418',
            taskNumber: 2418,
            process: 'vinaya strict 0.5.18',
            rounds: '1 round',
            time: '5m 34s'
          },
          {
            id: '06c9c2f7-d1c1-45c5-8b8e-3ce81b9ff44c',
            state: 'green',
            title: 'Task #2499',
            repository: 'atta-labs/vinaya',
            reference: '#2499',
            taskNumber: 2499,
            process: 'vinaya strict 0.5.23',
            rounds: '2 rounds',
            time: '39m 04s'
          },
          {
            id: '0f325ac9-b11b-4903-a784-7837891c7a2a',
            state: 'green',
            title: 'Task #2510',
            repository: 'atta-labs/vinaya',
            reference: '#2510',
            taskNumber: 2510,
            process: 'vinaya strict 0.5.23',
            rounds: '1 round',
            time: '20m 11s'
          }
        ]
      },
      {
        key: 'pr-report-density',
        cells: [{ kind: 'text', text: '17 failures', tone: 'foreground' }],
        runCount: 13,
        runs: [
          {
            id: '00fd3a20-9bf2-4330-9930-62ca070ad85c',
            state: 'green',
            title: 'Task #2497',
            repository: 'atta-labs/vinaya',
            reference: '#2497',
            taskNumber: 2497,
            process: 'vinaya strict 0.5.23',
            rounds: '1 round',
            time: '19m 34s'
          },
          {
            id: '2f47f539-c773-4fe8-8268-545b1d6e846d',
            state: 'green',
            title: 'Task #2532',
            repository: 'atta-labs/vinaya',
            reference: '#2532',
            taskNumber: 2532,
            process: 'vinaya strict 0.5.23',
            rounds: '4 rounds',
            time: '27m 12s'
          },
          {
            id: '51c9c9af-562a-46f8-b0a0-46f6fb0b9aed',
            state: 'green',
            title: 'Task #2374',
            repository: 'atta-labs/vinaya',
            reference: '#2374',
            taskNumber: 2374,
            process: 'vinaya strict 0.5.17',
            rounds: '2 rounds',
            time: '37m 19s'
          },
          {
            id: '5a217bbc-66c4-4b72-a385-84a7dfce5a74',
            state: 'green',
            title: 'Task #2537',
            repository: 'atta-labs/vinaya',
            reference: '#2537',
            taskNumber: 2537,
            process: 'vinaya strict 0.5.23',
            rounds: '3 rounds',
            time: '35m 33s'
          },
          {
            id: '68592b2c-1398-4b4f-b83c-c3c045ac739a',
            state: 'green',
            title: 'Task #2511',
            repository: 'atta-labs/vinaya',
            reference: '#2511',
            taskNumber: 2511,
            process: 'vinaya strict 0.5.23',
            rounds: '5 rounds',
            time: '1h 05m'
          }
        ]
      },
      {
        key: 'changeset-coverage',
        cells: [{ kind: 'text', text: '11 failures', tone: 'foreground' }],
        runCount: 11,
        runs: [
          {
            id: '2746febe-fc07-4679-acf6-5a121b5cfac1',
            state: 'paused',
            title: 'Task #2503',
            repository: 'atta-labs/vinaya',
            reference: '#2503',
            taskNumber: 2503,
            process: 'vinaya strict 0.5.23',
            rounds: '4 rounds',
            time: '11h 26m',
            sweptBecause: 'issue closed'
          },
          {
            id: '423ef8b4-60a2-4d53-8189-c0de20063d7e',
            state: 'green',
            title: 'Task #2500',
            repository: 'atta-labs/vinaya',
            reference: '#2500',
            taskNumber: 2500,
            process: 'vinaya strict 0.5.23',
            rounds: '1 round',
            time: '23m 04s'
          },
          {
            id: '52459a0a-40ae-45ae-b690-bd4bf786d33b',
            state: 'green',
            title: 'Task #2582',
            repository: 'atta-labs/vinaya',
            reference: '#2582',
            taskNumber: 2582,
            process: 'vinaya strict 0.5.23',
            rounds: '1 round',
            time: '3m 34s'
          },
          {
            id: '68592b2c-1398-4b4f-b83c-c3c045ac739a',
            state: 'green',
            title: 'Task #2511',
            repository: 'atta-labs/vinaya',
            reference: '#2511',
            taskNumber: 2511,
            process: 'vinaya strict 0.5.23',
            rounds: '5 rounds',
            time: '1h 05m'
          },
          {
            id: '7266d76e-8785-4eb2-99b2-0fb266f8a034',
            state: 'green',
            title: 'Task #2505',
            repository: 'atta-labs/vinaya',
            reference: '#2505',
            taskNumber: 2505,
            process: 'vinaya strict 0.5.23',
            rounds: '4 rounds',
            time: '1h 54m'
          }
        ]
      },
      {
        key: 'evidence-fresh',
        cells: [{ kind: 'text', text: '11 failures', tone: 'foreground' }],
        runCount: 6,
        runs: [
          {
            id: '45cbaab7-a777-495c-be28-0742eeabc290',
            state: 'green',
            title: 'Task #2526',
            repository: 'atta-labs/vinaya',
            reference: '#2526',
            taskNumber: 2526,
            process: 'vinaya strict 0.5.23',
            rounds: '5 rounds',
            time: '42m 02s'
          },
          {
            id: '68592b2c-1398-4b4f-b83c-c3c045ac739a',
            state: 'green',
            title: 'Task #2511',
            repository: 'atta-labs/vinaya',
            reference: '#2511',
            taskNumber: 2511,
            process: 'vinaya strict 0.5.23',
            rounds: '5 rounds',
            time: '1h 05m'
          },
          {
            id: '9870be57-48e0-4c96-8bab-3286aaaa835d',
            state: 'green',
            title: 'Task #2548',
            repository: 'atta-labs/vinaya',
            reference: '#2548',
            taskNumber: 2548,
            process: 'vinaya strict 0.5.23',
            rounds: '3 rounds',
            time: '17m 15s'
          },
          {
            id: 'b393a421-dbb1-46ad-bc22-7aedba356ce1',
            state: 'green',
            title: 'Task #2440',
            repository: 'atta-labs/vinaya',
            reference: '#2440',
            taskNumber: 2440,
            process: 'vinaya strict 0.5.20',
            rounds: '2 rounds',
            time: '3h 22m',
            sweptBecause: 'pull request merged'
          },
          {
            id: 'e23523df-f15d-48e8-93a4-c45fcabfd836',
            state: 'green',
            title: 'Task #2531',
            repository: 'atta-labs/vinaya',
            reference: '#2531',
            taskNumber: 2531,
            process: 'vinaya strict 0.5.23',
            rounds: '4 rounds',
            time: '1h 33m'
          }
        ]
      },
      {
        key: 'dispatch-readiness',
        cells: [{ kind: 'text', text: '7 failures', tone: 'foreground' }],
        runCount: 5,
        runs: [
          {
            id: '25074c36-761c-4b67-8c94-a9d91c4819e1',
            state: 'paused',
            title: 'Task #2571',
            repository: 'atta-labs/vinaya',
            reference: '#2571',
            taskNumber: 2571,
            process: 'vinaya strict 0.5.23',
            rounds: '4 rounds',
            time: '22h 03m',
            sweptBecause: 'issue closed'
          },
          {
            id: '377676ce-e537-4d7a-b01a-9631c0629052',
            state: 'green',
            title: 'Task #2238',
            repository: 'atta-labs/vinaya',
            reference: '#2238',
            taskNumber: 2238,
            process: 'vinaya strict 0.5.10',
            rounds: '4 rounds',
            time: '1h 23m'
          },
          {
            id: '95db5157-057c-429b-801e-7d5277a82afb',
            state: 'green',
            title: 'Task #2429',
            repository: 'atta-labs/vinaya',
            reference: '#2429',
            taskNumber: 2429,
            process: 'vinaya strict 0.5.18',
            rounds: '3 rounds',
            time: '33m 28s'
          },
          {
            id: 'b393a421-dbb1-46ad-bc22-7aedba356ce1',
            state: 'green',
            title: 'Task #2440',
            repository: 'atta-labs/vinaya',
            reference: '#2440',
            taskNumber: 2440,
            process: 'vinaya strict 0.5.20',
            rounds: '2 rounds',
            time: '3h 22m',
            sweptBecause: 'pull request merged'
          },
          {
            id: 'b6d96232-2054-4af9-b520-e9553fa0ff95',
            state: 'green',
            title: 'Task #2412',
            repository: 'atta-labs/vinaya',
            reference: '#2412',
            taskNumber: 2412,
            process: 'vinaya strict 0.5.18',
            rounds: '1 round',
            time: '22m 03s'
          }
        ]
      },
      {
        key: 'coherence',
        cells: [{ kind: 'text', text: '6 failures', tone: 'foreground' }],
        runCount: 5,
        runs: [
          {
            id: '377676ce-e537-4d7a-b01a-9631c0629052',
            state: 'green',
            title: 'Task #2238',
            repository: 'atta-labs/vinaya',
            reference: '#2238',
            taskNumber: 2238,
            process: 'vinaya strict 0.5.10',
            rounds: '4 rounds',
            time: '1h 23m'
          },
          {
            id: '95db5157-057c-429b-801e-7d5277a82afb',
            state: 'green',
            title: 'Task #2429',
            repository: 'atta-labs/vinaya',
            reference: '#2429',
            taskNumber: 2429,
            process: 'vinaya strict 0.5.18',
            rounds: '3 rounds',
            time: '33m 28s'
          },
          {
            id: '9b71c628-52c8-4280-96b9-74375e37f9f6',
            state: 'green',
            title: 'Task #2520',
            repository: 'atta-labs/vinaya',
            reference: '#2520',
            taskNumber: 2520,
            process: 'vinaya strict 0.5.23',
            rounds: '2 rounds',
            time: '9m 27s'
          },
          {
            id: 'b393a421-dbb1-46ad-bc22-7aedba356ce1',
            state: 'green',
            title: 'Task #2440',
            repository: 'atta-labs/vinaya',
            reference: '#2440',
            taskNumber: 2440,
            process: 'vinaya strict 0.5.20',
            rounds: '2 rounds',
            time: '3h 22m',
            sweptBecause: 'pull request merged'
          },
          {
            id: 'b6d96232-2054-4af9-b520-e9553fa0ff95',
            state: 'green',
            title: 'Task #2412',
            repository: 'atta-labs/vinaya',
            reference: '#2412',
            taskNumber: 2412,
            process: 'vinaya strict 0.5.18',
            rounds: '1 round',
            time: '22m 03s'
          }
        ]
      },
      {
        key: 'doc-coverage',
        cells: [{ kind: 'text', text: '5 failures', tone: 'foreground' }],
        runCount: 4,
        runs: [
          {
            id: '62d0782f-b380-4a7a-aabd-705d1da027a4',
            state: 'green',
            title: 'Task #2617',
            repository: 'atta-labs/vinaya',
            reference: '#2617',
            taskNumber: 2617,
            process: 'vinaya strict 0.5.24',
            rounds: '2 rounds',
            time: '25m 42s'
          },
          {
            id: 'ba25981c-76df-4d46-acd9-a73f8101ffc9',
            state: 'green',
            title: 'Task #2380',
            repository: 'atta-labs/vinaya',
            reference: '#2380',
            taskNumber: 2380,
            process: 'vinaya strict 0.5.17',
            rounds: '2 rounds',
            time: '1h 32m'
          },
          {
            id: 'dc0f0c8c-ac24-42a5-9977-749a5f9bd8dc',
            state: 'green',
            title: 'Task #2209',
            repository: 'atta-labs/vinaya',
            reference: '#2209',
            taskNumber: 2209,
            process: 'vinaya strict 0.5.10',
            rounds: '3 rounds',
            time: '8h 04m',
            sweptBecause: 'pull request merged'
          },
          {
            id: 'dfe7197e-be18-4d6b-8bb2-63b3cde62c1d',
            state: 'green',
            title: 'Task #2361',
            repository: 'atta-labs/vinaya',
            reference: '#2361',
            taskNumber: 2361,
            process: 'vinaya strict 0.5.16',
            rounds: '6 rounds',
            time: '2h 05m'
          }
        ]
      },
      {
        key: 'vinaya check --all --diff-only',
        cells: [{ kind: 'text', text: '5 failures', tone: 'foreground' }],
        runCount: 5,
        runs: [
          {
            id: '62d0782f-b380-4a7a-aabd-705d1da027a4',
            state: 'green',
            title: 'Task #2617',
            repository: 'atta-labs/vinaya',
            reference: '#2617',
            taskNumber: 2617,
            process: 'vinaya strict 0.5.24',
            rounds: '2 rounds',
            time: '25m 42s'
          },
          {
            id: '7bc9a51c-8c50-4358-bb0c-88ea87a96d3b',
            state: 'green',
            title: 'Task #2590',
            repository: 'atta-labs/vinaya',
            reference: '#2590',
            taskNumber: 2590,
            process: 'vinaya strict 0.5.23',
            rounds: '1 round',
            time: '14m 18s'
          },
          {
            id: '8f1125d3-2cb3-4a00-8296-053c1eeb89a0',
            state: 'green',
            title: 'Task #2584',
            repository: 'atta-labs/vinaya',
            reference: '#2584',
            taskNumber: 2584,
            process: 'vinaya strict 0.5.23',
            rounds: '2 rounds',
            time: '22m 27s'
          },
          {
            id: 'dc50ad7e-a30d-4e87-aa91-e55f53b48eba',
            state: 'green',
            title: 'Task #2587',
            repository: 'atta-labs/vinaya',
            reference: '#2587',
            taskNumber: 2587,
            process: 'vinaya strict 0.5.23',
            rounds: '3 rounds',
            time: '2h 14m',
            sweptBecause: 'pull request merged'
          },
          {
            id: 'f2c478d9-dc66-4c18-9b14-365f1a3a1fbe',
            state: 'green',
            title: 'Task #2589',
            repository: 'atta-labs/vinaya',
            reference: '#2589',
            taskNumber: 2589,
            process: 'vinaya strict 0.5.23',
            rounds: '2 rounds',
            time: '34m 20s'
          }
        ]
      },
      {
        key: 'vinaya check body-bare-digits',
        cells: [{ kind: 'text', text: '5 failures', tone: 'foreground' }],
        runCount: 5,
        runs: [
          {
            id: '62d0782f-b380-4a7a-aabd-705d1da027a4',
            state: 'green',
            title: 'Task #2617',
            repository: 'atta-labs/vinaya',
            reference: '#2617',
            taskNumber: 2617,
            process: 'vinaya strict 0.5.24',
            rounds: '2 rounds',
            time: '25m 42s'
          },
          {
            id: '7bc9a51c-8c50-4358-bb0c-88ea87a96d3b',
            state: 'green',
            title: 'Task #2590',
            repository: 'atta-labs/vinaya',
            reference: '#2590',
            taskNumber: 2590,
            process: 'vinaya strict 0.5.23',
            rounds: '1 round',
            time: '14m 18s'
          },
          {
            id: '8f1125d3-2cb3-4a00-8296-053c1eeb89a0',
            state: 'green',
            title: 'Task #2584',
            repository: 'atta-labs/vinaya',
            reference: '#2584',
            taskNumber: 2584,
            process: 'vinaya strict 0.5.23',
            rounds: '2 rounds',
            time: '22m 27s'
          },
          {
            id: 'dc50ad7e-a30d-4e87-aa91-e55f53b48eba',
            state: 'green',
            title: 'Task #2587',
            repository: 'atta-labs/vinaya',
            reference: '#2587',
            taskNumber: 2587,
            process: 'vinaya strict 0.5.23',
            rounds: '3 rounds',
            time: '2h 14m',
            sweptBecause: 'pull request merged'
          },
          {
            id: 'f2c478d9-dc66-4c18-9b14-365f1a3a1fbe',
            state: 'green',
            title: 'Task #2589',
            repository: 'atta-labs/vinaya',
            reference: '#2589',
            taskNumber: 2589,
            process: 'vinaya strict 0.5.23',
            rounds: '2 rounds',
            time: '34m 20s'
          }
        ]
      },
      {
        key: 'vinaya check evidence-fresh',
        cells: [{ kind: 'text', text: '5 failures', tone: 'foreground' }],
        runCount: 5,
        runs: [
          {
            id: '62d0782f-b380-4a7a-aabd-705d1da027a4',
            state: 'green',
            title: 'Task #2617',
            repository: 'atta-labs/vinaya',
            reference: '#2617',
            taskNumber: 2617,
            process: 'vinaya strict 0.5.24',
            rounds: '2 rounds',
            time: '25m 42s'
          },
          {
            id: '7bc9a51c-8c50-4358-bb0c-88ea87a96d3b',
            state: 'green',
            title: 'Task #2590',
            repository: 'atta-labs/vinaya',
            reference: '#2590',
            taskNumber: 2590,
            process: 'vinaya strict 0.5.23',
            rounds: '1 round',
            time: '14m 18s'
          },
          {
            id: '8f1125d3-2cb3-4a00-8296-053c1eeb89a0',
            state: 'green',
            title: 'Task #2584',
            repository: 'atta-labs/vinaya',
            reference: '#2584',
            taskNumber: 2584,
            process: 'vinaya strict 0.5.23',
            rounds: '2 rounds',
            time: '22m 27s'
          },
          {
            id: 'dc50ad7e-a30d-4e87-aa91-e55f53b48eba',
            state: 'green',
            title: 'Task #2587',
            repository: 'atta-labs/vinaya',
            reference: '#2587',
            taskNumber: 2587,
            process: 'vinaya strict 0.5.23',
            rounds: '3 rounds',
            time: '2h 14m',
            sweptBecause: 'pull request merged'
          },
          {
            id: 'f2c478d9-dc66-4c18-9b14-365f1a3a1fbe',
            state: 'green',
            title: 'Task #2589',
            repository: 'atta-labs/vinaya',
            reference: '#2589',
            taskNumber: 2589,
            process: 'vinaya strict 0.5.23',
            rounds: '2 rounds',
            time: '34m 20s'
          }
        ]
      },
      {
        key: 'vinaya check principal-test-plan-wait',
        cells: [{ kind: 'text', text: '5 failures', tone: 'foreground' }],
        runCount: 5,
        runs: [
          {
            id: '62d0782f-b380-4a7a-aabd-705d1da027a4',
            state: 'green',
            title: 'Task #2617',
            repository: 'atta-labs/vinaya',
            reference: '#2617',
            taskNumber: 2617,
            process: 'vinaya strict 0.5.24',
            rounds: '2 rounds',
            time: '25m 42s'
          },
          {
            id: '7bc9a51c-8c50-4358-bb0c-88ea87a96d3b',
            state: 'green',
            title: 'Task #2590',
            repository: 'atta-labs/vinaya',
            reference: '#2590',
            taskNumber: 2590,
            process: 'vinaya strict 0.5.23',
            rounds: '1 round',
            time: '14m 18s'
          },
          {
            id: '8f1125d3-2cb3-4a00-8296-053c1eeb89a0',
            state: 'green',
            title: 'Task #2584',
            repository: 'atta-labs/vinaya',
            reference: '#2584',
            taskNumber: 2584,
            process: 'vinaya strict 0.5.23',
            rounds: '2 rounds',
            time: '22m 27s'
          },
          {
            id: 'dc50ad7e-a30d-4e87-aa91-e55f53b48eba',
            state: 'green',
            title: 'Task #2587',
            repository: 'atta-labs/vinaya',
            reference: '#2587',
            taskNumber: 2587,
            process: 'vinaya strict 0.5.23',
            rounds: '3 rounds',
            time: '2h 14m',
            sweptBecause: 'pull request merged'
          },
          {
            id: 'f2c478d9-dc66-4c18-9b14-365f1a3a1fbe',
            state: 'green',
            title: 'Task #2589',
            repository: 'atta-labs/vinaya',
            reference: '#2589',
            taskNumber: 2589,
            process: 'vinaya strict 0.5.23',
            rounds: '2 rounds',
            time: '34m 20s'
          }
        ]
      },
      {
        key: 'vinaya read pull request',
        cells: [{ kind: 'text', text: '5 failures', tone: 'foreground' }],
        runCount: 5,
        runs: [
          {
            id: '62d0782f-b380-4a7a-aabd-705d1da027a4',
            state: 'green',
            title: 'Task #2617',
            repository: 'atta-labs/vinaya',
            reference: '#2617',
            taskNumber: 2617,
            process: 'vinaya strict 0.5.24',
            rounds: '2 rounds',
            time: '25m 42s'
          },
          {
            id: '7bc9a51c-8c50-4358-bb0c-88ea87a96d3b',
            state: 'green',
            title: 'Task #2590',
            repository: 'atta-labs/vinaya',
            reference: '#2590',
            taskNumber: 2590,
            process: 'vinaya strict 0.5.23',
            rounds: '1 round',
            time: '14m 18s'
          },
          {
            id: '8f1125d3-2cb3-4a00-8296-053c1eeb89a0',
            state: 'green',
            title: 'Task #2584',
            repository: 'atta-labs/vinaya',
            reference: '#2584',
            taskNumber: 2584,
            process: 'vinaya strict 0.5.23',
            rounds: '2 rounds',
            time: '22m 27s'
          },
          {
            id: 'dc50ad7e-a30d-4e87-aa91-e55f53b48eba',
            state: 'green',
            title: 'Task #2587',
            repository: 'atta-labs/vinaya',
            reference: '#2587',
            taskNumber: 2587,
            process: 'vinaya strict 0.5.23',
            rounds: '3 rounds',
            time: '2h 14m',
            sweptBecause: 'pull request merged'
          },
          {
            id: 'f2c478d9-dc66-4c18-9b14-365f1a3a1fbe',
            state: 'green',
            title: 'Task #2589',
            repository: 'atta-labs/vinaya',
            reference: '#2589',
            taskNumber: 2589,
            process: 'vinaya strict 0.5.23',
            rounds: '2 rounds',
            time: '34m 20s'
          }
        ]
      },
      {
        key: 'vinaya review gate',
        cells: [{ kind: 'text', text: '5 failures', tone: 'foreground' }],
        runCount: 5,
        runs: [
          {
            id: '62d0782f-b380-4a7a-aabd-705d1da027a4',
            state: 'green',
            title: 'Task #2617',
            repository: 'atta-labs/vinaya',
            reference: '#2617',
            taskNumber: 2617,
            process: 'vinaya strict 0.5.24',
            rounds: '2 rounds',
            time: '25m 42s'
          },
          {
            id: '7bc9a51c-8c50-4358-bb0c-88ea87a96d3b',
            state: 'green',
            title: 'Task #2590',
            repository: 'atta-labs/vinaya',
            reference: '#2590',
            taskNumber: 2590,
            process: 'vinaya strict 0.5.23',
            rounds: '1 round',
            time: '14m 18s'
          },
          {
            id: '8f1125d3-2cb3-4a00-8296-053c1eeb89a0',
            state: 'green',
            title: 'Task #2584',
            repository: 'atta-labs/vinaya',
            reference: '#2584',
            taskNumber: 2584,
            process: 'vinaya strict 0.5.23',
            rounds: '2 rounds',
            time: '22m 27s'
          },
          {
            id: 'dc50ad7e-a30d-4e87-aa91-e55f53b48eba',
            state: 'green',
            title: 'Task #2587',
            repository: 'atta-labs/vinaya',
            reference: '#2587',
            taskNumber: 2587,
            process: 'vinaya strict 0.5.23',
            rounds: '3 rounds',
            time: '2h 14m',
            sweptBecause: 'pull request merged'
          },
          {
            id: 'f2c478d9-dc66-4c18-9b14-365f1a3a1fbe',
            state: 'green',
            title: 'Task #2589',
            repository: 'atta-labs/vinaya',
            reference: '#2589',
            taskNumber: 2589,
            process: 'vinaya strict 0.5.23',
            rounds: '2 rounds',
            time: '34m 20s'
          }
        ]
      },
      {
        key: 'doc-claims',
        cells: [{ kind: 'text', text: '4 failures', tone: 'foreground' }],
        runCount: 3,
        runs: [
          {
            id: '25074c36-761c-4b67-8c94-a9d91c4819e1',
            state: 'paused',
            title: 'Task #2571',
            repository: 'atta-labs/vinaya',
            reference: '#2571',
            taskNumber: 2571,
            process: 'vinaya strict 0.5.23',
            rounds: '4 rounds',
            time: '22h 03m',
            sweptBecause: 'issue closed'
          },
          {
            id: '45cbaab7-a777-495c-be28-0742eeabc290',
            state: 'green',
            title: 'Task #2526',
            repository: 'atta-labs/vinaya',
            reference: '#2526',
            taskNumber: 2526,
            process: 'vinaya strict 0.5.23',
            rounds: '5 rounds',
            time: '42m 02s'
          },
          {
            id: '7266d76e-8785-4eb2-99b2-0fb266f8a034',
            state: 'green',
            title: 'Task #2505',
            repository: 'atta-labs/vinaya',
            reference: '#2505',
            taskNumber: 2505,
            process: 'vinaya strict 0.5.23',
            rounds: '4 rounds',
            time: '1h 54m'
          }
        ]
      },
      {
        key: 'first-push-dispatch',
        cells: [{ kind: 'text', text: '3 failures', tone: 'foreground' }],
        runCount: 2,
        runs: [
          {
            id: '95db5157-057c-429b-801e-7d5277a82afb',
            state: 'green',
            title: 'Task #2429',
            repository: 'atta-labs/vinaya',
            reference: '#2429',
            taskNumber: 2429,
            process: 'vinaya strict 0.5.18',
            rounds: '3 rounds',
            time: '33m 28s'
          },
          {
            id: 'b6d96232-2054-4af9-b520-e9553fa0ff95',
            state: 'green',
            title: 'Task #2412',
            repository: 'atta-labs/vinaya',
            reference: '#2412',
            taskNumber: 2412,
            process: 'vinaya strict 0.5.18',
            rounds: '1 round',
            time: '22m 03s'
          }
        ]
      },
      {
        key: 'test-plan',
        cells: [{ kind: 'text', text: '3 failures', tone: 'foreground' }],
        runCount: 3,
        runs: [
          {
            id: '3c0a5b7f-3b26-41da-8a69-260a0009ee88',
            state: 'paused',
            title: 'Task #2566',
            repository: 'atta-labs/vinaya',
            reference: '#2566',
            taskNumber: 2566,
            process: 'vinaya strict 0.5.23',
            rounds: '1 round',
            time: '33m 42s',
            sweptBecause: 'pull request merged'
          },
          {
            id: '9870be57-48e0-4c96-8bab-3286aaaa835d',
            state: 'green',
            title: 'Task #2548',
            repository: 'atta-labs/vinaya',
            reference: '#2548',
            taskNumber: 2548,
            process: 'vinaya strict 0.5.23',
            rounds: '3 rounds',
            time: '17m 15s'
          },
          {
            id: 'b393a421-dbb1-46ad-bc22-7aedba356ce1',
            state: 'green',
            title: 'Task #2440',
            repository: 'atta-labs/vinaya',
            reference: '#2440',
            taskNumber: 2440,
            process: 'vinaya strict 0.5.20',
            rounds: '2 rounds',
            time: '3h 22m',
            sweptBecause: 'pull request merged'
          }
        ]
      },
      {
        key: 'branch-topology',
        cells: [{ kind: 'text', text: '2 failures', tone: 'foreground' }],
        runCount: 2,
        runs: [
          {
            id: '95db5157-057c-429b-801e-7d5277a82afb',
            state: 'green',
            title: 'Task #2429',
            repository: 'atta-labs/vinaya',
            reference: '#2429',
            taskNumber: 2429,
            process: 'vinaya strict 0.5.18',
            rounds: '3 rounds',
            time: '33m 28s'
          },
          {
            id: 'b6d96232-2054-4af9-b520-e9553fa0ff95',
            state: 'green',
            title: 'Task #2412',
            repository: 'atta-labs/vinaya',
            reference: '#2412',
            taskNumber: 2412,
            process: 'vinaya strict 0.5.18',
            rounds: '1 round',
            time: '22m 03s'
          }
        ]
      },
      {
        key: 'reader-resolvable-prose',
        cells: [{ kind: 'text', text: '2 failures', tone: 'foreground' }],
        runCount: 1,
        runs: [
          {
            id: '7266d76e-8785-4eb2-99b2-0fb266f8a034',
            state: 'green',
            title: 'Task #2505',
            repository: 'atta-labs/vinaya',
            reference: '#2505',
            taskNumber: 2505,
            process: 'vinaya strict 0.5.23',
            rounds: '4 rounds',
            time: '1h 54m'
          }
        ]
      },
      {
        key: 'registry-gates',
        cells: [{ kind: 'text', text: '2 failures', tone: 'foreground' }],
        runCount: 2,
        runs: [
          {
            id: '25074c36-761c-4b67-8c94-a9d91c4819e1',
            state: 'paused',
            title: 'Task #2571',
            repository: 'atta-labs/vinaya',
            reference: '#2571',
            taskNumber: 2571,
            process: 'vinaya strict 0.5.23',
            rounds: '4 rounds',
            time: '22h 03m',
            sweptBecause: 'issue closed'
          },
          {
            id: 'f205c87e-d64d-40fe-addb-92919829439e',
            state: 'green',
            title: 'Task #2432',
            repository: 'atta-labs/vinaya',
            reference: '#2432',
            taskNumber: 2432,
            process: 'vinaya strict 0.5.18',
            rounds: '2 rounds',
            time: '33m 29s'
          }
        ]
      },
      {
        key: 'atta-labs/no-aeg-token',
        cells: [{ kind: 'text', text: '1 failure', tone: 'foreground' }],
        runCount: 1,
        runs: [
          {
            id: 'd60523ef-54e2-4b69-9aab-7da6be82084d',
            state: 'paused',
            title: 'Task #2468',
            repository: 'atta-labs/vinaya',
            reference: '#2468',
            taskNumber: 2468,
            process: 'vinaya strict 0.5.22',
            rounds: '1 round',
            time: '41m 54s',
            sweptBecause: 'pull request merged'
          }
        ]
      },
      {
        key: 'atta-labs/process-version-bump',
        cells: [{ kind: 'text', text: '1 failure', tone: 'foreground' }],
        runCount: 1,
        runs: [
          {
            id: 'd6b65c9e-8577-4f4b-a5f7-5f25ddbf37b4',
            state: 'green',
            title: 'Task #2441',
            repository: 'atta-labs/vinaya',
            reference: '#2441',
            taskNumber: 2441,
            process: 'vinaya strict 0.5.20',
            rounds: '3 rounds',
            time: '44m 26s'
          }
        ]
      },
      {
        key: 'atta-labs/ui-rules',
        cells: [{ kind: 'text', text: '1 failure', tone: 'foreground' }],
        runCount: 1,
        runs: [
          {
            id: '2746febe-fc07-4679-acf6-5a121b5cfac1',
            state: 'paused',
            title: 'Task #2503',
            repository: 'atta-labs/vinaya',
            reference: '#2503',
            taskNumber: 2503,
            process: 'vinaya strict 0.5.23',
            rounds: '4 rounds',
            time: '11h 26m',
            sweptBecause: 'issue closed'
          }
        ]
      },
      {
        key: 'dead-branch-push',
        cells: [{ kind: 'text', text: '1 failure', tone: 'foreground' }],
        runCount: 1,
        runs: [
          {
            id: '25074c36-761c-4b67-8c94-a9d91c4819e1',
            state: 'paused',
            title: 'Task #2571',
            repository: 'atta-labs/vinaya',
            reference: '#2571',
            taskNumber: 2571,
            process: 'vinaya strict 0.5.23',
            rounds: '4 rounds',
            time: '22h 03m',
            sweptBecause: 'issue closed'
          }
        ]
      },
      {
        key: 'doctrine-portability',
        cells: [{ kind: 'text', text: '1 failure', tone: 'foreground' }],
        runCount: 1,
        runs: [
          {
            id: '25074c36-761c-4b67-8c94-a9d91c4819e1',
            state: 'paused',
            title: 'Task #2571',
            repository: 'atta-labs/vinaya',
            reference: '#2571',
            taskNumber: 2571,
            process: 'vinaya strict 0.5.23',
            rounds: '4 rounds',
            time: '22h 03m',
            sweptBecause: 'issue closed'
          }
        ]
      },
      {
        key: 'Build, lint & typecheck (job 138424452328, step "vinaya doctor — managed files match their generator", https://github.com/atta-labs/vinaya/actions/runs/45388160523/job/138424452328)',
        cells: [{ kind: 'text', text: 'unknown', tone: 'muted' }],
        runCount: 1,
        runs: [
          {
            id: '9338638e-9a6c-4746-988c-1a9f68d8e313',
            state: 'green',
            title: 'Task #2215',
            repository: 'atta-labs/vinaya',
            reference: '#2215',
            taskNumber: 2215,
            process: 'vinaya strict 0.5.11',
            rounds: '5 rounds',
            time: '17h 34m',
            sweptBecause: 'pull request merged'
          }
        ]
      },
      {
        key: 'Build, lint & typecheck (job 138427065328, step "Test the architecture ratchet against the base", https://github.com/atta-labs/vinaya/actions/runs/45388904055/job/138427065328)',
        cells: [{ kind: 'text', text: 'unknown', tone: 'muted' }],
        runCount: 1,
        runs: [
          {
            id: '9338638e-9a6c-4746-988c-1a9f68d8e313',
            state: 'green',
            title: 'Task #2215',
            repository: 'atta-labs/vinaya',
            reference: '#2215',
            taskNumber: 2215,
            process: 'vinaya strict 0.5.11',
            rounds: '5 rounds',
            time: '17h 34m',
            sweptBecause: 'pull request merged'
          }
        ]
      },
      {
        key: 'Build, lint & typecheck (job 139969918861, step "vinaya doctor — managed files match their generator", https://github.com/atta-labs/vinaya/actions/runs/45837437097/job/139969918861)',
        cells: [{ kind: 'text', text: 'unknown', tone: 'muted' }],
        runCount: 1,
        runs: [
          {
            id: '2c10f5fc-3a28-4ba5-a460-bf4963003a1a',
            state: 'green',
            title: 'Task #2303',
            repository: 'atta-labs/vinaya',
            reference: '#2303',
            taskNumber: 2303,
            process: 'vinaya strict 0.5.12',
            rounds: '11 rounds',
            time: '1h 54m'
          }
        ]
      },
      {
        key: 'Build, lint & typecheck (job 140293068938, step "Test the architecture ratchet against the base", https://github.com/atta-labs/vinaya/actions/runs/45934057311/job/140293068938)',
        cells: [{ kind: 'text', text: 'unknown', tone: 'muted' }],
        runCount: 1,
        runs: [
          {
            id: 'dfe7197e-be18-4d6b-8bb2-63b3cde62c1d',
            state: 'green',
            title: 'Task #2361',
            repository: 'atta-labs/vinaya',
            reference: '#2361',
            taskNumber: 2361,
            process: 'vinaya strict 0.5.16',
            rounds: '6 rounds',
            time: '2h 05m'
          }
        ]
      },
      {
        key: 'Build, lint & typecheck (job 140294902545, step "Test the architecture ratchet against the base", https://github.com/atta-labs/vinaya/actions/runs/45934638906/job/140294902545)',
        cells: [{ kind: 'text', text: 'unknown', tone: 'muted' }],
        runCount: 1,
        runs: [
          {
            id: 'dfe7197e-be18-4d6b-8bb2-63b3cde62c1d',
            state: 'green',
            title: 'Task #2361',
            repository: 'atta-labs/vinaya',
            reference: '#2361',
            taskNumber: 2361,
            process: 'vinaya strict 0.5.16',
            rounds: '6 rounds',
            time: '2h 05m'
          }
        ]
      },
      {
        key: 'Build, lint & typecheck (job 140427650364, step "vinaya doctor — managed files match their generator", https://github.com/atta-labs/vinaya/actions/runs/45975969145/job/140427650364)',
        cells: [{ kind: 'text', text: 'unknown', tone: 'muted' }],
        runCount: 1,
        runs: [
          {
            id: 'f88653d3-8324-402c-936b-3cf92391aba3',
            state: 'green',
            title: 'Task #2362',
            repository: 'atta-labs/vinaya',
            reference: '#2362',
            taskNumber: 2362,
            process: 'vinaya strict 0.5.17',
            rounds: '6 rounds',
            time: '6h 15m'
          }
        ]
      },
      {
        key: 'Build, lint & typecheck (job 141267520516, step "Typecheck", https://github.com/atta-labs/vinaya/actions/runs/46237779505/job/141267520516)',
        cells: [{ kind: 'text', text: 'unknown', tone: 'muted' }],
        runCount: 1,
        runs: [
          {
            id: 'b61b9281-e9e6-4116-a3b3-5de357c7ccb6',
            state: 'green',
            title: 'Task #2414',
            repository: 'atta-labs/vinaya',
            reference: '#2414',
            taskNumber: 2414,
            process: 'vinaya strict 0.5.18',
            rounds: '3 rounds',
            time: '1h 38m'
          }
        ]
      },
      {
        key: 'Build, lint & typecheck (job 141399607153, step "Test the architecture ratchet against the base", https://github.com/atta-labs/vinaya/actions/runs/46279945808/job/141399607153)',
        cells: [{ kind: 'text', text: 'unknown', tone: 'muted' }],
        runCount: 1,
        runs: [
          {
            id: 'f205c87e-d64d-40fe-addb-92919829439e',
            state: 'green',
            title: 'Task #2432',
            repository: 'atta-labs/vinaya',
            reference: '#2432',
            taskNumber: 2432,
            process: 'vinaya strict 0.5.18',
            rounds: '2 rounds',
            time: '33m 29s'
          }
        ]
      },
      {
        key: 'Build, lint & typecheck (job 142297849716, step "Test the architecture ratchet against the base", https://github.com/atta-labs/vinaya/actions/runs/46546309226/job/142297849716)',
        cells: [{ kind: 'text', text: 'unknown', tone: 'muted' }],
        runCount: 1,
        runs: [
          {
            id: 'b393a421-dbb1-46ad-bc22-7aedba356ce1',
            state: 'green',
            title: 'Task #2440',
            repository: 'atta-labs/vinaya',
            reference: '#2440',
            taskNumber: 2440,
            process: 'vinaya strict 0.5.20',
            rounds: '2 rounds',
            time: '3h 22m',
            sweptBecause: 'pull request merged'
          }
        ]
      },
      {
        key: 'Build, lint & typecheck (job 142538064547, step "Test the architecture ratchet against the base", https://github.com/atta-labs/vinaya/actions/runs/46617433995/job/142538064547)',
        cells: [{ kind: 'text', text: 'unknown', tone: 'muted' }],
        runCount: 1,
        runs: [
          {
            id: 'e8561eb1-53eb-460d-b8ef-c50567111c37',
            state: 'green',
            title: 'Task #2146',
            repository: 'atta-labs/vinaya',
            reference: '#2146',
            taskNumber: 2146,
            process: 'vinaya strict 0.5.20',
            rounds: '4 rounds',
            time: '2h 01m'
          }
        ]
      },
      {
        key: 'Build, lint & typecheck (job 143318755705, step "Test the architecture ratchet against the base", https://github.com/atta-labs/vinaya/actions/runs/46840253611/job/143318755705)',
        cells: [{ kind: 'text', text: 'unknown', tone: 'muted' }],
        runCount: 1,
        runs: [
          {
            id: '06c9c2f7-d1c1-45c5-8b8e-3ce81b9ff44c',
            state: 'green',
            title: 'Task #2499',
            repository: 'atta-labs/vinaya',
            reference: '#2499',
            taskNumber: 2499,
            process: 'vinaya strict 0.5.23',
            rounds: '2 rounds',
            time: '39m 04s'
          }
        ]
      },
      {
        key: 'Build, lint & typecheck (job 144054362792, step "Test the architecture ratchet against the base", https://github.com/atta-labs/vinaya/actions/runs/47048559238/job/144054362792)',
        cells: [{ kind: 'text', text: 'unknown', tone: 'muted' }],
        runCount: 1,
        runs: [
          {
            id: '68592b2c-1398-4b4f-b83c-c3c045ac739a',
            state: 'green',
            title: 'Task #2511',
            repository: 'atta-labs/vinaya',
            reference: '#2511',
            taskNumber: 2511,
            process: 'vinaya strict 0.5.23',
            rounds: '5 rounds',
            time: '1h 05m'
          }
        ]
      },
      {
        key: 'Build, lint & typecheck (job 144450366364, step "Test the architecture ratchet against the base", https://github.com/atta-labs/vinaya/actions/runs/47161620634/job/144450366364)',
        cells: [{ kind: 'text', text: 'unknown', tone: 'muted' }],
        runCount: 1,
        runs: [
          {
            id: '7b1b09c8-e220-467a-8214-af9f6ac51503',
            state: 'green',
            title: 'Task #2523',
            repository: 'atta-labs/vinaya',
            reference: '#2523',
            taskNumber: 2523,
            process: 'vinaya strict 0.5.23',
            rounds: '4 rounds',
            time: '1h 04m'
          }
        ]
      },
      {
        key: 'Build, lint & typecheck (job 144569370142, step "Test the architecture ratchet against the base", https://github.com/atta-labs/vinaya/actions/runs/47194679378/job/144569370142)',
        cells: [{ kind: 'text', text: 'unknown', tone: 'muted' }],
        runCount: 1,
        runs: [
          {
            id: '45cbaab7-a777-495c-be28-0742eeabc290',
            state: 'green',
            title: 'Task #2526',
            repository: 'atta-labs/vinaya',
            reference: '#2526',
            taskNumber: 2526,
            process: 'vinaya strict 0.5.23',
            rounds: '5 rounds',
            time: '42m 02s'
          }
        ]
      },
      {
        key: 'Build, lint & typecheck (job 144715975964, step "Test the architecture ratchet against the base", https://github.com/atta-labs/vinaya/actions/runs/47236225559/job/144715975964)',
        cells: [{ kind: 'text', text: 'unknown', tone: 'muted' }],
        runCount: 1,
        runs: [
          {
            id: 'c1d2a80b-3746-4740-94dc-cacd70d78067',
            state: 'paused',
            title: 'Task #2531',
            repository: 'atta-labs/vinaya',
            reference: '#2531',
            taskNumber: 2531,
            process: 'vinaya strict 0.5.23',
            rounds: '3 rounds',
            time: '2h 45m'
          }
        ]
      },
      {
        key: 'Build, lint & typecheck (run 141198108805, started 2026-11-29T02:20:53Z)',
        cells: [{ kind: 'text', text: 'unknown', tone: 'muted' }],
        runCount: 1,
        runs: [
          {
            id: 'f8ae3828-9a91-42db-8058-7f8269603ff9',
            state: 'green',
            title: 'Task #2406',
            repository: 'atta-labs/vinaya',
            reference: '#2406',
            taskNumber: 2406,
            process: 'vinaya strict 0.5.18',
            rounds: '3 rounds',
            time: '46m 44s'
          }
        ]
      },
      {
        key: 'Build, lint & typecheck (run 144726383077, started 2026-12-04T00:53:34Z)',
        cells: [{ kind: 'text', text: 'unknown', tone: 'muted' }],
        runCount: 1,
        runs: [
          {
            id: 'c1d2a80b-3746-4740-94dc-cacd70d78067',
            state: 'paused',
            title: 'Task #2531',
            repository: 'atta-labs/vinaya',
            reference: '#2531',
            taskNumber: 2531,
            process: 'vinaya strict 0.5.23',
            rounds: '3 rounds',
            time: '2h 45m'
          }
        ]
      },
      {
        key: 'Sandbox conformance (Linux) (job 137547199788, step "Run the suite under both sandboxes", https://github.com/atta-labs/vinaya/actions/runs/45130761966/job/137547199788)',
        cells: [{ kind: 'text', text: 'unknown', tone: 'muted' }],
        runCount: 1,
        runs: [
          {
            id: 'cbe0a5b1-a0a6-469b-9716-a697d8ca6ad5',
            state: 'paused',
            title: 'Task #2240',
            repository: 'atta-labs/vinaya',
            reference: '#2240',
            taskNumber: 2240,
            process: 'vinaya strict 0.5.11',
            rounds: '1 round',
            time: '3h 40m',
            sweptBecause: 'pull request merged'
          }
        ]
      },
      {
        key: 'Sandbox conformance (Linux) (job 138437523142, step "Run the suite under both sandboxes", https://github.com/atta-labs/vinaya/actions/runs/45390882272/job/138437523142)',
        cells: [{ kind: 'text', text: 'unknown', tone: 'muted' }],
        runCount: 1,
        runs: [
          {
            id: '9338638e-9a6c-4746-988c-1a9f68d8e313',
            state: 'green',
            title: 'Task #2215',
            repository: 'atta-labs/vinaya',
            reference: '#2215',
            taskNumber: 2215,
            process: 'vinaya strict 0.5.11',
            rounds: '5 rounds',
            time: '17h 34m',
            sweptBecause: 'pull request merged'
          }
        ]
      },
      {
        key: 'Sandbox conformance (Linux) (job 144822748807, step "Run the suite under both sandboxes", https://github.com/atta-labs/vinaya/actions/runs/47267405491/job/144822748807)',
        cells: [{ kind: 'text', text: 'unknown', tone: 'muted' }],
        runCount: 1,
        runs: [
          {
            id: '93072d62-1a11-4107-b67a-b8d0329b4180',
            state: 'green',
            title: 'Task #2562',
            repository: 'atta-labs/vinaya',
            reference: '#2562',
            taskNumber: 2562,
            process: 'vinaya strict 0.5.23',
            rounds: '4 rounds',
            time: '1h 03m'
          }
        ]
      },
      {
        key: 'Sandbox conformance (Linux) (job 144838369545, step "Run the suite under both sandboxes", https://github.com/atta-labs/vinaya/actions/runs/47272018921/job/144838369545)',
        cells: [{ kind: 'text', text: 'unknown', tone: 'muted' }],
        runCount: 1,
        runs: [
          {
            id: '0ad2d110-4191-4b10-8572-22979ce3377a',
            state: 'paused',
            title: 'Task #2541',
            repository: 'atta-labs/vinaya',
            reference: '#2541',
            taskNumber: 2541,
            process: 'vinaya strict 0.5.23',
            rounds: '3 rounds',
            time: '20h 24m',
            sweptBecause: 'pull request merged'
          }
        ]
      },
      {
        key: 'Sandbox conformance (macOS) (run 139361106251, started 2026-11-25T16:51:02Z)',
        cells: [{ kind: 'text', text: 'unknown', tone: 'muted' }],
        runCount: 1,
        runs: [
          {
            id: '6914e64e-2160-48ee-9982-972e9d29d590',
            state: 'green',
            title: 'Task #2312',
            repository: 'atta-labs/vinaya',
            reference: '#2312',
            taskNumber: 2312,
            process: 'vinaya strict 0.5.11',
            rounds: '2 rounds',
            time: '5h 42m'
          }
        ]
      },
      {
        key: 'Sandbox conformance (macOS) (run 140005320426, started 2026-11-26T15:17:41Z)',
        cells: [{ kind: 'text', text: 'unknown', tone: 'muted' }],
        runCount: 1,
        runs: [
          {
            id: 'aec435c8-cb0a-4269-8613-c398f9423d65',
            state: 'green',
            title: 'Task #2304',
            repository: 'atta-labs/vinaya',
            reference: '#2304',
            taskNumber: 2304,
            process: 'vinaya strict 0.5.14',
            rounds: '3 rounds',
            time: '18m 16s'
          }
        ]
      },
      {
        key: 'Sandbox conformance (macOS) (run 142799540276, started 2026-12-01T16:27:37Z)',
        cells: [{ kind: 'text', text: 'unknown', tone: 'muted' }],
        runCount: 1,
        runs: [
          {
            id: '89a2a6f2-cc70-43bf-9ef8-068ba57c2f65',
            state: 'paused',
            title: 'Task #2467',
            repository: 'atta-labs/vinaya',
            reference: '#2467',
            taskNumber: 2467,
            process: 'vinaya strict 0.5.22',
            rounds: '3 rounds',
            time: '2h 07m',
            sweptBecause: 'pull request merged'
          }
        ]
      },
      {
        key: 'Sandbox conformance (macOS) (run 142812466029, started 2026-12-01T16:45:21Z)',
        cells: [{ kind: 'text', text: 'unknown', tone: 'muted' }],
        runCount: 1,
        runs: [
          {
            id: '89a2a6f2-cc70-43bf-9ef8-068ba57c2f65',
            state: 'paused',
            title: 'Task #2467',
            repository: 'atta-labs/vinaya',
            reference: '#2467',
            taskNumber: 2467,
            process: 'vinaya strict 0.5.22',
            rounds: '3 rounds',
            time: '2h 07m',
            sweptBecause: 'pull request merged'
          }
        ]
      },
      {
        key: 'Sandbox conformance (macOS) (run 142826429844, started 2026-12-01T17:04:45Z)',
        cells: [{ kind: 'text', text: 'unknown', tone: 'muted' }],
        runCount: 1,
        runs: [
          {
            id: '89a2a6f2-cc70-43bf-9ef8-068ba57c2f65',
            state: 'paused',
            title: 'Task #2467',
            repository: 'atta-labs/vinaya',
            reference: '#2467',
            taskNumber: 2467,
            process: 'vinaya strict 0.5.22',
            rounds: '3 rounds',
            time: '2h 07m',
            sweptBecause: 'pull request merged'
          }
        ]
      },
      {
        key: 'Sandbox conformance (macOS) (run 142846225339, started 2026-12-01T17:32:33Z)',
        cells: [{ kind: 'text', text: 'unknown', tone: 'muted' }],
        runCount: 1,
        runs: [
          {
            id: '89a2a6f2-cc70-43bf-9ef8-068ba57c2f65',
            state: 'paused',
            title: 'Task #2467',
            repository: 'atta-labs/vinaya',
            reference: '#2467',
            taskNumber: 2467,
            process: 'vinaya strict 0.5.22',
            rounds: '3 rounds',
            time: '2h 07m',
            sweptBecause: 'pull request merged'
          }
        ]
      },
      {
        key: 'Sandbox conformance (macOS) (run 142882493537, started 2026-12-01T18:24:50Z)',
        cells: [{ kind: 'text', text: 'unknown', tone: 'muted' }],
        runCount: 1,
        runs: [
          {
            id: 'd60523ef-54e2-4b69-9aab-7da6be82084d',
            state: 'paused',
            title: 'Task #2468',
            repository: 'atta-labs/vinaya',
            reference: '#2468',
            taskNumber: 2468,
            process: 'vinaya strict 0.5.22',
            rounds: '1 round',
            time: '41m 54s',
            sweptBecause: 'pull request merged'
          }
        ]
      },
      {
        key: 'Sandbox conformance (macOS) (run 142904381827, started 2026-12-01T18:56:17Z)',
        cells: [{ kind: 'text', text: 'unknown', tone: 'muted' }],
        runCount: 1,
        runs: [
          {
            id: '24c48bcb-b026-41f2-b30b-ce2fa2280aec',
            state: 'paused',
            title: 'Task #2147',
            repository: 'atta-labs/vinaya',
            reference: '#2147',
            taskNumber: 2147,
            process: 'vinaya strict 0.5.22',
            rounds: '1 round',
            time: '1h 21m',
            sweptBecause: 'pull request merged'
          }
        ]
      },
      {
        key: 'Sandbox conformance (macOS) (run 142919025744, started 2026-12-01T19:17:31Z)',
        cells: [{ kind: 'text', text: 'unknown', tone: 'muted' }],
        runCount: 1,
        runs: [
          {
            id: '24c48bcb-b026-41f2-b30b-ce2fa2280aec',
            state: 'paused',
            title: 'Task #2147',
            repository: 'atta-labs/vinaya',
            reference: '#2147',
            taskNumber: 2147,
            process: 'vinaya strict 0.5.22',
            rounds: '1 round',
            time: '1h 21m',
            sweptBecause: 'pull request merged'
          }
        ]
      },
      {
        key: 'Sandbox conformance (macOS) (run 142932455720, started 2026-12-01T19:37:03Z)',
        cells: [{ kind: 'text', text: 'unknown', tone: 'muted' }],
        runCount: 1,
        runs: [
          {
            id: '24c48bcb-b026-41f2-b30b-ce2fa2280aec',
            state: 'paused',
            title: 'Task #2147',
            repository: 'atta-labs/vinaya',
            reference: '#2147',
            taskNumber: 2147,
            process: 'vinaya strict 0.5.22',
            rounds: '1 round',
            time: '1h 21m',
            sweptBecause: 'pull request merged'
          }
        ]
      },
      {
        key: 'Test (apps/cli, root-config probe, shard 3) (job 140344813586, step "Test shard 3 with the PR\'s config as the trust anchor", https://github.com/atta-labs/vinaya/actions/runs/45949868144/job/140344813586)',
        cells: [{ kind: 'text', text: 'unknown', tone: 'muted' }],
        runCount: 1,
        runs: [
          {
            id: 'dfe7197e-be18-4d6b-8bb2-63b3cde62c1d',
            state: 'green',
            title: 'Task #2361',
            repository: 'atta-labs/vinaya',
            reference: '#2361',
            taskNumber: 2361,
            process: 'vinaya strict 0.5.16',
            rounds: '6 rounds',
            time: '2h 05m'
          }
        ]
      },
      {
        key: 'Test (apps/cli, shard 1) (job 137484965716, step "Test shard 1\'s selected files", https://github.com/atta-labs/vinaya/actions/runs/45111006532/job/137484965716)',
        cells: [{ kind: 'text', text: 'unknown', tone: 'muted' }],
        runCount: 1,
        runs: [
          {
            id: '14e64b2c-940b-4762-b45c-38ab6b149a98',
            state: 'green',
            title: 'Task #2210',
            repository: 'atta-labs/vinaya',
            reference: '#2210',
            taskNumber: 2210,
            process: 'vinaya strict 0.5.10',
            rounds: '5 rounds',
            time: '3h 23m'
          }
        ]
      },
      {
        key: 'Test (apps/cli, shard 1) (job 141019136234, step "Test shard 1\'s selected files", https://github.com/atta-labs/vinaya/actions/runs/46157654331/job/141019136234)',
        cells: [{ kind: 'text', text: 'unknown', tone: 'muted' }],
        runCount: 1,
        runs: [
          {
            id: '46512382-098d-4861-8ef4-d39bdd16460a',
            state: 'green',
            title: 'Task #2395',
            repository: 'atta-labs/vinaya',
            reference: '#2395',
            taskNumber: 2395,
            process: 'vinaya strict 0.5.18',
            rounds: '2 rounds',
            time: '41m 12s'
          }
        ]
      },
      {
        key: 'Test (apps/cli, shard 1) (job 144838872460, step "Test shard 1\'s selected files", https://github.com/atta-labs/vinaya/actions/runs/47272077798/job/144838872460)',
        cells: [{ kind: 'text', text: 'unknown', tone: 'muted' }],
        runCount: 1,
        runs: [
          {
            id: '3c0a5b7f-3b26-41da-8a69-260a0009ee88',
            state: 'paused',
            title: 'Task #2566',
            repository: 'atta-labs/vinaya',
            reference: '#2566',
            taskNumber: 2566,
            process: 'vinaya strict 0.5.23',
            rounds: '1 round',
            time: '33m 42s',
            sweptBecause: 'pull request merged'
          }
        ]
      },
      {
        key: 'Test (apps/cli, shard 2) (job 144477199258, step "Test shard 2\'s selected files", https://github.com/atta-labs/vinaya/actions/runs/47167900912/job/144477199258)',
        cells: [{ kind: 'text', text: 'unknown', tone: 'muted' }],
        runCount: 1,
        runs: [
          {
            id: '9870be57-48e0-4c96-8bab-3286aaaa835d',
            state: 'green',
            title: 'Task #2548',
            repository: 'atta-labs/vinaya',
            reference: '#2548',
            taskNumber: 2548,
            process: 'vinaya strict 0.5.23',
            rounds: '3 rounds',
            time: '17m 15s'
          }
        ]
      },
      {
        key: 'Test (apps/cli, shard 2) (run 137709263073, started 2026-11-23T12:59:27Z)',
        cells: [{ kind: 'text', text: 'unknown', tone: 'muted' }],
        runCount: 1,
        runs: [
          {
            id: 'f0eedce0-aa89-4858-8b08-f1b9eb80dcb4',
            state: 'green',
            title: 'Task #2211',
            repository: 'atta-labs/vinaya',
            reference: '#2211',
            taskNumber: 2211,
            process: 'vinaya strict 0.5.11',
            rounds: '5 rounds',
            time: '4h 23m'
          }
        ]
      },
      {
        key: 'Test (apps/cli, shard 3) (job 139877720700, step "Test shard 3\'s selected files", https://github.com/atta-labs/vinaya/actions/runs/45810222270/job/139877720700)',
        cells: [{ kind: 'text', text: 'unknown', tone: 'muted' }],
        runCount: 1,
        runs: [
          {
            id: 'bd947b95-c624-4872-8789-0531ea6b086e',
            state: 'green',
            title: 'Task #2315',
            repository: 'atta-labs/vinaya',
            reference: '#2315',
            taskNumber: 2315,
            process: 'vinaya strict 0.5.12',
            rounds: '2 rounds',
            time: '18m 49s'
          }
        ]
      },
      {
        key: 'Test (apps/cli, shard 3) (job 140344813585, step "Test shard 3\'s selected files", https://github.com/atta-labs/vinaya/actions/runs/45949868144/job/140344813585)',
        cells: [{ kind: 'text', text: 'unknown', tone: 'muted' }],
        runCount: 1,
        runs: [
          {
            id: 'dfe7197e-be18-4d6b-8bb2-63b3cde62c1d',
            state: 'green',
            title: 'Task #2361',
            repository: 'atta-labs/vinaya',
            reference: '#2361',
            taskNumber: 2361,
            process: 'vinaya strict 0.5.16',
            rounds: '6 rounds',
            time: '2h 05m'
          }
        ]
      },
      {
        key: 'Test (apps/cli, shard 4) (job 139985601888, step "Test shard 4\'s selected files", https://github.com/atta-labs/vinaya/actions/runs/45841113542/job/139985601888)',
        cells: [{ kind: 'text', text: 'unknown', tone: 'muted' }],
        runCount: 1,
        runs: [
          {
            id: '2c10f5fc-3a28-4ba5-a460-bf4963003a1a',
            state: 'green',
            title: 'Task #2303',
            repository: 'atta-labs/vinaya',
            reference: '#2303',
            taskNumber: 2303,
            process: 'vinaya strict 0.5.12',
            rounds: '11 rounds',
            time: '1h 54m'
          }
        ]
      },
      {
        key: 'Test (apps/cli, shard 5) (job 138461322151, step "Test shard 5\'s selected files", https://github.com/atta-labs/vinaya/actions/runs/45397013556/job/138461322151)',
        cells: [{ kind: 'text', text: 'unknown', tone: 'muted' }],
        runCount: 1,
        runs: [
          {
            id: '9338638e-9a6c-4746-988c-1a9f68d8e313',
            state: 'green',
            title: 'Task #2215',
            repository: 'atta-labs/vinaya',
            reference: '#2215',
            taskNumber: 2215,
            process: 'vinaya strict 0.5.11',
            rounds: '5 rounds',
            time: '17h 34m',
            sweptBecause: 'pull request merged'
          }
        ]
      },
      {
        key: 'Test (apps/cli, shard 5) (job 139767244580, step "Test shard 5\'s selected files", https://github.com/atta-labs/vinaya/actions/runs/45777623697/job/139767244580)',
        cells: [{ kind: 'text', text: 'unknown', tone: 'muted' }],
        runCount: 1,
        runs: [
          {
            id: 'bb432477-18d8-4066-a22d-f705af0c85c2',
            state: 'green',
            title: 'Task #2337',
            repository: 'atta-labs/vinaya',
            reference: '#2337',
            taskNumber: 2337,
            process: 'vinaya strict 0.5.11',
            rounds: '2 rounds',
            time: '13m 54s'
          }
        ]
      },
      {
        key: 'Test (apps/cli, shard 5) (job 139973432189, step "Test shard 5\'s selected files", https://github.com/atta-labs/vinaya/actions/runs/45837838533/job/139973432189)',
        cells: [{ kind: 'text', text: 'unknown', tone: 'muted' }],
        runCount: 1,
        runs: [
          {
            id: '2c10f5fc-3a28-4ba5-a460-bf4963003a1a',
            state: 'green',
            title: 'Task #2303',
            repository: 'atta-labs/vinaya',
            reference: '#2303',
            taskNumber: 2303,
            process: 'vinaya strict 0.5.12',
            rounds: '11 rounds',
            time: '1h 54m'
          }
        ]
      },
      {
        key: 'Test (apps/cli, shard 5) (job 144848380309, step "Test shard 5\'s selected files", https://github.com/atta-labs/vinaya/actions/runs/47275115908/job/144848380309)',
        cells: [{ kind: 'text', text: 'unknown', tone: 'muted' }],
        runCount: 1,
        runs: [
          {
            id: '0ad2d110-4191-4b10-8572-22979ce3377a',
            state: 'paused',
            title: 'Task #2541',
            repository: 'atta-labs/vinaya',
            reference: '#2541',
            taskNumber: 2541,
            process: 'vinaya strict 0.5.23',
            rounds: '3 rounds',
            time: '20h 24m',
            sweptBecause: 'pull request merged'
          }
        ]
      },
      {
        key: 'Test (apps/cli, shard 6) (job 142475917162, step "Test shard 6\'s selected files", https://github.com/atta-labs/vinaya/actions/runs/46598604937/job/142475917162)',
        cells: [{ kind: 'text', text: 'unknown', tone: 'muted' }],
        runCount: 1,
        runs: [
          {
            id: '092020ab-dde4-45a2-a5ee-4c425f6baea9',
            state: 'green',
            title: 'Task #2457',
            repository: 'atta-labs/vinaya',
            reference: '#2457',
            taskNumber: 2457,
            process: 'vinaya strict 0.5.21',
            rounds: '3 rounds',
            time: '1h 25m'
          }
        ]
      },
      {
        key: 'Test (apps/cli, shard 6) (job 144508871313, step "Test shard 6\'s selected files", https://github.com/atta-labs/vinaya/actions/runs/47177189020/job/144508871313)',
        cells: [{ kind: 'text', text: 'unknown', tone: 'muted' }],
        runCount: 1,
        runs: [
          {
            id: 'f61bd9d4-a06a-4228-930d-daa68cea506d',
            state: 'green',
            title: 'Task #2524',
            repository: 'atta-labs/vinaya',
            reference: '#2524',
            taskNumber: 2524,
            process: 'vinaya strict 0.5.23',
            rounds: '4 rounds',
            time: '38m 24s'
          }
        ]
      },
      {
        key: 'Test (shared packages) (job 140891225120, step "Test the packages the pull request affects", https://github.com/atta-labs/vinaya/actions/runs/46116144038/job/140891225120)',
        cells: [{ kind: 'text', text: 'unknown', tone: 'muted' }],
        runCount: 1,
        runs: [
          {
            id: '58a78dfd-ad53-42f4-9063-9c8945990ffa',
            state: 'green',
            title: 'Task #2373',
            repository: 'atta-labs/vinaya',
            reference: '#2373',
            taskNumber: 2373,
            process: 'vinaya strict 0.5.18',
            rounds: '2 rounds',
            time: '27m 37s'
          }
        ]
      },
      {
        key: 'vinaya check evidence-fresh (run 143612408107, started 2026-12-02T16:14:50Z)',
        cells: [{ kind: 'text', text: 'unknown', tone: 'muted' }],
        runCount: 1,
        runs: [
          {
            id: 'a51b2825-5046-4948-b4eb-3a376aeadb1b',
            state: 'green',
            title: 'Task #2502',
            repository: 'atta-labs/vinaya',
            reference: '#2502',
            taskNumber: 2502,
            process: 'vinaya strict 0.5.23',
            rounds: '7 rounds',
            time: '1h 33m'
          }
        ]
      },
      {
        key: 'vinaya read pull request (run 143620762336, started 2026-12-02T16:29:25Z)',
        cells: [{ kind: 'text', text: 'unknown', tone: 'muted' }],
        runCount: 1,
        runs: [
          {
            id: 'a51b2825-5046-4948-b4eb-3a376aeadb1b',
            state: 'green',
            title: 'Task #2502',
            repository: 'atta-labs/vinaya',
            reference: '#2502',
            taskNumber: 2502,
            process: 'vinaya strict 0.5.23',
            rounds: '7 rounds',
            time: '1h 33m'
          }
        ]
      },
      {
        key: 'workflow Sandbox conformance (macOS) run 45658366431 ended failure',
        cells: [{ kind: 'text', text: 'unknown', tone: 'muted' }],
        runCount: 1,
        runs: [
          {
            id: '6914e64e-2160-48ee-9982-972e9d29d590',
            state: 'green',
            title: 'Task #2312',
            repository: 'atta-labs/vinaya',
            reference: '#2312',
            taskNumber: 2312,
            process: 'vinaya strict 0.5.11',
            rounds: '2 rounds',
            time: '5h 42m'
          }
        ]
      },
      {
        key: 'workflow Sandbox conformance (macOS) run 45847632181 ended failure',
        cells: [{ kind: 'text', text: 'unknown', tone: 'muted' }],
        runCount: 1,
        runs: [
          {
            id: 'aec435c8-cb0a-4269-8613-c398f9423d65',
            state: 'green',
            title: 'Task #2304',
            repository: 'atta-labs/vinaya',
            reference: '#2304',
            taskNumber: 2304,
            process: 'vinaya strict 0.5.14',
            rounds: '3 rounds',
            time: '18m 16s'
          }
        ]
      },
      {
        key: 'workflow Sandbox conformance (macOS) run 46691413044 ended failure',
        cells: [{ kind: 'text', text: 'unknown', tone: 'muted' }],
        runCount: 1,
        runs: [
          {
            id: '89a2a6f2-cc70-43bf-9ef8-068ba57c2f65',
            state: 'paused',
            title: 'Task #2467',
            repository: 'atta-labs/vinaya',
            reference: '#2467',
            taskNumber: 2467,
            process: 'vinaya strict 0.5.22',
            rounds: '3 rounds',
            time: '2h 07m',
            sweptBecause: 'pull request merged'
          }
        ]
      },
      {
        key: 'workflow Sandbox conformance (macOS) run 46695010725 ended failure',
        cells: [{ kind: 'text', text: 'unknown', tone: 'muted' }],
        runCount: 1,
        runs: [
          {
            id: '89a2a6f2-cc70-43bf-9ef8-068ba57c2f65',
            state: 'paused',
            title: 'Task #2467',
            repository: 'atta-labs/vinaya',
            reference: '#2467',
            taskNumber: 2467,
            process: 'vinaya strict 0.5.22',
            rounds: '3 rounds',
            time: '2h 07m',
            sweptBecause: 'pull request merged'
          }
        ]
      },
      {
        key: 'workflow Sandbox conformance (macOS) run 46698865380 ended failure',
        cells: [{ kind: 'text', text: 'unknown', tone: 'muted' }],
        runCount: 1,
        runs: [
          {
            id: '89a2a6f2-cc70-43bf-9ef8-068ba57c2f65',
            state: 'paused',
            title: 'Task #2467',
            repository: 'atta-labs/vinaya',
            reference: '#2467',
            taskNumber: 2467,
            process: 'vinaya strict 0.5.22',
            rounds: '3 rounds',
            time: '2h 07m',
            sweptBecause: 'pull request merged'
          }
        ]
      },
      {
        key: 'workflow Sandbox conformance (macOS) run 46714429949 ended failure',
        cells: [{ kind: 'text', text: 'unknown', tone: 'muted' }],
        runCount: 1,
        runs: [
          {
            id: 'd60523ef-54e2-4b69-9aab-7da6be82084d',
            state: 'paused',
            title: 'Task #2468',
            repository: 'atta-labs/vinaya',
            reference: '#2468',
            taskNumber: 2468,
            process: 'vinaya strict 0.5.22',
            rounds: '1 round',
            time: '41m 54s',
            sweptBecause: 'pull request merged'
          }
        ]
      },
      {
        key: 'workflow Sandbox conformance (macOS) run 46720529402 ended failure',
        cells: [{ kind: 'text', text: 'unknown', tone: 'muted' }],
        runCount: 1,
        runs: [
          {
            id: '24c48bcb-b026-41f2-b30b-ce2fa2280aec',
            state: 'paused',
            title: 'Task #2147',
            repository: 'atta-labs/vinaya',
            reference: '#2147',
            taskNumber: 2147,
            process: 'vinaya strict 0.5.22',
            rounds: '1 round',
            time: '1h 21m',
            sweptBecause: 'pull request merged'
          }
        ]
      },
      {
        key: 'workflow Sandbox conformance (macOS) run 46724617681 ended failure',
        cells: [{ kind: 'text', text: 'unknown', tone: 'muted' }],
        runCount: 1,
        runs: [
          {
            id: '24c48bcb-b026-41f2-b30b-ce2fa2280aec',
            state: 'paused',
            title: 'Task #2147',
            repository: 'atta-labs/vinaya',
            reference: '#2147',
            taskNumber: 2147,
            process: 'vinaya strict 0.5.22',
            rounds: '1 round',
            time: '1h 21m',
            sweptBecause: 'pull request merged'
          }
        ]
      },
      {
        key: 'workflow Sandbox conformance (macOS) run 46728337256 ended failure',
        cells: [{ kind: 'text', text: 'unknown', tone: 'muted' }],
        runCount: 1,
        runs: [
          {
            id: '24c48bcb-b026-41f2-b30b-ce2fa2280aec',
            state: 'paused',
            title: 'Task #2147',
            repository: 'atta-labs/vinaya',
            reference: '#2147',
            taskNumber: 2147,
            process: 'vinaya strict 0.5.22',
            rounds: '1 round',
            time: '1h 21m',
            sweptBecause: 'pull request merged'
          }
        ]
      }
    ],
    gap: null,
    footnote:
      'Each figure keeps the runs it was built from. Answers describe what the Log recorded; they never say one choice caused another.'
  },
  q7: {
    answer: {
      id: 'q7',
      number: 'Q7',
      question: 'Are checks deterministic?',
      figure: null,
      figureLabel: 'whether a check answers the same twice',
      figureTone: 'muted',
      bars: [
        {
          label: 'pr-premise-reassert',
          value: '63 failures · v1',
          share: 0.3684210526315789,
          tone: 'muted',
          state: 'known'
        },
        {
          label: 'pr-report-density',
          value: '17 failures · v1',
          share: 0.09941520467836257,
          tone: 'muted',
          state: 'known'
        },
        {
          label: 'changeset-coverage',
          value: '11 failures · v1',
          share: 0.06432748538011696,
          tone: 'muted',
          state: 'known'
        },
        {
          label: 'evidence-fresh',
          value: '11 failures · v1',
          share: 0.06432748538011696,
          tone: 'muted',
          state: 'known'
        },
        {
          label: 'dispatch-readiness',
          value: '7 failures · v1',
          share: 0.04093567251461988,
          tone: 'muted',
          state: 'known'
        }
      ],
      unknowns: [
        { what: 'Determinism', why: 'no input fingerprint is recorded, and the recorded check version is one constant' }
      ],
      note: null,
      coverage: '216 runs · failures by check version'
    },
    summary:
      'Whether a check gives the same answer on the same input. The Log lists each check’s failures by version; it records no input fingerprint, so the answer itself stays unknown.',
    coverage: [
      { value: '216', label: 'RUNS READ', tone: 'foreground' },
      { value: '216', label: 'USED', tone: 'foreground' },
      { value: '0', label: 'UNFINISHED · LEFT OUT', tone: 'muted', hint: 'Their run has not ended yet' },
      {
        value: '0',
        label: 'NO WORK REFERENCE · LEFT OUT',
        tone: 'muted',
        hint: 'Finished, but named no task, plan task or phase'
      },
      {
        value: '1',
        label: 'REASONS UNKNOWN',
        tone: 'muted',
        hint: 'Each reason a figure could not be read, counted once however many runs it touches'
      }
    ],
    tableLabel: 'Are checks deterministic?',
    keyLabel: 'CHECK',
    columns: [{ label: 'VALUE', kind: 'end' }],
    rows: [
      {
        key: 'pr-premise-reassert',
        cells: [{ kind: 'text', text: '63 failures · v1', tone: 'foreground' }],
        runCount: 55,
        runs: [
          {
            id: '00fd3a20-9bf2-4330-9930-62ca070ad85c',
            state: 'green',
            title: 'Task #2497',
            repository: 'atta-labs/vinaya',
            reference: '#2497',
            taskNumber: 2497,
            process: 'vinaya strict 0.5.23',
            rounds: '1 round',
            time: '19m 34s'
          },
          {
            id: '02546828-3b02-40aa-8078-cdeb646c4c47',
            state: 'green',
            title: 'Task #2387',
            repository: 'atta-labs/vinaya',
            reference: '#2387',
            taskNumber: 2387,
            process: 'vinaya strict 0.5.18',
            rounds: '2 rounds',
            time: '41m 54s'
          },
          {
            id: '057d096e-78b1-4a71-a1cf-6d188248cf45',
            state: 'green',
            title: 'Task #2418',
            repository: 'atta-labs/vinaya',
            reference: '#2418',
            taskNumber: 2418,
            process: 'vinaya strict 0.5.18',
            rounds: '1 round',
            time: '5m 34s'
          },
          {
            id: '06c9c2f7-d1c1-45c5-8b8e-3ce81b9ff44c',
            state: 'green',
            title: 'Task #2499',
            repository: 'atta-labs/vinaya',
            reference: '#2499',
            taskNumber: 2499,
            process: 'vinaya strict 0.5.23',
            rounds: '2 rounds',
            time: '39m 04s'
          },
          {
            id: '0f325ac9-b11b-4903-a784-7837891c7a2a',
            state: 'green',
            title: 'Task #2510',
            repository: 'atta-labs/vinaya',
            reference: '#2510',
            taskNumber: 2510,
            process: 'vinaya strict 0.5.23',
            rounds: '1 round',
            time: '20m 11s'
          }
        ]
      },
      {
        key: 'pr-report-density',
        cells: [{ kind: 'text', text: '17 failures · v1', tone: 'foreground' }],
        runCount: 13,
        runs: [
          {
            id: '00fd3a20-9bf2-4330-9930-62ca070ad85c',
            state: 'green',
            title: 'Task #2497',
            repository: 'atta-labs/vinaya',
            reference: '#2497',
            taskNumber: 2497,
            process: 'vinaya strict 0.5.23',
            rounds: '1 round',
            time: '19m 34s'
          },
          {
            id: '2f47f539-c773-4fe8-8268-545b1d6e846d',
            state: 'green',
            title: 'Task #2532',
            repository: 'atta-labs/vinaya',
            reference: '#2532',
            taskNumber: 2532,
            process: 'vinaya strict 0.5.23',
            rounds: '4 rounds',
            time: '27m 12s'
          },
          {
            id: '51c9c9af-562a-46f8-b0a0-46f6fb0b9aed',
            state: 'green',
            title: 'Task #2374',
            repository: 'atta-labs/vinaya',
            reference: '#2374',
            taskNumber: 2374,
            process: 'vinaya strict 0.5.17',
            rounds: '2 rounds',
            time: '37m 19s'
          },
          {
            id: '5a217bbc-66c4-4b72-a385-84a7dfce5a74',
            state: 'green',
            title: 'Task #2537',
            repository: 'atta-labs/vinaya',
            reference: '#2537',
            taskNumber: 2537,
            process: 'vinaya strict 0.5.23',
            rounds: '3 rounds',
            time: '35m 33s'
          },
          {
            id: '68592b2c-1398-4b4f-b83c-c3c045ac739a',
            state: 'green',
            title: 'Task #2511',
            repository: 'atta-labs/vinaya',
            reference: '#2511',
            taskNumber: 2511,
            process: 'vinaya strict 0.5.23',
            rounds: '5 rounds',
            time: '1h 05m'
          }
        ]
      },
      {
        key: 'changeset-coverage',
        cells: [{ kind: 'text', text: '11 failures · v1', tone: 'foreground' }],
        runCount: 11,
        runs: [
          {
            id: '2746febe-fc07-4679-acf6-5a121b5cfac1',
            state: 'paused',
            title: 'Task #2503',
            repository: 'atta-labs/vinaya',
            reference: '#2503',
            taskNumber: 2503,
            process: 'vinaya strict 0.5.23',
            rounds: '4 rounds',
            time: '11h 26m',
            sweptBecause: 'issue closed'
          },
          {
            id: '423ef8b4-60a2-4d53-8189-c0de20063d7e',
            state: 'green',
            title: 'Task #2500',
            repository: 'atta-labs/vinaya',
            reference: '#2500',
            taskNumber: 2500,
            process: 'vinaya strict 0.5.23',
            rounds: '1 round',
            time: '23m 04s'
          },
          {
            id: '52459a0a-40ae-45ae-b690-bd4bf786d33b',
            state: 'green',
            title: 'Task #2582',
            repository: 'atta-labs/vinaya',
            reference: '#2582',
            taskNumber: 2582,
            process: 'vinaya strict 0.5.23',
            rounds: '1 round',
            time: '3m 34s'
          },
          {
            id: '68592b2c-1398-4b4f-b83c-c3c045ac739a',
            state: 'green',
            title: 'Task #2511',
            repository: 'atta-labs/vinaya',
            reference: '#2511',
            taskNumber: 2511,
            process: 'vinaya strict 0.5.23',
            rounds: '5 rounds',
            time: '1h 05m'
          },
          {
            id: '7266d76e-8785-4eb2-99b2-0fb266f8a034',
            state: 'green',
            title: 'Task #2505',
            repository: 'atta-labs/vinaya',
            reference: '#2505',
            taskNumber: 2505,
            process: 'vinaya strict 0.5.23',
            rounds: '4 rounds',
            time: '1h 54m'
          }
        ]
      },
      {
        key: 'evidence-fresh',
        cells: [{ kind: 'text', text: '11 failures · v1', tone: 'foreground' }],
        runCount: 6,
        runs: [
          {
            id: '45cbaab7-a777-495c-be28-0742eeabc290',
            state: 'green',
            title: 'Task #2526',
            repository: 'atta-labs/vinaya',
            reference: '#2526',
            taskNumber: 2526,
            process: 'vinaya strict 0.5.23',
            rounds: '5 rounds',
            time: '42m 02s'
          },
          {
            id: '68592b2c-1398-4b4f-b83c-c3c045ac739a',
            state: 'green',
            title: 'Task #2511',
            repository: 'atta-labs/vinaya',
            reference: '#2511',
            taskNumber: 2511,
            process: 'vinaya strict 0.5.23',
            rounds: '5 rounds',
            time: '1h 05m'
          },
          {
            id: '9870be57-48e0-4c96-8bab-3286aaaa835d',
            state: 'green',
            title: 'Task #2548',
            repository: 'atta-labs/vinaya',
            reference: '#2548',
            taskNumber: 2548,
            process: 'vinaya strict 0.5.23',
            rounds: '3 rounds',
            time: '17m 15s'
          },
          {
            id: 'b393a421-dbb1-46ad-bc22-7aedba356ce1',
            state: 'green',
            title: 'Task #2440',
            repository: 'atta-labs/vinaya',
            reference: '#2440',
            taskNumber: 2440,
            process: 'vinaya strict 0.5.20',
            rounds: '2 rounds',
            time: '3h 22m',
            sweptBecause: 'pull request merged'
          },
          {
            id: 'e23523df-f15d-48e8-93a4-c45fcabfd836',
            state: 'green',
            title: 'Task #2531',
            repository: 'atta-labs/vinaya',
            reference: '#2531',
            taskNumber: 2531,
            process: 'vinaya strict 0.5.23',
            rounds: '4 rounds',
            time: '1h 33m'
          }
        ]
      },
      {
        key: 'dispatch-readiness',
        cells: [{ kind: 'text', text: '7 failures · v1', tone: 'foreground' }],
        runCount: 5,
        runs: [
          {
            id: '25074c36-761c-4b67-8c94-a9d91c4819e1',
            state: 'paused',
            title: 'Task #2571',
            repository: 'atta-labs/vinaya',
            reference: '#2571',
            taskNumber: 2571,
            process: 'vinaya strict 0.5.23',
            rounds: '4 rounds',
            time: '22h 03m',
            sweptBecause: 'issue closed'
          },
          {
            id: '377676ce-e537-4d7a-b01a-9631c0629052',
            state: 'green',
            title: 'Task #2238',
            repository: 'atta-labs/vinaya',
            reference: '#2238',
            taskNumber: 2238,
            process: 'vinaya strict 0.5.10',
            rounds: '4 rounds',
            time: '1h 23m'
          },
          {
            id: '95db5157-057c-429b-801e-7d5277a82afb',
            state: 'green',
            title: 'Task #2429',
            repository: 'atta-labs/vinaya',
            reference: '#2429',
            taskNumber: 2429,
            process: 'vinaya strict 0.5.18',
            rounds: '3 rounds',
            time: '33m 28s'
          },
          {
            id: 'b393a421-dbb1-46ad-bc22-7aedba356ce1',
            state: 'green',
            title: 'Task #2440',
            repository: 'atta-labs/vinaya',
            reference: '#2440',
            taskNumber: 2440,
            process: 'vinaya strict 0.5.20',
            rounds: '2 rounds',
            time: '3h 22m',
            sweptBecause: 'pull request merged'
          },
          {
            id: 'b6d96232-2054-4af9-b520-e9553fa0ff95',
            state: 'green',
            title: 'Task #2412',
            repository: 'atta-labs/vinaya',
            reference: '#2412',
            taskNumber: 2412,
            process: 'vinaya strict 0.5.18',
            rounds: '1 round',
            time: '22m 03s'
          }
        ]
      },
      {
        key: 'coherence',
        cells: [{ kind: 'text', text: '6 failures · v1', tone: 'foreground' }],
        runCount: 5,
        runs: [
          {
            id: '377676ce-e537-4d7a-b01a-9631c0629052',
            state: 'green',
            title: 'Task #2238',
            repository: 'atta-labs/vinaya',
            reference: '#2238',
            taskNumber: 2238,
            process: 'vinaya strict 0.5.10',
            rounds: '4 rounds',
            time: '1h 23m'
          },
          {
            id: '95db5157-057c-429b-801e-7d5277a82afb',
            state: 'green',
            title: 'Task #2429',
            repository: 'atta-labs/vinaya',
            reference: '#2429',
            taskNumber: 2429,
            process: 'vinaya strict 0.5.18',
            rounds: '3 rounds',
            time: '33m 28s'
          },
          {
            id: '9b71c628-52c8-4280-96b9-74375e37f9f6',
            state: 'green',
            title: 'Task #2520',
            repository: 'atta-labs/vinaya',
            reference: '#2520',
            taskNumber: 2520,
            process: 'vinaya strict 0.5.23',
            rounds: '2 rounds',
            time: '9m 27s'
          },
          {
            id: 'b393a421-dbb1-46ad-bc22-7aedba356ce1',
            state: 'green',
            title: 'Task #2440',
            repository: 'atta-labs/vinaya',
            reference: '#2440',
            taskNumber: 2440,
            process: 'vinaya strict 0.5.20',
            rounds: '2 rounds',
            time: '3h 22m',
            sweptBecause: 'pull request merged'
          },
          {
            id: 'b6d96232-2054-4af9-b520-e9553fa0ff95',
            state: 'green',
            title: 'Task #2412',
            repository: 'atta-labs/vinaya',
            reference: '#2412',
            taskNumber: 2412,
            process: 'vinaya strict 0.5.18',
            rounds: '1 round',
            time: '22m 03s'
          }
        ]
      },
      {
        key: 'doc-coverage',
        cells: [{ kind: 'text', text: '5 failures · v1', tone: 'foreground' }],
        runCount: 4,
        runs: [
          {
            id: '62d0782f-b380-4a7a-aabd-705d1da027a4',
            state: 'green',
            title: 'Task #2617',
            repository: 'atta-labs/vinaya',
            reference: '#2617',
            taskNumber: 2617,
            process: 'vinaya strict 0.5.24',
            rounds: '2 rounds',
            time: '25m 42s'
          },
          {
            id: 'ba25981c-76df-4d46-acd9-a73f8101ffc9',
            state: 'green',
            title: 'Task #2380',
            repository: 'atta-labs/vinaya',
            reference: '#2380',
            taskNumber: 2380,
            process: 'vinaya strict 0.5.17',
            rounds: '2 rounds',
            time: '1h 32m'
          },
          {
            id: 'dc0f0c8c-ac24-42a5-9977-749a5f9bd8dc',
            state: 'green',
            title: 'Task #2209',
            repository: 'atta-labs/vinaya',
            reference: '#2209',
            taskNumber: 2209,
            process: 'vinaya strict 0.5.10',
            rounds: '3 rounds',
            time: '8h 04m',
            sweptBecause: 'pull request merged'
          },
          {
            id: 'dfe7197e-be18-4d6b-8bb2-63b3cde62c1d',
            state: 'green',
            title: 'Task #2361',
            repository: 'atta-labs/vinaya',
            reference: '#2361',
            taskNumber: 2361,
            process: 'vinaya strict 0.5.16',
            rounds: '6 rounds',
            time: '2h 05m'
          }
        ]
      },
      {
        key: 'vinaya check --all --diff-only',
        cells: [{ kind: 'text', text: '5 failures', tone: 'foreground' }],
        runCount: 5,
        runs: [
          {
            id: '62d0782f-b380-4a7a-aabd-705d1da027a4',
            state: 'green',
            title: 'Task #2617',
            repository: 'atta-labs/vinaya',
            reference: '#2617',
            taskNumber: 2617,
            process: 'vinaya strict 0.5.24',
            rounds: '2 rounds',
            time: '25m 42s'
          },
          {
            id: '7bc9a51c-8c50-4358-bb0c-88ea87a96d3b',
            state: 'green',
            title: 'Task #2590',
            repository: 'atta-labs/vinaya',
            reference: '#2590',
            taskNumber: 2590,
            process: 'vinaya strict 0.5.23',
            rounds: '1 round',
            time: '14m 18s'
          },
          {
            id: '8f1125d3-2cb3-4a00-8296-053c1eeb89a0',
            state: 'green',
            title: 'Task #2584',
            repository: 'atta-labs/vinaya',
            reference: '#2584',
            taskNumber: 2584,
            process: 'vinaya strict 0.5.23',
            rounds: '2 rounds',
            time: '22m 27s'
          },
          {
            id: 'dc50ad7e-a30d-4e87-aa91-e55f53b48eba',
            state: 'green',
            title: 'Task #2587',
            repository: 'atta-labs/vinaya',
            reference: '#2587',
            taskNumber: 2587,
            process: 'vinaya strict 0.5.23',
            rounds: '3 rounds',
            time: '2h 14m',
            sweptBecause: 'pull request merged'
          },
          {
            id: 'f2c478d9-dc66-4c18-9b14-365f1a3a1fbe',
            state: 'green',
            title: 'Task #2589',
            repository: 'atta-labs/vinaya',
            reference: '#2589',
            taskNumber: 2589,
            process: 'vinaya strict 0.5.23',
            rounds: '2 rounds',
            time: '34m 20s'
          }
        ]
      },
      {
        key: 'vinaya check body-bare-digits',
        cells: [{ kind: 'text', text: '5 failures', tone: 'foreground' }],
        runCount: 5,
        runs: [
          {
            id: '62d0782f-b380-4a7a-aabd-705d1da027a4',
            state: 'green',
            title: 'Task #2617',
            repository: 'atta-labs/vinaya',
            reference: '#2617',
            taskNumber: 2617,
            process: 'vinaya strict 0.5.24',
            rounds: '2 rounds',
            time: '25m 42s'
          },
          {
            id: '7bc9a51c-8c50-4358-bb0c-88ea87a96d3b',
            state: 'green',
            title: 'Task #2590',
            repository: 'atta-labs/vinaya',
            reference: '#2590',
            taskNumber: 2590,
            process: 'vinaya strict 0.5.23',
            rounds: '1 round',
            time: '14m 18s'
          },
          {
            id: '8f1125d3-2cb3-4a00-8296-053c1eeb89a0',
            state: 'green',
            title: 'Task #2584',
            repository: 'atta-labs/vinaya',
            reference: '#2584',
            taskNumber: 2584,
            process: 'vinaya strict 0.5.23',
            rounds: '2 rounds',
            time: '22m 27s'
          },
          {
            id: 'dc50ad7e-a30d-4e87-aa91-e55f53b48eba',
            state: 'green',
            title: 'Task #2587',
            repository: 'atta-labs/vinaya',
            reference: '#2587',
            taskNumber: 2587,
            process: 'vinaya strict 0.5.23',
            rounds: '3 rounds',
            time: '2h 14m',
            sweptBecause: 'pull request merged'
          },
          {
            id: 'f2c478d9-dc66-4c18-9b14-365f1a3a1fbe',
            state: 'green',
            title: 'Task #2589',
            repository: 'atta-labs/vinaya',
            reference: '#2589',
            taskNumber: 2589,
            process: 'vinaya strict 0.5.23',
            rounds: '2 rounds',
            time: '34m 20s'
          }
        ]
      },
      {
        key: 'vinaya check evidence-fresh',
        cells: [{ kind: 'text', text: '5 failures', tone: 'foreground' }],
        runCount: 5,
        runs: [
          {
            id: '62d0782f-b380-4a7a-aabd-705d1da027a4',
            state: 'green',
            title: 'Task #2617',
            repository: 'atta-labs/vinaya',
            reference: '#2617',
            taskNumber: 2617,
            process: 'vinaya strict 0.5.24',
            rounds: '2 rounds',
            time: '25m 42s'
          },
          {
            id: '7bc9a51c-8c50-4358-bb0c-88ea87a96d3b',
            state: 'green',
            title: 'Task #2590',
            repository: 'atta-labs/vinaya',
            reference: '#2590',
            taskNumber: 2590,
            process: 'vinaya strict 0.5.23',
            rounds: '1 round',
            time: '14m 18s'
          },
          {
            id: '8f1125d3-2cb3-4a00-8296-053c1eeb89a0',
            state: 'green',
            title: 'Task #2584',
            repository: 'atta-labs/vinaya',
            reference: '#2584',
            taskNumber: 2584,
            process: 'vinaya strict 0.5.23',
            rounds: '2 rounds',
            time: '22m 27s'
          },
          {
            id: 'dc50ad7e-a30d-4e87-aa91-e55f53b48eba',
            state: 'green',
            title: 'Task #2587',
            repository: 'atta-labs/vinaya',
            reference: '#2587',
            taskNumber: 2587,
            process: 'vinaya strict 0.5.23',
            rounds: '3 rounds',
            time: '2h 14m',
            sweptBecause: 'pull request merged'
          },
          {
            id: 'f2c478d9-dc66-4c18-9b14-365f1a3a1fbe',
            state: 'green',
            title: 'Task #2589',
            repository: 'atta-labs/vinaya',
            reference: '#2589',
            taskNumber: 2589,
            process: 'vinaya strict 0.5.23',
            rounds: '2 rounds',
            time: '34m 20s'
          }
        ]
      },
      {
        key: 'vinaya check principal-test-plan-wait',
        cells: [{ kind: 'text', text: '5 failures', tone: 'foreground' }],
        runCount: 5,
        runs: [
          {
            id: '62d0782f-b380-4a7a-aabd-705d1da027a4',
            state: 'green',
            title: 'Task #2617',
            repository: 'atta-labs/vinaya',
            reference: '#2617',
            taskNumber: 2617,
            process: 'vinaya strict 0.5.24',
            rounds: '2 rounds',
            time: '25m 42s'
          },
          {
            id: '7bc9a51c-8c50-4358-bb0c-88ea87a96d3b',
            state: 'green',
            title: 'Task #2590',
            repository: 'atta-labs/vinaya',
            reference: '#2590',
            taskNumber: 2590,
            process: 'vinaya strict 0.5.23',
            rounds: '1 round',
            time: '14m 18s'
          },
          {
            id: '8f1125d3-2cb3-4a00-8296-053c1eeb89a0',
            state: 'green',
            title: 'Task #2584',
            repository: 'atta-labs/vinaya',
            reference: '#2584',
            taskNumber: 2584,
            process: 'vinaya strict 0.5.23',
            rounds: '2 rounds',
            time: '22m 27s'
          },
          {
            id: 'dc50ad7e-a30d-4e87-aa91-e55f53b48eba',
            state: 'green',
            title: 'Task #2587',
            repository: 'atta-labs/vinaya',
            reference: '#2587',
            taskNumber: 2587,
            process: 'vinaya strict 0.5.23',
            rounds: '3 rounds',
            time: '2h 14m',
            sweptBecause: 'pull request merged'
          },
          {
            id: 'f2c478d9-dc66-4c18-9b14-365f1a3a1fbe',
            state: 'green',
            title: 'Task #2589',
            repository: 'atta-labs/vinaya',
            reference: '#2589',
            taskNumber: 2589,
            process: 'vinaya strict 0.5.23',
            rounds: '2 rounds',
            time: '34m 20s'
          }
        ]
      },
      {
        key: 'vinaya read pull request',
        cells: [{ kind: 'text', text: '5 failures', tone: 'foreground' }],
        runCount: 5,
        runs: [
          {
            id: '62d0782f-b380-4a7a-aabd-705d1da027a4',
            state: 'green',
            title: 'Task #2617',
            repository: 'atta-labs/vinaya',
            reference: '#2617',
            taskNumber: 2617,
            process: 'vinaya strict 0.5.24',
            rounds: '2 rounds',
            time: '25m 42s'
          },
          {
            id: '7bc9a51c-8c50-4358-bb0c-88ea87a96d3b',
            state: 'green',
            title: 'Task #2590',
            repository: 'atta-labs/vinaya',
            reference: '#2590',
            taskNumber: 2590,
            process: 'vinaya strict 0.5.23',
            rounds: '1 round',
            time: '14m 18s'
          },
          {
            id: '8f1125d3-2cb3-4a00-8296-053c1eeb89a0',
            state: 'green',
            title: 'Task #2584',
            repository: 'atta-labs/vinaya',
            reference: '#2584',
            taskNumber: 2584,
            process: 'vinaya strict 0.5.23',
            rounds: '2 rounds',
            time: '22m 27s'
          },
          {
            id: 'dc50ad7e-a30d-4e87-aa91-e55f53b48eba',
            state: 'green',
            title: 'Task #2587',
            repository: 'atta-labs/vinaya',
            reference: '#2587',
            taskNumber: 2587,
            process: 'vinaya strict 0.5.23',
            rounds: '3 rounds',
            time: '2h 14m',
            sweptBecause: 'pull request merged'
          },
          {
            id: 'f2c478d9-dc66-4c18-9b14-365f1a3a1fbe',
            state: 'green',
            title: 'Task #2589',
            repository: 'atta-labs/vinaya',
            reference: '#2589',
            taskNumber: 2589,
            process: 'vinaya strict 0.5.23',
            rounds: '2 rounds',
            time: '34m 20s'
          }
        ]
      },
      {
        key: 'vinaya review gate',
        cells: [{ kind: 'text', text: '5 failures', tone: 'foreground' }],
        runCount: 5,
        runs: [
          {
            id: '62d0782f-b380-4a7a-aabd-705d1da027a4',
            state: 'green',
            title: 'Task #2617',
            repository: 'atta-labs/vinaya',
            reference: '#2617',
            taskNumber: 2617,
            process: 'vinaya strict 0.5.24',
            rounds: '2 rounds',
            time: '25m 42s'
          },
          {
            id: '7bc9a51c-8c50-4358-bb0c-88ea87a96d3b',
            state: 'green',
            title: 'Task #2590',
            repository: 'atta-labs/vinaya',
            reference: '#2590',
            taskNumber: 2590,
            process: 'vinaya strict 0.5.23',
            rounds: '1 round',
            time: '14m 18s'
          },
          {
            id: '8f1125d3-2cb3-4a00-8296-053c1eeb89a0',
            state: 'green',
            title: 'Task #2584',
            repository: 'atta-labs/vinaya',
            reference: '#2584',
            taskNumber: 2584,
            process: 'vinaya strict 0.5.23',
            rounds: '2 rounds',
            time: '22m 27s'
          },
          {
            id: 'dc50ad7e-a30d-4e87-aa91-e55f53b48eba',
            state: 'green',
            title: 'Task #2587',
            repository: 'atta-labs/vinaya',
            reference: '#2587',
            taskNumber: 2587,
            process: 'vinaya strict 0.5.23',
            rounds: '3 rounds',
            time: '2h 14m',
            sweptBecause: 'pull request merged'
          },
          {
            id: 'f2c478d9-dc66-4c18-9b14-365f1a3a1fbe',
            state: 'green',
            title: 'Task #2589',
            repository: 'atta-labs/vinaya',
            reference: '#2589',
            taskNumber: 2589,
            process: 'vinaya strict 0.5.23',
            rounds: '2 rounds',
            time: '34m 20s'
          }
        ]
      },
      {
        key: 'doc-claims',
        cells: [{ kind: 'text', text: '4 failures · v1', tone: 'foreground' }],
        runCount: 3,
        runs: [
          {
            id: '25074c36-761c-4b67-8c94-a9d91c4819e1',
            state: 'paused',
            title: 'Task #2571',
            repository: 'atta-labs/vinaya',
            reference: '#2571',
            taskNumber: 2571,
            process: 'vinaya strict 0.5.23',
            rounds: '4 rounds',
            time: '22h 03m',
            sweptBecause: 'issue closed'
          },
          {
            id: '45cbaab7-a777-495c-be28-0742eeabc290',
            state: 'green',
            title: 'Task #2526',
            repository: 'atta-labs/vinaya',
            reference: '#2526',
            taskNumber: 2526,
            process: 'vinaya strict 0.5.23',
            rounds: '5 rounds',
            time: '42m 02s'
          },
          {
            id: '7266d76e-8785-4eb2-99b2-0fb266f8a034',
            state: 'green',
            title: 'Task #2505',
            repository: 'atta-labs/vinaya',
            reference: '#2505',
            taskNumber: 2505,
            process: 'vinaya strict 0.5.23',
            rounds: '4 rounds',
            time: '1h 54m'
          }
        ]
      },
      {
        key: 'first-push-dispatch',
        cells: [{ kind: 'text', text: '3 failures · v1', tone: 'foreground' }],
        runCount: 2,
        runs: [
          {
            id: '95db5157-057c-429b-801e-7d5277a82afb',
            state: 'green',
            title: 'Task #2429',
            repository: 'atta-labs/vinaya',
            reference: '#2429',
            taskNumber: 2429,
            process: 'vinaya strict 0.5.18',
            rounds: '3 rounds',
            time: '33m 28s'
          },
          {
            id: 'b6d96232-2054-4af9-b520-e9553fa0ff95',
            state: 'green',
            title: 'Task #2412',
            repository: 'atta-labs/vinaya',
            reference: '#2412',
            taskNumber: 2412,
            process: 'vinaya strict 0.5.18',
            rounds: '1 round',
            time: '22m 03s'
          }
        ]
      },
      {
        key: 'test-plan',
        cells: [{ kind: 'text', text: '3 failures · v1', tone: 'foreground' }],
        runCount: 3,
        runs: [
          {
            id: '3c0a5b7f-3b26-41da-8a69-260a0009ee88',
            state: 'paused',
            title: 'Task #2566',
            repository: 'atta-labs/vinaya',
            reference: '#2566',
            taskNumber: 2566,
            process: 'vinaya strict 0.5.23',
            rounds: '1 round',
            time: '33m 42s',
            sweptBecause: 'pull request merged'
          },
          {
            id: '9870be57-48e0-4c96-8bab-3286aaaa835d',
            state: 'green',
            title: 'Task #2548',
            repository: 'atta-labs/vinaya',
            reference: '#2548',
            taskNumber: 2548,
            process: 'vinaya strict 0.5.23',
            rounds: '3 rounds',
            time: '17m 15s'
          },
          {
            id: 'b393a421-dbb1-46ad-bc22-7aedba356ce1',
            state: 'green',
            title: 'Task #2440',
            repository: 'atta-labs/vinaya',
            reference: '#2440',
            taskNumber: 2440,
            process: 'vinaya strict 0.5.20',
            rounds: '2 rounds',
            time: '3h 22m',
            sweptBecause: 'pull request merged'
          }
        ]
      },
      {
        key: 'branch-topology',
        cells: [{ kind: 'text', text: '2 failures · v1', tone: 'foreground' }],
        runCount: 2,
        runs: [
          {
            id: '95db5157-057c-429b-801e-7d5277a82afb',
            state: 'green',
            title: 'Task #2429',
            repository: 'atta-labs/vinaya',
            reference: '#2429',
            taskNumber: 2429,
            process: 'vinaya strict 0.5.18',
            rounds: '3 rounds',
            time: '33m 28s'
          },
          {
            id: 'b6d96232-2054-4af9-b520-e9553fa0ff95',
            state: 'green',
            title: 'Task #2412',
            repository: 'atta-labs/vinaya',
            reference: '#2412',
            taskNumber: 2412,
            process: 'vinaya strict 0.5.18',
            rounds: '1 round',
            time: '22m 03s'
          }
        ]
      },
      {
        key: 'reader-resolvable-prose',
        cells: [{ kind: 'text', text: '2 failures · v1', tone: 'foreground' }],
        runCount: 1,
        runs: [
          {
            id: '7266d76e-8785-4eb2-99b2-0fb266f8a034',
            state: 'green',
            title: 'Task #2505',
            repository: 'atta-labs/vinaya',
            reference: '#2505',
            taskNumber: 2505,
            process: 'vinaya strict 0.5.23',
            rounds: '4 rounds',
            time: '1h 54m'
          }
        ]
      },
      {
        key: 'registry-gates',
        cells: [{ kind: 'text', text: '2 failures · v1', tone: 'foreground' }],
        runCount: 2,
        runs: [
          {
            id: '25074c36-761c-4b67-8c94-a9d91c4819e1',
            state: 'paused',
            title: 'Task #2571',
            repository: 'atta-labs/vinaya',
            reference: '#2571',
            taskNumber: 2571,
            process: 'vinaya strict 0.5.23',
            rounds: '4 rounds',
            time: '22h 03m',
            sweptBecause: 'issue closed'
          },
          {
            id: 'f205c87e-d64d-40fe-addb-92919829439e',
            state: 'green',
            title: 'Task #2432',
            repository: 'atta-labs/vinaya',
            reference: '#2432',
            taskNumber: 2432,
            process: 'vinaya strict 0.5.18',
            rounds: '2 rounds',
            time: '33m 29s'
          }
        ]
      },
      {
        key: 'atta-labs/no-aeg-token',
        cells: [{ kind: 'text', text: '1 failure · v1', tone: 'foreground' }],
        runCount: 1,
        runs: [
          {
            id: 'd60523ef-54e2-4b69-9aab-7da6be82084d',
            state: 'paused',
            title: 'Task #2468',
            repository: 'atta-labs/vinaya',
            reference: '#2468',
            taskNumber: 2468,
            process: 'vinaya strict 0.5.22',
            rounds: '1 round',
            time: '41m 54s',
            sweptBecause: 'pull request merged'
          }
        ]
      },
      {
        key: 'atta-labs/process-version-bump',
        cells: [{ kind: 'text', text: '1 failure · v1', tone: 'foreground' }],
        runCount: 1,
        runs: [
          {
            id: 'd6b65c9e-8577-4f4b-a5f7-5f25ddbf37b4',
            state: 'green',
            title: 'Task #2441',
            repository: 'atta-labs/vinaya',
            reference: '#2441',
            taskNumber: 2441,
            process: 'vinaya strict 0.5.20',
            rounds: '3 rounds',
            time: '44m 26s'
          }
        ]
      },
      {
        key: 'atta-labs/ui-rules',
        cells: [{ kind: 'text', text: '1 failure · v1', tone: 'foreground' }],
        runCount: 1,
        runs: [
          {
            id: '2746febe-fc07-4679-acf6-5a121b5cfac1',
            state: 'paused',
            title: 'Task #2503',
            repository: 'atta-labs/vinaya',
            reference: '#2503',
            taskNumber: 2503,
            process: 'vinaya strict 0.5.23',
            rounds: '4 rounds',
            time: '11h 26m',
            sweptBecause: 'issue closed'
          }
        ]
      },
      {
        key: 'dead-branch-push',
        cells: [{ kind: 'text', text: '1 failure · v1', tone: 'foreground' }],
        runCount: 1,
        runs: [
          {
            id: '25074c36-761c-4b67-8c94-a9d91c4819e1',
            state: 'paused',
            title: 'Task #2571',
            repository: 'atta-labs/vinaya',
            reference: '#2571',
            taskNumber: 2571,
            process: 'vinaya strict 0.5.23',
            rounds: '4 rounds',
            time: '22h 03m',
            sweptBecause: 'issue closed'
          }
        ]
      },
      {
        key: 'doctrine-portability',
        cells: [{ kind: 'text', text: '1 failure · v1', tone: 'foreground' }],
        runCount: 1,
        runs: [
          {
            id: '25074c36-761c-4b67-8c94-a9d91c4819e1',
            state: 'paused',
            title: 'Task #2571',
            repository: 'atta-labs/vinaya',
            reference: '#2571',
            taskNumber: 2571,
            process: 'vinaya strict 0.5.23',
            rounds: '4 rounds',
            time: '22h 03m',
            sweptBecause: 'issue closed'
          }
        ]
      },
      {
        key: 'Build, lint & typecheck (job 138424452328, step "vinaya doctor — managed files match their generator", https://github.com/atta-labs/vinaya/actions/runs/45388160523/job/138424452328)',
        cells: [{ kind: 'text', text: 'unknown', tone: 'muted' }],
        runCount: 1,
        runs: [
          {
            id: '9338638e-9a6c-4746-988c-1a9f68d8e313',
            state: 'green',
            title: 'Task #2215',
            repository: 'atta-labs/vinaya',
            reference: '#2215',
            taskNumber: 2215,
            process: 'vinaya strict 0.5.11',
            rounds: '5 rounds',
            time: '17h 34m',
            sweptBecause: 'pull request merged'
          }
        ]
      },
      {
        key: 'Build, lint & typecheck (job 138427065328, step "Test the architecture ratchet against the base", https://github.com/atta-labs/vinaya/actions/runs/45388904055/job/138427065328)',
        cells: [{ kind: 'text', text: 'unknown', tone: 'muted' }],
        runCount: 1,
        runs: [
          {
            id: '9338638e-9a6c-4746-988c-1a9f68d8e313',
            state: 'green',
            title: 'Task #2215',
            repository: 'atta-labs/vinaya',
            reference: '#2215',
            taskNumber: 2215,
            process: 'vinaya strict 0.5.11',
            rounds: '5 rounds',
            time: '17h 34m',
            sweptBecause: 'pull request merged'
          }
        ]
      },
      {
        key: 'Build, lint & typecheck (job 139969918861, step "vinaya doctor — managed files match their generator", https://github.com/atta-labs/vinaya/actions/runs/45837437097/job/139969918861)',
        cells: [{ kind: 'text', text: 'unknown', tone: 'muted' }],
        runCount: 1,
        runs: [
          {
            id: '2c10f5fc-3a28-4ba5-a460-bf4963003a1a',
            state: 'green',
            title: 'Task #2303',
            repository: 'atta-labs/vinaya',
            reference: '#2303',
            taskNumber: 2303,
            process: 'vinaya strict 0.5.12',
            rounds: '11 rounds',
            time: '1h 54m'
          }
        ]
      },
      {
        key: 'Build, lint & typecheck (job 140293068938, step "Test the architecture ratchet against the base", https://github.com/atta-labs/vinaya/actions/runs/45934057311/job/140293068938)',
        cells: [{ kind: 'text', text: 'unknown', tone: 'muted' }],
        runCount: 1,
        runs: [
          {
            id: 'dfe7197e-be18-4d6b-8bb2-63b3cde62c1d',
            state: 'green',
            title: 'Task #2361',
            repository: 'atta-labs/vinaya',
            reference: '#2361',
            taskNumber: 2361,
            process: 'vinaya strict 0.5.16',
            rounds: '6 rounds',
            time: '2h 05m'
          }
        ]
      },
      {
        key: 'Build, lint & typecheck (job 140294902545, step "Test the architecture ratchet against the base", https://github.com/atta-labs/vinaya/actions/runs/45934638906/job/140294902545)',
        cells: [{ kind: 'text', text: 'unknown', tone: 'muted' }],
        runCount: 1,
        runs: [
          {
            id: 'dfe7197e-be18-4d6b-8bb2-63b3cde62c1d',
            state: 'green',
            title: 'Task #2361',
            repository: 'atta-labs/vinaya',
            reference: '#2361',
            taskNumber: 2361,
            process: 'vinaya strict 0.5.16',
            rounds: '6 rounds',
            time: '2h 05m'
          }
        ]
      },
      {
        key: 'Build, lint & typecheck (job 140427650364, step "vinaya doctor — managed files match their generator", https://github.com/atta-labs/vinaya/actions/runs/45975969145/job/140427650364)',
        cells: [{ kind: 'text', text: 'unknown', tone: 'muted' }],
        runCount: 1,
        runs: [
          {
            id: 'f88653d3-8324-402c-936b-3cf92391aba3',
            state: 'green',
            title: 'Task #2362',
            repository: 'atta-labs/vinaya',
            reference: '#2362',
            taskNumber: 2362,
            process: 'vinaya strict 0.5.17',
            rounds: '6 rounds',
            time: '6h 15m'
          }
        ]
      },
      {
        key: 'Build, lint & typecheck (job 141267520516, step "Typecheck", https://github.com/atta-labs/vinaya/actions/runs/46237779505/job/141267520516)',
        cells: [{ kind: 'text', text: 'unknown', tone: 'muted' }],
        runCount: 1,
        runs: [
          {
            id: 'b61b9281-e9e6-4116-a3b3-5de357c7ccb6',
            state: 'green',
            title: 'Task #2414',
            repository: 'atta-labs/vinaya',
            reference: '#2414',
            taskNumber: 2414,
            process: 'vinaya strict 0.5.18',
            rounds: '3 rounds',
            time: '1h 38m'
          }
        ]
      },
      {
        key: 'Build, lint & typecheck (job 141399607153, step "Test the architecture ratchet against the base", https://github.com/atta-labs/vinaya/actions/runs/46279945808/job/141399607153)',
        cells: [{ kind: 'text', text: 'unknown', tone: 'muted' }],
        runCount: 1,
        runs: [
          {
            id: 'f205c87e-d64d-40fe-addb-92919829439e',
            state: 'green',
            title: 'Task #2432',
            repository: 'atta-labs/vinaya',
            reference: '#2432',
            taskNumber: 2432,
            process: 'vinaya strict 0.5.18',
            rounds: '2 rounds',
            time: '33m 29s'
          }
        ]
      },
      {
        key: 'Build, lint & typecheck (job 142297849716, step "Test the architecture ratchet against the base", https://github.com/atta-labs/vinaya/actions/runs/46546309226/job/142297849716)',
        cells: [{ kind: 'text', text: 'unknown', tone: 'muted' }],
        runCount: 1,
        runs: [
          {
            id: 'b393a421-dbb1-46ad-bc22-7aedba356ce1',
            state: 'green',
            title: 'Task #2440',
            repository: 'atta-labs/vinaya',
            reference: '#2440',
            taskNumber: 2440,
            process: 'vinaya strict 0.5.20',
            rounds: '2 rounds',
            time: '3h 22m',
            sweptBecause: 'pull request merged'
          }
        ]
      },
      {
        key: 'Build, lint & typecheck (job 142538064547, step "Test the architecture ratchet against the base", https://github.com/atta-labs/vinaya/actions/runs/46617433995/job/142538064547)',
        cells: [{ kind: 'text', text: 'unknown', tone: 'muted' }],
        runCount: 1,
        runs: [
          {
            id: 'e8561eb1-53eb-460d-b8ef-c50567111c37',
            state: 'green',
            title: 'Task #2146',
            repository: 'atta-labs/vinaya',
            reference: '#2146',
            taskNumber: 2146,
            process: 'vinaya strict 0.5.20',
            rounds: '4 rounds',
            time: '2h 01m'
          }
        ]
      },
      {
        key: 'Build, lint & typecheck (job 143318755705, step "Test the architecture ratchet against the base", https://github.com/atta-labs/vinaya/actions/runs/46840253611/job/143318755705)',
        cells: [{ kind: 'text', text: 'unknown', tone: 'muted' }],
        runCount: 1,
        runs: [
          {
            id: '06c9c2f7-d1c1-45c5-8b8e-3ce81b9ff44c',
            state: 'green',
            title: 'Task #2499',
            repository: 'atta-labs/vinaya',
            reference: '#2499',
            taskNumber: 2499,
            process: 'vinaya strict 0.5.23',
            rounds: '2 rounds',
            time: '39m 04s'
          }
        ]
      },
      {
        key: 'Build, lint & typecheck (job 144054362792, step "Test the architecture ratchet against the base", https://github.com/atta-labs/vinaya/actions/runs/47048559238/job/144054362792)',
        cells: [{ kind: 'text', text: 'unknown', tone: 'muted' }],
        runCount: 1,
        runs: [
          {
            id: '68592b2c-1398-4b4f-b83c-c3c045ac739a',
            state: 'green',
            title: 'Task #2511',
            repository: 'atta-labs/vinaya',
            reference: '#2511',
            taskNumber: 2511,
            process: 'vinaya strict 0.5.23',
            rounds: '5 rounds',
            time: '1h 05m'
          }
        ]
      },
      {
        key: 'Build, lint & typecheck (job 144450366364, step "Test the architecture ratchet against the base", https://github.com/atta-labs/vinaya/actions/runs/47161620634/job/144450366364)',
        cells: [{ kind: 'text', text: 'unknown', tone: 'muted' }],
        runCount: 1,
        runs: [
          {
            id: '7b1b09c8-e220-467a-8214-af9f6ac51503',
            state: 'green',
            title: 'Task #2523',
            repository: 'atta-labs/vinaya',
            reference: '#2523',
            taskNumber: 2523,
            process: 'vinaya strict 0.5.23',
            rounds: '4 rounds',
            time: '1h 04m'
          }
        ]
      },
      {
        key: 'Build, lint & typecheck (job 144569370142, step "Test the architecture ratchet against the base", https://github.com/atta-labs/vinaya/actions/runs/47194679378/job/144569370142)',
        cells: [{ kind: 'text', text: 'unknown', tone: 'muted' }],
        runCount: 1,
        runs: [
          {
            id: '45cbaab7-a777-495c-be28-0742eeabc290',
            state: 'green',
            title: 'Task #2526',
            repository: 'atta-labs/vinaya',
            reference: '#2526',
            taskNumber: 2526,
            process: 'vinaya strict 0.5.23',
            rounds: '5 rounds',
            time: '42m 02s'
          }
        ]
      },
      {
        key: 'Build, lint & typecheck (job 144715975964, step "Test the architecture ratchet against the base", https://github.com/atta-labs/vinaya/actions/runs/47236225559/job/144715975964)',
        cells: [{ kind: 'text', text: 'unknown', tone: 'muted' }],
        runCount: 1,
        runs: [
          {
            id: 'c1d2a80b-3746-4740-94dc-cacd70d78067',
            state: 'paused',
            title: 'Task #2531',
            repository: 'atta-labs/vinaya',
            reference: '#2531',
            taskNumber: 2531,
            process: 'vinaya strict 0.5.23',
            rounds: '3 rounds',
            time: '2h 45m'
          }
        ]
      },
      {
        key: 'Build, lint & typecheck (run 141198108805, started 2026-11-29T02:20:53Z)',
        cells: [{ kind: 'text', text: 'unknown', tone: 'muted' }],
        runCount: 1,
        runs: [
          {
            id: 'f8ae3828-9a91-42db-8058-7f8269603ff9',
            state: 'green',
            title: 'Task #2406',
            repository: 'atta-labs/vinaya',
            reference: '#2406',
            taskNumber: 2406,
            process: 'vinaya strict 0.5.18',
            rounds: '3 rounds',
            time: '46m 44s'
          }
        ]
      },
      {
        key: 'Build, lint & typecheck (run 144726383077, started 2026-12-04T00:53:34Z)',
        cells: [{ kind: 'text', text: 'unknown', tone: 'muted' }],
        runCount: 1,
        runs: [
          {
            id: 'c1d2a80b-3746-4740-94dc-cacd70d78067',
            state: 'paused',
            title: 'Task #2531',
            repository: 'atta-labs/vinaya',
            reference: '#2531',
            taskNumber: 2531,
            process: 'vinaya strict 0.5.23',
            rounds: '3 rounds',
            time: '2h 45m'
          }
        ]
      },
      {
        key: 'Sandbox conformance (Linux) (job 137547199788, step "Run the suite under both sandboxes", https://github.com/atta-labs/vinaya/actions/runs/45130761966/job/137547199788)',
        cells: [{ kind: 'text', text: 'unknown', tone: 'muted' }],
        runCount: 1,
        runs: [
          {
            id: 'cbe0a5b1-a0a6-469b-9716-a697d8ca6ad5',
            state: 'paused',
            title: 'Task #2240',
            repository: 'atta-labs/vinaya',
            reference: '#2240',
            taskNumber: 2240,
            process: 'vinaya strict 0.5.11',
            rounds: '1 round',
            time: '3h 40m',
            sweptBecause: 'pull request merged'
          }
        ]
      },
      {
        key: 'Sandbox conformance (Linux) (job 138437523142, step "Run the suite under both sandboxes", https://github.com/atta-labs/vinaya/actions/runs/45390882272/job/138437523142)',
        cells: [{ kind: 'text', text: 'unknown', tone: 'muted' }],
        runCount: 1,
        runs: [
          {
            id: '9338638e-9a6c-4746-988c-1a9f68d8e313',
            state: 'green',
            title: 'Task #2215',
            repository: 'atta-labs/vinaya',
            reference: '#2215',
            taskNumber: 2215,
            process: 'vinaya strict 0.5.11',
            rounds: '5 rounds',
            time: '17h 34m',
            sweptBecause: 'pull request merged'
          }
        ]
      },
      {
        key: 'Sandbox conformance (Linux) (job 144822748807, step "Run the suite under both sandboxes", https://github.com/atta-labs/vinaya/actions/runs/47267405491/job/144822748807)',
        cells: [{ kind: 'text', text: 'unknown', tone: 'muted' }],
        runCount: 1,
        runs: [
          {
            id: '93072d62-1a11-4107-b67a-b8d0329b4180',
            state: 'green',
            title: 'Task #2562',
            repository: 'atta-labs/vinaya',
            reference: '#2562',
            taskNumber: 2562,
            process: 'vinaya strict 0.5.23',
            rounds: '4 rounds',
            time: '1h 03m'
          }
        ]
      },
      {
        key: 'Sandbox conformance (Linux) (job 144838369545, step "Run the suite under both sandboxes", https://github.com/atta-labs/vinaya/actions/runs/47272018921/job/144838369545)',
        cells: [{ kind: 'text', text: 'unknown', tone: 'muted' }],
        runCount: 1,
        runs: [
          {
            id: '0ad2d110-4191-4b10-8572-22979ce3377a',
            state: 'paused',
            title: 'Task #2541',
            repository: 'atta-labs/vinaya',
            reference: '#2541',
            taskNumber: 2541,
            process: 'vinaya strict 0.5.23',
            rounds: '3 rounds',
            time: '20h 24m',
            sweptBecause: 'pull request merged'
          }
        ]
      },
      {
        key: 'Sandbox conformance (macOS) (run 139361106251, started 2026-11-25T16:51:02Z)',
        cells: [{ kind: 'text', text: 'unknown', tone: 'muted' }],
        runCount: 1,
        runs: [
          {
            id: '6914e64e-2160-48ee-9982-972e9d29d590',
            state: 'green',
            title: 'Task #2312',
            repository: 'atta-labs/vinaya',
            reference: '#2312',
            taskNumber: 2312,
            process: 'vinaya strict 0.5.11',
            rounds: '2 rounds',
            time: '5h 42m'
          }
        ]
      },
      {
        key: 'Sandbox conformance (macOS) (run 140005320426, started 2026-11-26T15:17:41Z)',
        cells: [{ kind: 'text', text: 'unknown', tone: 'muted' }],
        runCount: 1,
        runs: [
          {
            id: 'aec435c8-cb0a-4269-8613-c398f9423d65',
            state: 'green',
            title: 'Task #2304',
            repository: 'atta-labs/vinaya',
            reference: '#2304',
            taskNumber: 2304,
            process: 'vinaya strict 0.5.14',
            rounds: '3 rounds',
            time: '18m 16s'
          }
        ]
      },
      {
        key: 'Sandbox conformance (macOS) (run 142799540276, started 2026-12-01T16:27:37Z)',
        cells: [{ kind: 'text', text: 'unknown', tone: 'muted' }],
        runCount: 1,
        runs: [
          {
            id: '89a2a6f2-cc70-43bf-9ef8-068ba57c2f65',
            state: 'paused',
            title: 'Task #2467',
            repository: 'atta-labs/vinaya',
            reference: '#2467',
            taskNumber: 2467,
            process: 'vinaya strict 0.5.22',
            rounds: '3 rounds',
            time: '2h 07m',
            sweptBecause: 'pull request merged'
          }
        ]
      },
      {
        key: 'Sandbox conformance (macOS) (run 142812466029, started 2026-12-01T16:45:21Z)',
        cells: [{ kind: 'text', text: 'unknown', tone: 'muted' }],
        runCount: 1,
        runs: [
          {
            id: '89a2a6f2-cc70-43bf-9ef8-068ba57c2f65',
            state: 'paused',
            title: 'Task #2467',
            repository: 'atta-labs/vinaya',
            reference: '#2467',
            taskNumber: 2467,
            process: 'vinaya strict 0.5.22',
            rounds: '3 rounds',
            time: '2h 07m',
            sweptBecause: 'pull request merged'
          }
        ]
      },
      {
        key: 'Sandbox conformance (macOS) (run 142826429844, started 2026-12-01T17:04:45Z)',
        cells: [{ kind: 'text', text: 'unknown', tone: 'muted' }],
        runCount: 1,
        runs: [
          {
            id: '89a2a6f2-cc70-43bf-9ef8-068ba57c2f65',
            state: 'paused',
            title: 'Task #2467',
            repository: 'atta-labs/vinaya',
            reference: '#2467',
            taskNumber: 2467,
            process: 'vinaya strict 0.5.22',
            rounds: '3 rounds',
            time: '2h 07m',
            sweptBecause: 'pull request merged'
          }
        ]
      },
      {
        key: 'Sandbox conformance (macOS) (run 142846225339, started 2026-12-01T17:32:33Z)',
        cells: [{ kind: 'text', text: 'unknown', tone: 'muted' }],
        runCount: 1,
        runs: [
          {
            id: '89a2a6f2-cc70-43bf-9ef8-068ba57c2f65',
            state: 'paused',
            title: 'Task #2467',
            repository: 'atta-labs/vinaya',
            reference: '#2467',
            taskNumber: 2467,
            process: 'vinaya strict 0.5.22',
            rounds: '3 rounds',
            time: '2h 07m',
            sweptBecause: 'pull request merged'
          }
        ]
      },
      {
        key: 'Sandbox conformance (macOS) (run 142882493537, started 2026-12-01T18:24:50Z)',
        cells: [{ kind: 'text', text: 'unknown', tone: 'muted' }],
        runCount: 1,
        runs: [
          {
            id: 'd60523ef-54e2-4b69-9aab-7da6be82084d',
            state: 'paused',
            title: 'Task #2468',
            repository: 'atta-labs/vinaya',
            reference: '#2468',
            taskNumber: 2468,
            process: 'vinaya strict 0.5.22',
            rounds: '1 round',
            time: '41m 54s',
            sweptBecause: 'pull request merged'
          }
        ]
      },
      {
        key: 'Sandbox conformance (macOS) (run 142904381827, started 2026-12-01T18:56:17Z)',
        cells: [{ kind: 'text', text: 'unknown', tone: 'muted' }],
        runCount: 1,
        runs: [
          {
            id: '24c48bcb-b026-41f2-b30b-ce2fa2280aec',
            state: 'paused',
            title: 'Task #2147',
            repository: 'atta-labs/vinaya',
            reference: '#2147',
            taskNumber: 2147,
            process: 'vinaya strict 0.5.22',
            rounds: '1 round',
            time: '1h 21m',
            sweptBecause: 'pull request merged'
          }
        ]
      },
      {
        key: 'Sandbox conformance (macOS) (run 142919025744, started 2026-12-01T19:17:31Z)',
        cells: [{ kind: 'text', text: 'unknown', tone: 'muted' }],
        runCount: 1,
        runs: [
          {
            id: '24c48bcb-b026-41f2-b30b-ce2fa2280aec',
            state: 'paused',
            title: 'Task #2147',
            repository: 'atta-labs/vinaya',
            reference: '#2147',
            taskNumber: 2147,
            process: 'vinaya strict 0.5.22',
            rounds: '1 round',
            time: '1h 21m',
            sweptBecause: 'pull request merged'
          }
        ]
      },
      {
        key: 'Sandbox conformance (macOS) (run 142932455720, started 2026-12-01T19:37:03Z)',
        cells: [{ kind: 'text', text: 'unknown', tone: 'muted' }],
        runCount: 1,
        runs: [
          {
            id: '24c48bcb-b026-41f2-b30b-ce2fa2280aec',
            state: 'paused',
            title: 'Task #2147',
            repository: 'atta-labs/vinaya',
            reference: '#2147',
            taskNumber: 2147,
            process: 'vinaya strict 0.5.22',
            rounds: '1 round',
            time: '1h 21m',
            sweptBecause: 'pull request merged'
          }
        ]
      },
      {
        key: 'Test (apps/cli, root-config probe, shard 3) (job 140344813586, step "Test shard 3 with the PR\'s config as the trust anchor", https://github.com/atta-labs/vinaya/actions/runs/45949868144/job/140344813586)',
        cells: [{ kind: 'text', text: 'unknown', tone: 'muted' }],
        runCount: 1,
        runs: [
          {
            id: 'dfe7197e-be18-4d6b-8bb2-63b3cde62c1d',
            state: 'green',
            title: 'Task #2361',
            repository: 'atta-labs/vinaya',
            reference: '#2361',
            taskNumber: 2361,
            process: 'vinaya strict 0.5.16',
            rounds: '6 rounds',
            time: '2h 05m'
          }
        ]
      },
      {
        key: 'Test (apps/cli, shard 1) (job 137484965716, step "Test shard 1\'s selected files", https://github.com/atta-labs/vinaya/actions/runs/45111006532/job/137484965716)',
        cells: [{ kind: 'text', text: 'unknown', tone: 'muted' }],
        runCount: 1,
        runs: [
          {
            id: '14e64b2c-940b-4762-b45c-38ab6b149a98',
            state: 'green',
            title: 'Task #2210',
            repository: 'atta-labs/vinaya',
            reference: '#2210',
            taskNumber: 2210,
            process: 'vinaya strict 0.5.10',
            rounds: '5 rounds',
            time: '3h 23m'
          }
        ]
      },
      {
        key: 'Test (apps/cli, shard 1) (job 141019136234, step "Test shard 1\'s selected files", https://github.com/atta-labs/vinaya/actions/runs/46157654331/job/141019136234)',
        cells: [{ kind: 'text', text: 'unknown', tone: 'muted' }],
        runCount: 1,
        runs: [
          {
            id: '46512382-098d-4861-8ef4-d39bdd16460a',
            state: 'green',
            title: 'Task #2395',
            repository: 'atta-labs/vinaya',
            reference: '#2395',
            taskNumber: 2395,
            process: 'vinaya strict 0.5.18',
            rounds: '2 rounds',
            time: '41m 12s'
          }
        ]
      },
      {
        key: 'Test (apps/cli, shard 1) (job 144838872460, step "Test shard 1\'s selected files", https://github.com/atta-labs/vinaya/actions/runs/47272077798/job/144838872460)',
        cells: [{ kind: 'text', text: 'unknown', tone: 'muted' }],
        runCount: 1,
        runs: [
          {
            id: '3c0a5b7f-3b26-41da-8a69-260a0009ee88',
            state: 'paused',
            title: 'Task #2566',
            repository: 'atta-labs/vinaya',
            reference: '#2566',
            taskNumber: 2566,
            process: 'vinaya strict 0.5.23',
            rounds: '1 round',
            time: '33m 42s',
            sweptBecause: 'pull request merged'
          }
        ]
      },
      {
        key: 'Test (apps/cli, shard 2) (job 144477199258, step "Test shard 2\'s selected files", https://github.com/atta-labs/vinaya/actions/runs/47167900912/job/144477199258)',
        cells: [{ kind: 'text', text: 'unknown', tone: 'muted' }],
        runCount: 1,
        runs: [
          {
            id: '9870be57-48e0-4c96-8bab-3286aaaa835d',
            state: 'green',
            title: 'Task #2548',
            repository: 'atta-labs/vinaya',
            reference: '#2548',
            taskNumber: 2548,
            process: 'vinaya strict 0.5.23',
            rounds: '3 rounds',
            time: '17m 15s'
          }
        ]
      },
      {
        key: 'Test (apps/cli, shard 2) (run 137709263073, started 2026-11-23T12:59:27Z)',
        cells: [{ kind: 'text', text: 'unknown', tone: 'muted' }],
        runCount: 1,
        runs: [
          {
            id: 'f0eedce0-aa89-4858-8b08-f1b9eb80dcb4',
            state: 'green',
            title: 'Task #2211',
            repository: 'atta-labs/vinaya',
            reference: '#2211',
            taskNumber: 2211,
            process: 'vinaya strict 0.5.11',
            rounds: '5 rounds',
            time: '4h 23m'
          }
        ]
      },
      {
        key: 'Test (apps/cli, shard 3) (job 139877720700, step "Test shard 3\'s selected files", https://github.com/atta-labs/vinaya/actions/runs/45810222270/job/139877720700)',
        cells: [{ kind: 'text', text: 'unknown', tone: 'muted' }],
        runCount: 1,
        runs: [
          {
            id: 'bd947b95-c624-4872-8789-0531ea6b086e',
            state: 'green',
            title: 'Task #2315',
            repository: 'atta-labs/vinaya',
            reference: '#2315',
            taskNumber: 2315,
            process: 'vinaya strict 0.5.12',
            rounds: '2 rounds',
            time: '18m 49s'
          }
        ]
      },
      {
        key: 'Test (apps/cli, shard 3) (job 140344813585, step "Test shard 3\'s selected files", https://github.com/atta-labs/vinaya/actions/runs/45949868144/job/140344813585)',
        cells: [{ kind: 'text', text: 'unknown', tone: 'muted' }],
        runCount: 1,
        runs: [
          {
            id: 'dfe7197e-be18-4d6b-8bb2-63b3cde62c1d',
            state: 'green',
            title: 'Task #2361',
            repository: 'atta-labs/vinaya',
            reference: '#2361',
            taskNumber: 2361,
            process: 'vinaya strict 0.5.16',
            rounds: '6 rounds',
            time: '2h 05m'
          }
        ]
      },
      {
        key: 'Test (apps/cli, shard 4) (job 139985601888, step "Test shard 4\'s selected files", https://github.com/atta-labs/vinaya/actions/runs/45841113542/job/139985601888)',
        cells: [{ kind: 'text', text: 'unknown', tone: 'muted' }],
        runCount: 1,
        runs: [
          {
            id: '2c10f5fc-3a28-4ba5-a460-bf4963003a1a',
            state: 'green',
            title: 'Task #2303',
            repository: 'atta-labs/vinaya',
            reference: '#2303',
            taskNumber: 2303,
            process: 'vinaya strict 0.5.12',
            rounds: '11 rounds',
            time: '1h 54m'
          }
        ]
      },
      {
        key: 'Test (apps/cli, shard 5) (job 138461322151, step "Test shard 5\'s selected files", https://github.com/atta-labs/vinaya/actions/runs/45397013556/job/138461322151)',
        cells: [{ kind: 'text', text: 'unknown', tone: 'muted' }],
        runCount: 1,
        runs: [
          {
            id: '9338638e-9a6c-4746-988c-1a9f68d8e313',
            state: 'green',
            title: 'Task #2215',
            repository: 'atta-labs/vinaya',
            reference: '#2215',
            taskNumber: 2215,
            process: 'vinaya strict 0.5.11',
            rounds: '5 rounds',
            time: '17h 34m',
            sweptBecause: 'pull request merged'
          }
        ]
      },
      {
        key: 'Test (apps/cli, shard 5) (job 139767244580, step "Test shard 5\'s selected files", https://github.com/atta-labs/vinaya/actions/runs/45777623697/job/139767244580)',
        cells: [{ kind: 'text', text: 'unknown', tone: 'muted' }],
        runCount: 1,
        runs: [
          {
            id: 'bb432477-18d8-4066-a22d-f705af0c85c2',
            state: 'green',
            title: 'Task #2337',
            repository: 'atta-labs/vinaya',
            reference: '#2337',
            taskNumber: 2337,
            process: 'vinaya strict 0.5.11',
            rounds: '2 rounds',
            time: '13m 54s'
          }
        ]
      },
      {
        key: 'Test (apps/cli, shard 5) (job 139973432189, step "Test shard 5\'s selected files", https://github.com/atta-labs/vinaya/actions/runs/45837838533/job/139973432189)',
        cells: [{ kind: 'text', text: 'unknown', tone: 'muted' }],
        runCount: 1,
        runs: [
          {
            id: '2c10f5fc-3a28-4ba5-a460-bf4963003a1a',
            state: 'green',
            title: 'Task #2303',
            repository: 'atta-labs/vinaya',
            reference: '#2303',
            taskNumber: 2303,
            process: 'vinaya strict 0.5.12',
            rounds: '11 rounds',
            time: '1h 54m'
          }
        ]
      },
      {
        key: 'Test (apps/cli, shard 5) (job 144848380309, step "Test shard 5\'s selected files", https://github.com/atta-labs/vinaya/actions/runs/47275115908/job/144848380309)',
        cells: [{ kind: 'text', text: 'unknown', tone: 'muted' }],
        runCount: 1,
        runs: [
          {
            id: '0ad2d110-4191-4b10-8572-22979ce3377a',
            state: 'paused',
            title: 'Task #2541',
            repository: 'atta-labs/vinaya',
            reference: '#2541',
            taskNumber: 2541,
            process: 'vinaya strict 0.5.23',
            rounds: '3 rounds',
            time: '20h 24m',
            sweptBecause: 'pull request merged'
          }
        ]
      },
      {
        key: 'Test (apps/cli, shard 6) (job 142475917162, step "Test shard 6\'s selected files", https://github.com/atta-labs/vinaya/actions/runs/46598604937/job/142475917162)',
        cells: [{ kind: 'text', text: 'unknown', tone: 'muted' }],
        runCount: 1,
        runs: [
          {
            id: '092020ab-dde4-45a2-a5ee-4c425f6baea9',
            state: 'green',
            title: 'Task #2457',
            repository: 'atta-labs/vinaya',
            reference: '#2457',
            taskNumber: 2457,
            process: 'vinaya strict 0.5.21',
            rounds: '3 rounds',
            time: '1h 25m'
          }
        ]
      },
      {
        key: 'Test (apps/cli, shard 6) (job 144508871313, step "Test shard 6\'s selected files", https://github.com/atta-labs/vinaya/actions/runs/47177189020/job/144508871313)',
        cells: [{ kind: 'text', text: 'unknown', tone: 'muted' }],
        runCount: 1,
        runs: [
          {
            id: 'f61bd9d4-a06a-4228-930d-daa68cea506d',
            state: 'green',
            title: 'Task #2524',
            repository: 'atta-labs/vinaya',
            reference: '#2524',
            taskNumber: 2524,
            process: 'vinaya strict 0.5.23',
            rounds: '4 rounds',
            time: '38m 24s'
          }
        ]
      },
      {
        key: 'Test (shared packages) (job 140891225120, step "Test the packages the pull request affects", https://github.com/atta-labs/vinaya/actions/runs/46116144038/job/140891225120)',
        cells: [{ kind: 'text', text: 'unknown', tone: 'muted' }],
        runCount: 1,
        runs: [
          {
            id: '58a78dfd-ad53-42f4-9063-9c8945990ffa',
            state: 'green',
            title: 'Task #2373',
            repository: 'atta-labs/vinaya',
            reference: '#2373',
            taskNumber: 2373,
            process: 'vinaya strict 0.5.18',
            rounds: '2 rounds',
            time: '27m 37s'
          }
        ]
      },
      {
        key: 'vinaya check evidence-fresh (run 143612408107, started 2026-12-02T16:14:50Z)',
        cells: [{ kind: 'text', text: 'unknown', tone: 'muted' }],
        runCount: 1,
        runs: [
          {
            id: 'a51b2825-5046-4948-b4eb-3a376aeadb1b',
            state: 'green',
            title: 'Task #2502',
            repository: 'atta-labs/vinaya',
            reference: '#2502',
            taskNumber: 2502,
            process: 'vinaya strict 0.5.23',
            rounds: '7 rounds',
            time: '1h 33m'
          }
        ]
      },
      {
        key: 'vinaya read pull request (run 143620762336, started 2026-12-02T16:29:25Z)',
        cells: [{ kind: 'text', text: 'unknown', tone: 'muted' }],
        runCount: 1,
        runs: [
          {
            id: 'a51b2825-5046-4948-b4eb-3a376aeadb1b',
            state: 'green',
            title: 'Task #2502',
            repository: 'atta-labs/vinaya',
            reference: '#2502',
            taskNumber: 2502,
            process: 'vinaya strict 0.5.23',
            rounds: '7 rounds',
            time: '1h 33m'
          }
        ]
      },
      {
        key: 'workflow Sandbox conformance (macOS) run 45658366431 ended failure',
        cells: [{ kind: 'text', text: 'unknown', tone: 'muted' }],
        runCount: 1,
        runs: [
          {
            id: '6914e64e-2160-48ee-9982-972e9d29d590',
            state: 'green',
            title: 'Task #2312',
            repository: 'atta-labs/vinaya',
            reference: '#2312',
            taskNumber: 2312,
            process: 'vinaya strict 0.5.11',
            rounds: '2 rounds',
            time: '5h 42m'
          }
        ]
      },
      {
        key: 'workflow Sandbox conformance (macOS) run 45847632181 ended failure',
        cells: [{ kind: 'text', text: 'unknown', tone: 'muted' }],
        runCount: 1,
        runs: [
          {
            id: 'aec435c8-cb0a-4269-8613-c398f9423d65',
            state: 'green',
            title: 'Task #2304',
            repository: 'atta-labs/vinaya',
            reference: '#2304',
            taskNumber: 2304,
            process: 'vinaya strict 0.5.14',
            rounds: '3 rounds',
            time: '18m 16s'
          }
        ]
      },
      {
        key: 'workflow Sandbox conformance (macOS) run 46691413044 ended failure',
        cells: [{ kind: 'text', text: 'unknown', tone: 'muted' }],
        runCount: 1,
        runs: [
          {
            id: '89a2a6f2-cc70-43bf-9ef8-068ba57c2f65',
            state: 'paused',
            title: 'Task #2467',
            repository: 'atta-labs/vinaya',
            reference: '#2467',
            taskNumber: 2467,
            process: 'vinaya strict 0.5.22',
            rounds: '3 rounds',
            time: '2h 07m',
            sweptBecause: 'pull request merged'
          }
        ]
      },
      {
        key: 'workflow Sandbox conformance (macOS) run 46695010725 ended failure',
        cells: [{ kind: 'text', text: 'unknown', tone: 'muted' }],
        runCount: 1,
        runs: [
          {
            id: '89a2a6f2-cc70-43bf-9ef8-068ba57c2f65',
            state: 'paused',
            title: 'Task #2467',
            repository: 'atta-labs/vinaya',
            reference: '#2467',
            taskNumber: 2467,
            process: 'vinaya strict 0.5.22',
            rounds: '3 rounds',
            time: '2h 07m',
            sweptBecause: 'pull request merged'
          }
        ]
      },
      {
        key: 'workflow Sandbox conformance (macOS) run 46698865380 ended failure',
        cells: [{ kind: 'text', text: 'unknown', tone: 'muted' }],
        runCount: 1,
        runs: [
          {
            id: '89a2a6f2-cc70-43bf-9ef8-068ba57c2f65',
            state: 'paused',
            title: 'Task #2467',
            repository: 'atta-labs/vinaya',
            reference: '#2467',
            taskNumber: 2467,
            process: 'vinaya strict 0.5.22',
            rounds: '3 rounds',
            time: '2h 07m',
            sweptBecause: 'pull request merged'
          }
        ]
      },
      {
        key: 'workflow Sandbox conformance (macOS) run 46714429949 ended failure',
        cells: [{ kind: 'text', text: 'unknown', tone: 'muted' }],
        runCount: 1,
        runs: [
          {
            id: 'd60523ef-54e2-4b69-9aab-7da6be82084d',
            state: 'paused',
            title: 'Task #2468',
            repository: 'atta-labs/vinaya',
            reference: '#2468',
            taskNumber: 2468,
            process: 'vinaya strict 0.5.22',
            rounds: '1 round',
            time: '41m 54s',
            sweptBecause: 'pull request merged'
          }
        ]
      },
      {
        key: 'workflow Sandbox conformance (macOS) run 46720529402 ended failure',
        cells: [{ kind: 'text', text: 'unknown', tone: 'muted' }],
        runCount: 1,
        runs: [
          {
            id: '24c48bcb-b026-41f2-b30b-ce2fa2280aec',
            state: 'paused',
            title: 'Task #2147',
            repository: 'atta-labs/vinaya',
            reference: '#2147',
            taskNumber: 2147,
            process: 'vinaya strict 0.5.22',
            rounds: '1 round',
            time: '1h 21m',
            sweptBecause: 'pull request merged'
          }
        ]
      },
      {
        key: 'workflow Sandbox conformance (macOS) run 46724617681 ended failure',
        cells: [{ kind: 'text', text: 'unknown', tone: 'muted' }],
        runCount: 1,
        runs: [
          {
            id: '24c48bcb-b026-41f2-b30b-ce2fa2280aec',
            state: 'paused',
            title: 'Task #2147',
            repository: 'atta-labs/vinaya',
            reference: '#2147',
            taskNumber: 2147,
            process: 'vinaya strict 0.5.22',
            rounds: '1 round',
            time: '1h 21m',
            sweptBecause: 'pull request merged'
          }
        ]
      },
      {
        key: 'workflow Sandbox conformance (macOS) run 46728337256 ended failure',
        cells: [{ kind: 'text', text: 'unknown', tone: 'muted' }],
        runCount: 1,
        runs: [
          {
            id: '24c48bcb-b026-41f2-b30b-ce2fa2280aec',
            state: 'paused',
            title: 'Task #2147',
            repository: 'atta-labs/vinaya',
            reference: '#2147',
            taskNumber: 2147,
            process: 'vinaya strict 0.5.22',
            rounds: '1 round',
            time: '1h 21m',
            sweptBecause: 'pull request merged'
          }
        ]
      }
    ],
    gap: null,
    footnote:
      'Each figure keeps the runs it was built from. Answers describe what the Log recorded; they never say one choice caused another.'
  },
  q8: {
    answer: {
      id: 'q8',
      number: 'Q8',
      question: 'Which findings recur?',
      figure: null,
      figureLabel: 'findings came back in a later round',
      figureTone: 'muted',
      bars: [
        {
          label: 'same finding stop',
          value: '2 runs stopped on it',
          share: 0.009259259259259259,
          tone: 'destructive',
          state: 'known'
        },
        { label: 'recurring findings', value: 'unknown', share: null, tone: 'muted', state: 'unknown' }
      ],
      unknowns: [
        {
          what: 'Recurring findings',
          why: "the comparison's lists stay empty while review reports carry no finding state"
        }
      ],
      note: null,
      coverage: '216 runs'
    },
    summary: 'Findings a later round raised again, and the runs that stopped because the same finding came back.',
    coverage: [
      { value: '216', label: 'RUNS READ', tone: 'foreground' },
      { value: '216', label: 'USED', tone: 'foreground' },
      { value: '0', label: 'UNFINISHED · LEFT OUT', tone: 'muted', hint: 'Their run has not ended yet' },
      {
        value: '0',
        label: 'NO WORK REFERENCE · LEFT OUT',
        tone: 'muted',
        hint: 'Finished, but named no task, plan task or phase'
      },
      {
        value: '1',
        label: 'REASONS UNKNOWN',
        tone: 'muted',
        hint: 'Each reason a figure could not be read, counted once however many runs it touches'
      }
    ],
    tableLabel: 'Which findings recur?',
    keyLabel: 'KEY',
    columns: [{ label: 'VALUE', kind: 'end' }],
    rows: [
      {
        key: 'same finding stop',
        cells: [{ kind: 'text', text: '2 runs stopped on it', tone: 'foreground' }],
        runCount: 2,
        runs: [
          {
            id: '3393965e-93d7-40c0-aa26-af26865ee06a',
            state: 'paused',
            title: 'Task #2204',
            repository: 'atta-labs/vinaya',
            reference: '#2204',
            taskNumber: 2204,
            process: 'vinaya strict',
            rounds: '3 rounds',
            time: '1h 41m'
          },
          {
            id: 'aace8672-92dc-4d7d-8a85-264395dd03d6',
            state: 'paused',
            title: 'Task #2585',
            repository: 'atta-labs/vinaya',
            reference: '#2585',
            taskNumber: 2585,
            process: 'vinaya strict 0.5.23',
            rounds: '2 rounds',
            time: '4h 21m',
            sweptBecause: 'continued as run 3ecf4d41-1c46-4ee8-bf10-f0531a4cfca7'
          }
        ]
      },
      { key: 'recurring findings', cells: [{ kind: 'text', text: 'unknown', tone: 'muted' }], runCount: 0, runs: [] }
    ],
    gap: null,
    footnote:
      'Each figure keeps the runs it was built from. Answers describe what the Log recorded; they never say one choice caused another.'
  },
  q9: {
    answer: {
      id: 'q9',
      number: 'Q9',
      question: 'Is the instruction version the problem?',
      figure: '14',
      figureLabel: 'process versions seen',
      figureTone: 'foreground',
      bars: [
        { label: '0.5.10', value: '6 runs · 2 rounds', share: 0.09230769230769231, tone: 'primary', state: 'known' },
        { label: '0.5.11', value: '24 runs · 3 rounds', share: 0.36923076923076925, tone: 'primary', state: 'known' },
        { label: '0.5.12', value: '11 runs · 2 rounds', share: 0.16923076923076924, tone: 'primary', state: 'known' },
        { label: '0.5.14', value: '2 runs · 1 round', share: 0.03076923076923077, tone: 'primary', state: 'known' },
        { label: '0.5.15', value: '1 run · 1 round', share: 0.015384615384615385, tone: 'primary', state: 'known' }
      ],
      unknowns: [{ what: 'Unmet objectives', why: 'verdicts record no objectives' }],
      note: null,
      coverage: '216 runs · median rounds to green'
    },
    summary: 'Runs by the process version they ran, with the median round each went green in.',
    coverage: [
      { value: '216', label: 'RUNS READ', tone: 'foreground' },
      { value: '216', label: 'USED', tone: 'foreground' },
      { value: '0', label: 'UNFINISHED · LEFT OUT', tone: 'muted', hint: 'Their run has not ended yet' },
      {
        value: '0',
        label: 'NO WORK REFERENCE · LEFT OUT',
        tone: 'muted',
        hint: 'Finished, but named no task, plan task or phase'
      },
      {
        value: '2',
        label: 'REASONS UNKNOWN',
        tone: 'muted',
        hint: 'Each reason a figure could not be read, counted once however many runs it touches'
      }
    ],
    tableLabel: 'Is the instruction version the problem?',
    keyLabel: 'VERSION',
    columns: [{ label: 'VALUE', kind: 'end' }],
    rows: [
      {
        key: '0.5.10',
        cells: [{ kind: 'text', text: '6 runs · 2 rounds', tone: 'foreground' }],
        runCount: 6,
        runs: [
          {
            id: '14e64b2c-940b-4762-b45c-38ab6b149a98',
            state: 'green',
            title: 'Task #2210',
            repository: 'atta-labs/vinaya',
            reference: '#2210',
            taskNumber: 2210,
            process: 'vinaya strict 0.5.10',
            rounds: '5 rounds',
            time: '3h 23m'
          },
          {
            id: '1ea2d82e-6bdd-49e3-b001-6ebb8787fd24',
            state: 'green',
            title: 'Task #2239',
            repository: 'atta-labs/vinaya',
            reference: '#2239',
            taskNumber: 2239,
            process: 'vinaya strict 0.5.10',
            rounds: '1 round',
            time: '1h 37m',
            sweptBecause: 'pull request merged'
          },
          {
            id: '377676ce-e537-4d7a-b01a-9631c0629052',
            state: 'green',
            title: 'Task #2238',
            repository: 'atta-labs/vinaya',
            reference: '#2238',
            taskNumber: 2238,
            process: 'vinaya strict 0.5.10',
            rounds: '4 rounds',
            time: '1h 23m'
          },
          {
            id: '4fc6ae36-a781-4961-9eea-8f95f6e823c0',
            state: 'green',
            title: 'Task #2129',
            repository: 'atta-labs/vinaya',
            reference: '#2129',
            taskNumber: 2129,
            process: 'vinaya strict 0.5.10',
            rounds: '2 rounds',
            time: '9h 04m'
          },
          {
            id: 'ac401c9f-8f87-4861-b44b-a93b7f355260',
            state: 'green',
            title: 'Task #2225',
            repository: 'atta-labs/vinaya',
            reference: '#2225',
            taskNumber: 2225,
            process: 'vinaya strict 0.5.10',
            rounds: '2 rounds',
            time: '18m 51s'
          }
        ]
      },
      {
        key: '0.5.11',
        cells: [{ kind: 'text', text: '24 runs · 3 rounds', tone: 'foreground' }],
        runCount: 24,
        runs: [
          {
            id: '0d7906e1-bc30-4ea0-a9db-93b40a7f78a6',
            state: 'green',
            title: 'Task #2296',
            repository: 'atta-labs/vinaya',
            reference: '#2296',
            taskNumber: 2296,
            process: 'vinaya strict 0.5.11',
            rounds: '2 rounds',
            time: '1h 05m'
          },
          {
            id: '12900a45-7a61-40ad-a794-736ffe3444d0',
            state: 'green',
            title: 'Task #2212',
            repository: 'atta-labs/vinaya',
            reference: '#2212',
            taskNumber: 2212,
            process: 'vinaya strict 0.5.11',
            rounds: '4 rounds',
            time: '3h 03m'
          },
          {
            id: '1d7191c0-ece9-4340-9456-d9a0f9ad1a49',
            state: 'green',
            title: 'Task #2215',
            repository: 'atta-labs/vinaya',
            reference: '#2215',
            taskNumber: 2215,
            process: 'vinaya strict 0.5.11',
            rounds: '4 rounds',
            time: '2h 44m'
          },
          {
            id: '41514907-a8e1-483a-b87a-d03ade3c60cb',
            state: 'green',
            title: 'Task #2292',
            repository: 'atta-labs/vinaya',
            reference: '#2292',
            taskNumber: 2292,
            process: 'vinaya strict 0.5.11',
            rounds: '5 rounds',
            time: '1h 11m'
          },
          {
            id: '59d4a8df-180e-4ae2-829c-8bf77615b51b',
            state: 'green',
            title: 'Task #2294',
            repository: 'atta-labs/vinaya',
            reference: '#2294',
            taskNumber: 2294,
            process: 'vinaya strict 0.5.11',
            rounds: '4 rounds',
            time: '29m 00s'
          }
        ]
      },
      {
        key: '0.5.12',
        cells: [{ kind: 'text', text: '11 runs · 2 rounds', tone: 'foreground' }],
        runCount: 11,
        runs: [
          {
            id: '074eef54-ea82-460b-81cb-87ae299ccd5b',
            state: 'green',
            title: 'Task #2309',
            repository: 'atta-labs/vinaya',
            reference: '#2309',
            taskNumber: 2309,
            process: 'vinaya strict 0.5.12',
            rounds: '1 round',
            time: '19m 57s'
          },
          {
            id: '2c10f5fc-3a28-4ba5-a460-bf4963003a1a',
            state: 'green',
            title: 'Task #2303',
            repository: 'atta-labs/vinaya',
            reference: '#2303',
            taskNumber: 2303,
            process: 'vinaya strict 0.5.12',
            rounds: '11 rounds',
            time: '1h 54m'
          },
          {
            id: '3ebf1dab-5f71-44b8-ab9d-654912c1570b',
            state: 'green',
            title: 'Task #2318',
            repository: 'atta-labs/vinaya',
            reference: '#2318',
            taskNumber: 2318,
            process: 'vinaya strict 0.5.12',
            rounds: '1 round',
            time: '8m 06s'
          },
          {
            id: '4c85c483-fc1a-4e22-9531-366747f05d80',
            state: 'green',
            title: 'Task #2314',
            repository: 'atta-labs/vinaya',
            reference: '#2314',
            taskNumber: 2314,
            process: 'vinaya strict 0.5.12',
            rounds: '2 rounds',
            time: '35m 45s'
          },
          {
            id: '542ddfab-0d88-4c5e-91a6-51177342e3df',
            state: 'green',
            title: 'Task #2302',
            repository: 'atta-labs/vinaya',
            reference: '#2302',
            taskNumber: 2302,
            process: 'vinaya strict 0.5.12',
            rounds: '1 round',
            time: '47m 28s',
            sweptBecause: 'pull request merged'
          }
        ]
      },
      {
        key: '0.5.14',
        cells: [{ kind: 'text', text: '2 runs · 1 round', tone: 'foreground' }],
        runCount: 2,
        runs: [
          {
            id: '03cb7096-78d2-46e0-be60-5d9c5f7a7ef5',
            state: 'green',
            title: 'Task #2305',
            repository: 'atta-labs/vinaya',
            reference: '#2305',
            taskNumber: 2305,
            process: 'vinaya strict 0.5.14',
            rounds: '1 round',
            time: '25m 35s'
          },
          {
            id: 'aec435c8-cb0a-4269-8613-c398f9423d65',
            state: 'green',
            title: 'Task #2304',
            repository: 'atta-labs/vinaya',
            reference: '#2304',
            taskNumber: 2304,
            process: 'vinaya strict 0.5.14',
            rounds: '3 rounds',
            time: '18m 16s'
          }
        ]
      },
      {
        key: '0.5.15',
        cells: [{ kind: 'text', text: '1 run · 1 round', tone: 'foreground' }],
        runCount: 1,
        runs: [
          {
            id: '3c33c135-397a-454b-be7a-eb03b1e0eaa9',
            state: 'green',
            title: 'Task #2306',
            repository: 'atta-labs/vinaya',
            reference: '#2306',
            taskNumber: 2306,
            process: 'vinaya strict 0.5.15',
            rounds: '1 round',
            time: '14m 57s'
          }
        ]
      },
      {
        key: '0.5.16',
        cells: [{ kind: 'text', text: '3 runs · 1 round', tone: 'foreground' }],
        runCount: 3,
        runs: [
          {
            id: '6221dbe4-75ff-41ca-ae33-6eeb1130de23',
            state: 'green',
            title: 'Task #2360',
            repository: 'atta-labs/vinaya',
            reference: '#2360',
            taskNumber: 2360,
            process: 'vinaya strict 0.5.16',
            rounds: '1 round',
            time: '13m 00s'
          },
          {
            id: '8d9315ff-f88b-46e1-87f8-d3f7585b2b5c',
            state: 'green',
            title: 'Task #2358',
            repository: 'atta-labs/vinaya',
            reference: '#2358',
            taskNumber: 2358,
            process: 'vinaya strict 0.5.16',
            rounds: '1 round',
            time: '30m 42s',
            sweptBecause: 'pull request merged'
          },
          {
            id: 'dfe7197e-be18-4d6b-8bb2-63b3cde62c1d',
            state: 'green',
            title: 'Task #2361',
            repository: 'atta-labs/vinaya',
            reference: '#2361',
            taskNumber: 2361,
            process: 'vinaya strict 0.5.16',
            rounds: '6 rounds',
            time: '2h 05m'
          }
        ]
      },
      {
        key: '0.5.17',
        cells: [{ kind: 'text', text: '9 runs · 2 rounds', tone: 'foreground' }],
        runCount: 9,
        runs: [
          {
            id: '51c9c9af-562a-46f8-b0a0-46f6fb0b9aed',
            state: 'green',
            title: 'Task #2374',
            repository: 'atta-labs/vinaya',
            reference: '#2374',
            taskNumber: 2374,
            process: 'vinaya strict 0.5.17',
            rounds: '2 rounds',
            time: '37m 19s'
          },
          {
            id: '7392b529-f0ea-409b-a9fa-e9e4edb1efb4',
            state: 'green',
            title: 'Task #2367',
            repository: 'atta-labs/vinaya',
            reference: '#2367',
            taskNumber: 2367,
            process: 'vinaya strict 0.5.17',
            rounds: '1 round',
            time: '6m 31s'
          },
          {
            id: '8e03dbae-ff8e-4d7c-bd45-107a14b8e39f',
            state: 'green',
            title: 'Task #2379',
            repository: 'atta-labs/vinaya',
            reference: '#2379',
            taskNumber: 2379,
            process: 'vinaya strict 0.5.17',
            rounds: '2 rounds',
            time: '56m 00s'
          },
          {
            id: '917c65b2-9567-4f50-a889-f1fe04b47d9b',
            state: 'green',
            title: 'Task #2371',
            repository: 'atta-labs/vinaya',
            reference: '#2371',
            taskNumber: 2371,
            process: 'vinaya strict 0.5.17',
            rounds: '6 rounds',
            time: '36m 09s'
          },
          {
            id: 'ba25981c-76df-4d46-acd9-a73f8101ffc9',
            state: 'green',
            title: 'Task #2380',
            repository: 'atta-labs/vinaya',
            reference: '#2380',
            taskNumber: 2380,
            process: 'vinaya strict 0.5.17',
            rounds: '2 rounds',
            time: '1h 32m'
          }
        ]
      },
      {
        key: '0.5.18',
        cells: [{ kind: 'text', text: '28 runs · 2 rounds', tone: 'foreground' }],
        runCount: 28,
        runs: [
          {
            id: '02546828-3b02-40aa-8078-cdeb646c4c47',
            state: 'green',
            title: 'Task #2387',
            repository: 'atta-labs/vinaya',
            reference: '#2387',
            taskNumber: 2387,
            process: 'vinaya strict 0.5.18',
            rounds: '2 rounds',
            time: '41m 54s'
          },
          {
            id: '057d096e-78b1-4a71-a1cf-6d188248cf45',
            state: 'green',
            title: 'Task #2418',
            repository: 'atta-labs/vinaya',
            reference: '#2418',
            taskNumber: 2418,
            process: 'vinaya strict 0.5.18',
            rounds: '1 round',
            time: '5m 34s'
          },
          {
            id: '15ba207a-0faa-47a8-a523-a515b3d5fd98',
            state: 'paused',
            title: 'Task #2426',
            repository: 'atta-labs/vinaya',
            reference: '#2426',
            taskNumber: 2426,
            process: 'vinaya strict 0.5.18',
            rounds: '1 round',
            time: '16m 25s'
          },
          {
            id: '15f4c9e8-2447-4d9c-b072-e22979f5ede6',
            state: 'green',
            title: 'Task #2389',
            repository: 'atta-labs/vinaya',
            reference: '#2389',
            taskNumber: 2389,
            process: 'vinaya strict 0.5.18',
            rounds: '2 rounds',
            time: '30m 50s'
          },
          {
            id: '2b34159d-f0a4-42a6-8cd1-984aaf9cc454',
            state: 'green',
            title: 'Task #2427',
            repository: 'atta-labs/vinaya',
            reference: '#2427',
            taskNumber: 2427,
            process: 'vinaya strict 0.5.18',
            rounds: '1 round',
            time: '16m 23s'
          }
        ]
      },
      {
        key: '0.5.19',
        cells: [{ kind: 'text', text: '5 runs · 2 rounds', tone: 'foreground' }],
        runCount: 5,
        runs: [
          {
            id: '6144520c-be0a-4e22-98cb-fdc1123a14c1',
            state: 'green',
            title: 'Task #2446',
            repository: 'atta-labs/vinaya',
            reference: '#2446',
            taskNumber: 2446,
            process: 'vinaya strict 0.5.19',
            rounds: '1 round',
            time: '16m 06s'
          },
          {
            id: 'b4ef406b-5476-49b8-b94d-accc39eb0c39',
            state: 'green',
            title: 'Task #2439',
            repository: 'atta-labs/vinaya',
            reference: '#2439',
            taskNumber: 2439,
            process: 'vinaya strict 0.5.19',
            rounds: '2 rounds',
            time: '1h 08m'
          },
          {
            id: 'e26a469a-4aa8-4421-951e-a72de3852b59',
            state: 'green',
            title: 'Task #2437',
            repository: 'atta-labs/vinaya',
            reference: '#2437',
            taskNumber: 2437,
            process: 'vinaya strict 0.5.19',
            rounds: '4 rounds',
            time: '25m 28s'
          },
          {
            id: 'e9d61f8d-b3e5-4c4f-a446-febf1d3ab5c9',
            state: 'green',
            title: 'Task #2445',
            repository: 'atta-labs/vinaya',
            reference: '#2445',
            taskNumber: 2445,
            process: 'vinaya strict 0.5.19',
            rounds: '1 round',
            time: '22m 50s'
          },
          {
            id: 'eee8e5bb-3964-41ed-884b-a060ddcd1e7a',
            state: 'green',
            title: 'Task #2438',
            repository: 'atta-labs/vinaya',
            reference: '#2438',
            taskNumber: 2438,
            process: 'vinaya strict 0.5.19',
            rounds: '4 rounds',
            time: '1h 20m'
          }
        ]
      },
      {
        key: '0.5.20',
        cells: [{ kind: 'text', text: '5 runs · 2 rounds', tone: 'foreground' }],
        runCount: 5,
        runs: [
          {
            id: '15c251a5-715e-49ef-a6b3-4070d5139664',
            state: 'green',
            title: 'Task #2453',
            repository: 'atta-labs/vinaya',
            reference: '#2453',
            taskNumber: 2453,
            process: 'vinaya strict 0.5.20',
            rounds: '2 rounds',
            time: '10m 48s'
          },
          {
            id: '8648af52-9adb-4705-b5e3-78cc555e285c',
            state: 'green',
            title: 'Task #2459',
            repository: 'atta-labs/vinaya',
            reference: '#2459',
            taskNumber: 2459,
            process: 'vinaya strict 0.5.20',
            rounds: '2 rounds',
            time: '11m 18s'
          },
          {
            id: 'b393a421-dbb1-46ad-bc22-7aedba356ce1',
            state: 'green',
            title: 'Task #2440',
            repository: 'atta-labs/vinaya',
            reference: '#2440',
            taskNumber: 2440,
            process: 'vinaya strict 0.5.20',
            rounds: '2 rounds',
            time: '3h 22m',
            sweptBecause: 'pull request merged'
          },
          {
            id: 'd6b65c9e-8577-4f4b-a5f7-5f25ddbf37b4',
            state: 'green',
            title: 'Task #2441',
            repository: 'atta-labs/vinaya',
            reference: '#2441',
            taskNumber: 2441,
            process: 'vinaya strict 0.5.20',
            rounds: '3 rounds',
            time: '44m 26s'
          },
          {
            id: 'e8561eb1-53eb-460d-b8ef-c50567111c37',
            state: 'green',
            title: 'Task #2146',
            repository: 'atta-labs/vinaya',
            reference: '#2146',
            taskNumber: 2146,
            process: 'vinaya strict 0.5.20',
            rounds: '4 rounds',
            time: '2h 01m'
          }
        ]
      },
      {
        key: '0.5.21',
        cells: [{ kind: 'text', text: '2 runs · 3 rounds', tone: 'foreground' }],
        runCount: 2,
        runs: [
          {
            id: '092020ab-dde4-45a2-a5ee-4c425f6baea9',
            state: 'green',
            title: 'Task #2457',
            repository: 'atta-labs/vinaya',
            reference: '#2457',
            taskNumber: 2457,
            process: 'vinaya strict 0.5.21',
            rounds: '3 rounds',
            time: '1h 25m'
          },
          {
            id: 'e36cb49b-6ff3-4593-b6b1-fe0eb051cfdd',
            state: 'green',
            title: 'Task #2456',
            repository: 'atta-labs/vinaya',
            reference: '#2456',
            taskNumber: 2456,
            process: 'vinaya strict 0.5.21',
            rounds: '3 rounds',
            time: '1h 24m'
          }
        ]
      },
      {
        key: '0.5.22',
        cells: [{ kind: 'text', text: '11 runs · 2 rounds', tone: 'foreground' }],
        runCount: 11,
        runs: [
          {
            id: '19d152d2-e9b6-4be5-857d-445980b273df',
            state: 'green',
            title: 'Task #2458',
            repository: 'atta-labs/vinaya',
            reference: '#2458',
            taskNumber: 2458,
            process: 'vinaya strict 0.5.22',
            rounds: '2 rounds',
            time: '23m 30s'
          },
          {
            id: '24c48bcb-b026-41f2-b30b-ce2fa2280aec',
            state: 'paused',
            title: 'Task #2147',
            repository: 'atta-labs/vinaya',
            reference: '#2147',
            taskNumber: 2147,
            process: 'vinaya strict 0.5.22',
            rounds: '1 round',
            time: '1h 21m',
            sweptBecause: 'pull request merged'
          },
          {
            id: '35233fcd-35ab-45af-acb3-a1b8fae2e1a2',
            state: 'green',
            title: 'Task #2480',
            repository: 'atta-labs/vinaya',
            reference: '#2480',
            taskNumber: 2480,
            process: 'vinaya strict 0.5.22',
            rounds: '2 rounds',
            time: '25m 34s'
          },
          {
            id: '607c00a0-73fc-443d-8642-8030e33b6e51',
            state: 'green',
            title: 'Task #2469',
            repository: 'atta-labs/vinaya',
            reference: '#2469',
            taskNumber: 2469,
            process: 'vinaya strict 0.5.22',
            rounds: '1 round',
            time: '16m 52s'
          },
          {
            id: '6bacd997-9e50-4ad1-9ed4-ca71fe2dffe6',
            state: 'green',
            title: 'Task #2479',
            repository: 'atta-labs/vinaya',
            reference: '#2479',
            taskNumber: 2479,
            process: 'vinaya strict 0.5.22',
            rounds: '1 round',
            time: '34m 10s'
          }
        ]
      },
      {
        key: '0.5.23',
        cells: [{ kind: 'text', text: '65 runs · 2 rounds', tone: 'foreground' }],
        runCount: 65,
        runs: [
          {
            id: '00fd3a20-9bf2-4330-9930-62ca070ad85c',
            state: 'green',
            title: 'Task #2497',
            repository: 'atta-labs/vinaya',
            reference: '#2497',
            taskNumber: 2497,
            process: 'vinaya strict 0.5.23',
            rounds: '1 round',
            time: '19m 34s'
          },
          {
            id: '06c9c2f7-d1c1-45c5-8b8e-3ce81b9ff44c',
            state: 'green',
            title: 'Task #2499',
            repository: 'atta-labs/vinaya',
            reference: '#2499',
            taskNumber: 2499,
            process: 'vinaya strict 0.5.23',
            rounds: '2 rounds',
            time: '39m 04s'
          },
          {
            id: '0ad2d110-4191-4b10-8572-22979ce3377a',
            state: 'paused',
            title: 'Task #2541',
            repository: 'atta-labs/vinaya',
            reference: '#2541',
            taskNumber: 2541,
            process: 'vinaya strict 0.5.23',
            rounds: '3 rounds',
            time: '20h 24m',
            sweptBecause: 'pull request merged'
          },
          {
            id: '0f325ac9-b11b-4903-a784-7837891c7a2a',
            state: 'green',
            title: 'Task #2510',
            repository: 'atta-labs/vinaya',
            reference: '#2510',
            taskNumber: 2510,
            process: 'vinaya strict 0.5.23',
            rounds: '1 round',
            time: '20m 11s'
          },
          {
            id: '1e70b9ac-556b-4b35-a1f3-07f50ff25411',
            state: 'green',
            title: 'Task #2518',
            repository: 'atta-labs/vinaya',
            reference: '#2518',
            taskNumber: 2518,
            process: 'vinaya strict 0.5.23',
            rounds: '1 round',
            time: '6m 07s'
          }
        ]
      },
      {
        key: '0.5.24',
        cells: [{ kind: 'text', text: '1 run · 2 rounds', tone: 'foreground' }],
        runCount: 1,
        runs: [
          {
            id: '62d0782f-b380-4a7a-aabd-705d1da027a4',
            state: 'green',
            title: 'Task #2617',
            repository: 'atta-labs/vinaya',
            reference: '#2617',
            taskNumber: 2617,
            process: 'vinaya strict 0.5.24',
            rounds: '2 rounds',
            time: '25m 42s'
          }
        ]
      }
    ],
    gap: null,
    footnote:
      'Each figure keeps the runs it was built from. Answers describe what the Log recorded; they never say one choice caused another.'
  },
  q10: {
    answer: {
      id: 'q10',
      number: 'Q10',
      question: 'What change size converges?',
      figure: '1 round',
      figureLabel: 'median, at 3 files or fewer',
      figureTone: 'foreground',
      bars: [
        {
          label: '3 files or fewer',
          value: '18 runs · 1 round',
          share: 0.14173228346456693,
          tone: 'success',
          state: 'known'
        },
        {
          label: '4 to 10 files',
          value: '72 runs · 1 round',
          share: 0.5669291338582677,
          tone: 'success',
          state: 'known'
        },
        {
          label: '11 files or more',
          value: '37 runs · 2 rounds',
          share: 0.29133858267716534,
          tone: 'warning',
          state: 'known'
        }
      ],
      unknowns: [],
      note: null,
      coverage: '127 green runs · a band needs 5 runs'
    },
    summary:
      'Green runs banded by how many files the green round changed, with the median round each band went green in. A band of fewer than 5 runs shows its count and no figure.',
    coverage: [
      { value: '216', label: 'RUNS READ', tone: 'foreground' },
      { value: '216', label: 'USED', tone: 'foreground' },
      { value: '0', label: 'UNFINISHED · LEFT OUT', tone: 'muted', hint: 'Their run has not ended yet' },
      {
        value: '0',
        label: 'NO WORK REFERENCE · LEFT OUT',
        tone: 'muted',
        hint: 'Finished, but named no task, plan task or phase'
      },
      {
        value: '2',
        label: 'REASONS UNKNOWN',
        tone: 'muted',
        hint: 'Each reason a figure could not be read, counted once however many runs it touches'
      }
    ],
    tableLabel: 'What change size converges?',
    keyLabel: 'BAND',
    columns: [{ label: 'VALUE', kind: 'end' }],
    rows: [
      {
        key: '3 files or fewer',
        cells: [{ kind: 'text', text: '18 runs · 1 round', tone: 'foreground' }],
        runCount: 18,
        runs: [
          {
            id: '00fd3a20-9bf2-4330-9930-62ca070ad85c',
            state: 'green',
            title: 'Task #2497',
            repository: 'atta-labs/vinaya',
            reference: '#2497',
            taskNumber: 2497,
            process: 'vinaya strict 0.5.23',
            rounds: '1 round',
            time: '19m 34s'
          },
          {
            id: '057d096e-78b1-4a71-a1cf-6d188248cf45',
            state: 'green',
            title: 'Task #2418',
            repository: 'atta-labs/vinaya',
            reference: '#2418',
            taskNumber: 2418,
            process: 'vinaya strict 0.5.18',
            rounds: '1 round',
            time: '5m 34s'
          },
          {
            id: '4c5fcc9c-67e5-44da-bf3a-9f4fc0013625',
            state: 'green',
            title: 'Task #2470',
            repository: 'atta-labs/vinaya',
            reference: '#2470',
            taskNumber: 2470,
            process: 'vinaya strict 0.5.23',
            rounds: '1 round',
            time: '17m 27s'
          },
          {
            id: '58cc58d8-32ad-4a49-874f-84a51cc83b3a',
            state: 'green',
            title: 'Task #2490',
            repository: 'atta-labs/vinaya',
            reference: '#2490',
            taskNumber: 2490,
            process: 'vinaya strict 0.5.23',
            rounds: '1 round',
            time: '8m 26s'
          },
          {
            id: '6ff64a8e-688f-4fcc-9531-d8b21b0b2559',
            state: 'green',
            title: 'Task #2415',
            repository: 'atta-labs/vinaya',
            reference: '#2415',
            taskNumber: 2415,
            process: 'vinaya strict 0.5.18',
            rounds: '2 rounds',
            time: '1h 19m'
          }
        ]
      },
      {
        key: '4 to 10 files',
        cells: [{ kind: 'text', text: '72 runs · 1 round', tone: 'foreground' }],
        runCount: 72,
        runs: [
          {
            id: '074eef54-ea82-460b-81cb-87ae299ccd5b',
            state: 'green',
            title: 'Task #2309',
            repository: 'atta-labs/vinaya',
            reference: '#2309',
            taskNumber: 2309,
            process: 'vinaya strict 0.5.12',
            rounds: '1 round',
            time: '19m 57s'
          },
          {
            id: '0d381bae-af85-495b-b4db-df2cf53ccf27',
            state: 'green',
            title: 'Task #2222',
            repository: 'atta-labs/vinaya',
            reference: '#2222',
            taskNumber: 2222,
            process: 'vinaya strict',
            rounds: '2 rounds',
            time: '14m 01s'
          },
          {
            id: '11fae8a6-951d-44ba-9ac4-9a4d73c1cdcc',
            state: 'green',
            title: 'Task #2233',
            repository: 'atta-labs/vinaya',
            reference: '#2233',
            taskNumber: 2233,
            process: 'vinaya strict',
            rounds: '1 round',
            time: '9m 20s'
          },
          {
            id: '15a2151f-93f5-4b18-af7a-d5cdd0b0a20c',
            state: 'green',
            title: 'Task #2203',
            repository: 'atta-labs/vinaya',
            reference: '#2203',
            taskNumber: 2203,
            process: 'vinaya strict',
            rounds: '2 rounds',
            time: '33m 25s'
          },
          {
            id: '17196306-82d4-4a78-a86e-311d4ae7671c',
            state: 'green',
            title: 'Task #2226',
            repository: 'atta-labs/vinaya',
            reference: '#2226',
            taskNumber: 2226,
            process: 'vinaya strict',
            rounds: '3 rounds',
            time: '2h 01m',
            sweptBecause: 'quiet for seven days after it exited'
          }
        ]
      },
      {
        key: '11 files or more',
        cells: [{ kind: 'text', text: '37 runs · 2 rounds', tone: 'foreground' }],
        runCount: 37,
        runs: [
          {
            id: '02546828-3b02-40aa-8078-cdeb646c4c47',
            state: 'green',
            title: 'Task #2387',
            repository: 'atta-labs/vinaya',
            reference: '#2387',
            taskNumber: 2387,
            process: 'vinaya strict 0.5.18',
            rounds: '2 rounds',
            time: '41m 54s'
          },
          {
            id: '03cb7096-78d2-46e0-be60-5d9c5f7a7ef5',
            state: 'green',
            title: 'Task #2305',
            repository: 'atta-labs/vinaya',
            reference: '#2305',
            taskNumber: 2305,
            process: 'vinaya strict 0.5.14',
            rounds: '1 round',
            time: '25m 35s'
          },
          {
            id: '0d7906e1-bc30-4ea0-a9db-93b40a7f78a6',
            state: 'green',
            title: 'Task #2296',
            repository: 'atta-labs/vinaya',
            reference: '#2296',
            taskNumber: 2296,
            process: 'vinaya strict 0.5.11',
            rounds: '2 rounds',
            time: '1h 05m'
          },
          {
            id: '0f325ac9-b11b-4903-a784-7837891c7a2a',
            state: 'green',
            title: 'Task #2510',
            repository: 'atta-labs/vinaya',
            reference: '#2510',
            taskNumber: 2510,
            process: 'vinaya strict 0.5.23',
            rounds: '1 round',
            time: '20m 11s'
          },
          {
            id: '15f4c9e8-2447-4d9c-b072-e22979f5ede6',
            state: 'green',
            title: 'Task #2389',
            repository: 'atta-labs/vinaya',
            reference: '#2389',
            taskNumber: 2389,
            process: 'vinaya strict 0.5.18',
            rounds: '2 rounds',
            time: '30m 50s'
          }
        ]
      }
    ],
    gap: null,
    footnote:
      'Each figure keeps the runs it was built from. Answers describe what the Log recorded; they never say one choice caused another.'
  },
  confidence: {
    answer: {
      id: 'confidence',
      number: 'Q11',
      question: 'Does stated confidence predict review outcome?',
      figure: '84%',
      figureLabel: 'of confident rounds were approved',
      figureTone: 'foreground',
      bars: [
        { label: '80 or more', value: '72 of 86 approved', share: 0.8372093023255814, tone: 'success', state: 'known' },
        {
          label: 'under 80',
          value: '34 of 36 approved',
          share: 0.9444444444444444,
          tone: 'destructive',
          state: 'known'
        }
      ],
      unknowns: [{ what: 'Rounds without a figure', why: '44 rounds stated no confidence or verdict' }],
      note: null,
      coverage: '166 rounds from round 2 on'
    },
    summary:
      'The confidence a developer stated in each round from round 2 on, beside whether every reviewer approved that round. 80 or more counts as confident.',
    coverage: [
      { value: '216', label: 'RUNS READ', tone: 'foreground' },
      { value: '216', label: 'USED', tone: 'foreground' },
      { value: '0', label: 'UNFINISHED · LEFT OUT', tone: 'muted', hint: 'Their run has not ended yet' },
      {
        value: '0',
        label: 'NO WORK REFERENCE · LEFT OUT',
        tone: 'muted',
        hint: 'Finished, but named no task, plan task or phase'
      },
      {
        value: '4',
        label: 'REASONS UNKNOWN',
        tone: 'muted',
        hint: 'Each reason a figure could not be read, counted once however many runs it touches'
      }
    ],
    tableLabel: 'Does stated confidence predict review outcome?',
    keyLabel: 'CONFIDENCE',
    columns: [{ label: 'VALUE', kind: 'end' }],
    rows: [
      {
        key: '80 or more',
        cells: [{ kind: 'text', text: '72 of 86 approved', tone: 'foreground' }],
        runCount: 70,
        runs: [
          {
            id: '02546828-3b02-40aa-8078-cdeb646c4c47',
            state: 'green',
            title: 'Task #2387',
            repository: 'atta-labs/vinaya',
            reference: '#2387',
            taskNumber: 2387,
            process: 'vinaya strict 0.5.18',
            rounds: '2 rounds',
            time: '41m 54s'
          },
          {
            id: '0ad2d110-4191-4b10-8572-22979ce3377a',
            state: 'paused',
            title: 'Task #2541',
            repository: 'atta-labs/vinaya',
            reference: '#2541',
            taskNumber: 2541,
            process: 'vinaya strict 0.5.23',
            rounds: '3 rounds',
            time: '20h 24m',
            sweptBecause: 'pull request merged'
          },
          {
            id: '0d7906e1-bc30-4ea0-a9db-93b40a7f78a6',
            state: 'green',
            title: 'Task #2296',
            repository: 'atta-labs/vinaya',
            reference: '#2296',
            taskNumber: 2296,
            process: 'vinaya strict 0.5.11',
            rounds: '2 rounds',
            time: '1h 05m'
          },
          {
            id: '12900a45-7a61-40ad-a794-736ffe3444d0',
            state: 'green',
            title: 'Task #2212',
            repository: 'atta-labs/vinaya',
            reference: '#2212',
            taskNumber: 2212,
            process: 'vinaya strict 0.5.11',
            rounds: '4 rounds',
            time: '3h 03m'
          },
          {
            id: '14e64b2c-940b-4762-b45c-38ab6b149a98',
            state: 'green',
            title: 'Task #2210',
            repository: 'atta-labs/vinaya',
            reference: '#2210',
            taskNumber: 2210,
            process: 'vinaya strict 0.5.10',
            rounds: '5 rounds',
            time: '3h 23m'
          }
        ]
      },
      {
        key: 'under 80',
        cells: [{ kind: 'text', text: '34 of 36 approved', tone: 'foreground' }],
        runCount: 30,
        runs: [
          {
            id: '092020ab-dde4-45a2-a5ee-4c425f6baea9',
            state: 'green',
            title: 'Task #2457',
            repository: 'atta-labs/vinaya',
            reference: '#2457',
            taskNumber: 2457,
            process: 'vinaya strict 0.5.21',
            rounds: '3 rounds',
            time: '1h 25m'
          },
          {
            id: '12900a45-7a61-40ad-a794-736ffe3444d0',
            state: 'green',
            title: 'Task #2212',
            repository: 'atta-labs/vinaya',
            reference: '#2212',
            taskNumber: 2212,
            process: 'vinaya strict 0.5.11',
            rounds: '4 rounds',
            time: '3h 03m'
          },
          {
            id: '14e64b2c-940b-4762-b45c-38ab6b149a98',
            state: 'green',
            title: 'Task #2210',
            repository: 'atta-labs/vinaya',
            reference: '#2210',
            taskNumber: 2210,
            process: 'vinaya strict 0.5.10',
            rounds: '5 rounds',
            time: '3h 23m'
          },
          {
            id: '1d7191c0-ece9-4340-9456-d9a0f9ad1a49',
            state: 'green',
            title: 'Task #2215',
            repository: 'atta-labs/vinaya',
            reference: '#2215',
            taskNumber: 2215,
            process: 'vinaya strict 0.5.11',
            rounds: '4 rounds',
            time: '2h 44m'
          },
          {
            id: '4c85c483-fc1a-4e22-9531-366747f05d80',
            state: 'green',
            title: 'Task #2314',
            repository: 'atta-labs/vinaya',
            reference: '#2314',
            taskNumber: 2314,
            process: 'vinaya strict 0.5.12',
            rounds: '2 rounds',
            time: '35m 45s'
          }
        ]
      }
    ],
    gap: null,
    footnote:
      'Each figure keeps the runs it was built from. Answers describe what the Log recorded; they never say one choice caused another.'
  }
} as unknown as Readonly<Partial<Record<StatisticsAnswerId, StatisticsAnswerDetail>>>

/** One answer opened, over the last 30 days of Vinaya strict runs; `null` for an answer the snapshot does not hold. */
export function snapshotStatisticsDetail(id: StatisticsAnswerId): StatisticsAnswerDetail | null {
  return DETAILS[id] ?? null
}
