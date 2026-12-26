'use client'

import {
  Card,
  CardContent,
  type ComparisonFigure,
  ComparisonTable,
  Heading,
  NextLink,
  ScoreBadge,
  Table,
  TableBody,
  TableCell,
  TableDisclosureRow,
  TableHead,
  TableHeader,
  TableRow,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  Text,
  ToggleGroup,
  ToggleGroupItem,
  useOpenRow
} from '@vinaya/ui'
import { type ReactNode, useState } from 'react'
import {
  comparisonOf,
  type EvalCase,
  type EvalCaseKind,
  type EvalRun,
  type EvalScore,
  type EvalScoring,
  type EvalSet,
  groupsOf,
  isRepeat,
  pendingOf,
  runsOf,
  scoreOf,
  standingOf
} from '@/content/evals'

/* One tab per set of cases, each with its own runs and totals. A set is read two ways: by model, every try of a case
   added up, where a case opens to the runs behind it; or by run, where a run opens to its cases. Every figure counts
   tries that were right, so higher is always better, and a case that did not run or did not finish says so. */

const REPOSITORY = 'https://github.com/atta-labs/vinaya'

const KIND: Record<EvalCaseKind, string> = {
  planted: 'Planted bug',
  real: 'Real bug',
  clean: 'Nothing wrong',
  task: 'Task'
}

/** What a set's main figure is called: above a model, above a column of runs, and for one try that was right. */
const WORDS: Record<EvalScoring, { model: string; run: string; one: string; other: string; rule: string }> = {
  named: {
    model: 'Named',
    run: 'Bugs named',
    one: 'Named the bug',
    other: 'Missed',
    rule: 'Named means the review described the real bug and blocked it. A wrong stop blocks a good change for something that should not hold it back, even when the remark is true. Tries differ between models, so compare the shares.'
  },
  blocked: {
    model: 'Caught',
    run: 'Bugs caught',
    one: 'Caught',
    other: 'Missed',
    rule: 'Caught means the review blocked the right file. Clean means a change with nothing wrong was approved. Tries differ between models, so compare the shares.'
  },
  passed: {
    model: 'Passed',
    run: 'Passed',
    one: 'Passed',
    other: 'Failed',
    rule: 'A try that runs out of time counts as not passed, and the total without it is shown too. A try that a fault in our own test stopped is not counted, and the total with it is shown.'
  }
}

const DAY = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  timeZone: 'Asia/Bangkok'
})
const NUMBER = new Intl.NumberFormat('en-GB')

const day = (date: string) => DAY.format(new Date(date))
const dayOf = (run: EvalRun) => day(run.startedAt)
const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`
const shareOf = (score: EvalScore) =>
  score.tries === 0 ? 'not run' : `${Math.round((100 * score.right) / score.tries)}%`
/** The other way to read a total: without the tries that ran out of time. */
const withoutOutOfTime = (score: EvalScore) =>
  `${score.right} of ${score.tries - score.outOfTime} without the ${score.outOfTime} that ran out of time`
/** The strictest way to read a total: with the tries our own test stopped, as not right. */
const withUnfinished = (score: EvalScore) =>
  `${score.right} of ${score.tries + score.unfinished} with the ${score.unfinished} our test paused`
/** The tries outside the total that say nothing about the model or the factory. */
const outsideTotal = (score: EvalScore) =>
  [
    score.cutOff > 0 && `${score.cutOff} cut off, not counted`,
    score.notShown > 0 && `${score.notShown} not shown, not counted as passed`
  ].filter((line) => line !== false)
const judgedIn = (set: EvalSet) => set.scoring === 'named'
/** The cases of the main figure: the bugs, or every case of a set that is not about bugs. */
const mainOf = (set: EvalSet) => set.cases.filter((item) => item.kind !== 'clean')
const cleanOf = (set: EvalSet) => set.cases.filter((item) => item.kind === 'clean')

function Muted({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <Text as='span' tone='muted' className={className}>
      {children}
    </Text>
  )
}

/** Tries that were right, out of those that count, or what kept them from counting. */
function Score({ score }: { score: EvalScore }) {
  if (score.tries === 0) {
    if (score.unfinished > 0) return <ScoreBadge label='Paused by our test' />
    if (score.cutOff > 0) return <ScoreBadge label='Cut off' />
    return score.notShown > 0 ? <ScoreBadge label='Not shown' /> : <ScoreBadge label='Not run' tone='muted' />
  }
  if (score.outOfTime === score.tries) return <ScoreBadge label='Ran out of time' tone='warning' />
  return <ScoreBadge right={score.right} tries={score.tries} />
}

/** A run's total, both ways when a try ran out of time or was stopped by our own test. */
function Total({ score }: { score: EvalScore }) {
  return (
    <span className='flex flex-col items-start gap-1'>
      <Score score={score} />
      {score.outOfTime > 0 && <Muted>{withoutOutOfTime(score)}</Muted>}
      {score.unfinished > 0 && <Muted>{withUnfinished(score)}</Muted>}
      {score.tries > 0 && outsideTotal(score).map((line) => <Muted key={line}>{line}</Muted>)}
    </span>
  )
}

/** One case in one run, in full: a word for a single try, else its figures, and in a judged set both scores. */
function Outcome({ set, item, run }: { set: EvalSet; item: EvalCase; run: EvalRun }) {
  const tally = run.cases[item.id]
  const main = scoreOf([run], [item], set.scoring)
  if (!tally || main.outOfTime === main.tries) return <Score score={main} />
  const file = scoreOf([run], [item], 'blocked')
  const unfinished = (
    <>
      {main.outOfTime > 0 && <Muted>{main.outOfTime} ran out of time</Muted>}
      {tally.unfinished > 0 && <Muted>{tally.unfinished} paused by our test</Muted>}
      {main.cutOff > 0 && <Muted>{main.cutOff} cut off</Muted>}
      {main.notShown > 0 && <Muted>{main.notShown} not shown</Muted>}
    </>
  )
  if (main.tries === 1) {
    const right = main.right === 1
    const fileOnly = judgedIn(set) && !right && item.kind !== 'clean' && file.right === 1
    const word =
      item.kind === 'clean'
        ? right
          ? judgedIn(set)
            ? 'No wrong stop'
            : 'Approved'
          : 'Wrong stop'
        : right
          ? WORDS[set.scoring].one
          : fileOnly
            ? 'Right file only'
            : WORDS[set.scoring].other
    return (
      <span className='flex flex-wrap items-center gap-2'>
        <ScoreBadge label={word} tone={right ? 'success' : fileOnly ? 'warning' : 'destructive'} />
        {unfinished}
      </span>
    )
  }
  return (
    <span className='flex flex-wrap items-center gap-2'>
      <Score score={main} />
      {judgedIn(set) && item.kind !== 'clean' && <Muted>right file {file.right}</Muted>}
      {unfinished}
    </span>
  )
}

const hasFacts = (item: EvalCase) => Boolean(item.bug || item.note || item.pullRequest || item.fix)

/** What an opened case says about itself: what the bug did, and links to the change and its repair. */
function CaseFacts({ item }: { item: EvalCase }) {
  return (
    <div className='flex max-w-120 flex-col gap-3'>
      {item.bug && (
        <Text tone='muted' className='m-0'>
          {item.bug}
        </Text>
      )}
      {item.note && (
        <Text tone='foreground' className='m-0'>
          {item.note}
        </Text>
      )}
      {(item.pullRequest || item.fix) && (
        <span className='flex flex-wrap gap-x-5 gap-y-1'>
          {item.pullRequest && (
            <NextLink href={`${REPOSITORY}/pull/${item.pullRequest}`}>
              <Text as='span'>See the change</Text>
            </NextLink>
          )}
          {item.fix && (
            <NextLink href={`${REPOSITORY}/commit/${item.fix}`}>
              <Text as='span'>See the fix</Text>
            </NextLink>
          )}
        </span>
      )}
    </div>
  )
}

/** Below this many tries a percentage would claim too much. */
const ENOUGH_FOR_A_SHARE = 10

/** One of a model's figures: the share large, what it counts and out of how many tries beneath. A few tries make no share. */
function figureOf(label: string, score: EvalScore, few: boolean): ComparisonFigure {
  return {
    label,
    value: few ? `${score.right} of ${score.tries}` : shareOf(score),
    notes: [
      !few && `${score.right} of ${score.tries} tries`,
      score.outOfTime > 0 && withoutOutOfTime(score),
      score.unfinished > 0 && withUnfinished(score),
      ...outsideTotal(score)
    ]
  }
}

/** A figure and, when cases were run again, the same figure with those tries: no case counts only by its better try. */
function figuresOf(label: string, score: EvalScore, all: EvalScore): ComparisonFigure[] {
  const repeated = all.tries + all.unfinished > score.tries + score.unfinished
  // decided once for both, so that the two read alike
  const few = score.tries > 0 && score.tries < ENOUGH_FOR_A_SHARE
  const first = figureOf(label, score, few)
  return repeated ? [first, figureOf(`${label}, repeats included`, all, few)] : [first]
}

/** How often a model took each case it was given, all its runs together, and how many cases when some are missing. */
function triesEach(set: EvalSet, runs: readonly EvalRun[]): [string, string?] {
  const counts = set.cases
    .map((item) => scoreOf(runs, [item], set.scoring))
    .map((score) => score.tries + score.unfinished)
    .filter((count) => count > 0)
  const most = Math.max(0, ...counts)
  const tries = most === 1 ? '1 try' : `${most} tries`
  const each = `${counts.every((count) => count === most) ? '' : 'Up to '}${tries} each`
  return counts.length < set.cases.length ? [each, `${counts.length} of ${set.cases.length} cases`] : [each]
}

const shortName = (model: string) => model.replace(/^Claude /, '')

/** A model as a column: its two totals, bugs and good changes, are never added together. */
function columnOf(set: EvalSet, model: string, runs: readonly EvalRun[]) {
  const counted = runs.filter((run) => !isRepeat(run))
  const total = (label: string, cases: readonly EvalCase[]) =>
    figuresOf(label, scoreOf(counted, cases, set.scoring), scoreOf(runs, cases, set.scoring))
  const clean = cleanOf(set)
  return {
    id: model,
    name: model,
    shortName: shortName(model),
    lines: triesEach(set, runs),
    figures: [
      ...total(WORDS[set.scoring].run, mainOf(set)),
      ...(clean.length > 0 ? total(judgedIn(set) ? 'No wrong stop' : 'Clean approved', clean) : [])
    ],
    runs
  }
}

/** One model's runs of a case, each with its day and what came of it. A run without the case is listed only when no other has it. */
function CaseRuns({ set, item, runs }: { set: EvalSet; item: EvalCase; runs: readonly EvalRun[] }) {
  const having = runs.filter((run) => run.cases[item.id] !== undefined)
  const shown = having.length > 0 ? having : runs.filter((run) => !isRepeat(run))
  return (
    <ul className='flex flex-col gap-3'>
      {shown.map((run) => (
        <li key={run.id} className='flex flex-wrap items-center gap-x-3 gap-y-1'>
          <Muted className='w-28 whitespace-nowrap'>{dayOf(run)}</Muted>
          <Outcome set={set} item={item} run={run} />
        </li>
      ))}
    </ul>
  )
}

function ByModel({ set, runs, models }: { set: EvalSet; runs: readonly EvalRun[]; models: readonly string[] }) {
  const columns = models.map((model) =>
    columnOf(
      set,
      model,
      runs.filter((run) => run.model === model)
    )
  )
  const groups = groupsOf(set, runs)
  /** In a set with a heading per tool, the models that did not get every try of it right. */
  const below = (cases: readonly EvalCase[]) =>
    set.scoring === 'passed' && groups.length > 1
      ? columns.flatMap((column) => {
          const score = scoreOf(column.runs, cases, set.scoring)
          return score.right === score.tries ? [] : [`${column.shortName}: ${score.right} of ${score.tries}`]
        })
      : []
  // a heading that already says what the cases are leaves nothing for each row to repeat
  const mixed = groups.some((group) => new Set(group.cases.map((item) => item.kind)).size > 1)
  return (
    <ComparisonTable
      label={`${set.name}, by model`}
      rowsName={set.scoring === 'passed' ? 'What the agent must do' : 'What is in the change'}
      columns={columns}
      groups={groups.map((group) => ({
        id: group.id,
        name: group.name,
        notes: below(group.cases),
        rows: group.cases.map((item) => ({
          id: item.id,
          title: item.change,
          line: item.flag ?? (mixed ? KIND[item.kind] : undefined),
          item
        }))
      }))}
      cell={({ item }, column) => <Score score={scoreOf(column.runs, [item], set.scoring)} />}
      detail={({ item }) => (hasFacts(item) ? <CaseFacts item={item} /> : null)}
      cellDetail={({ item }, column) => <CaseRuns set={set} item={item} runs={column.runs} />}
    />
  )
}

/** What is left of a run beyond its figures: without the results of each try, nobody can work the figures out again. */
const RAW = { kept: undefined, partly: 'single tries partly kept', gone: 'single tries not kept' }

/** What a run covered: how many cases, out of how many in the set, and how often each. */
function coverage(set: EvalSet, run: EvalRun): string {
  const tallies = Object.values(run.cases).filter((tally) => tally !== undefined)
  const counts = tallies.map(
    (tally) => tally.tries + (tally.outOfTime ?? 0) + tally.unfinished + (tally.cutOff ?? 0) + (tally.notShown ?? 0)
  )
  const most = Math.max(0, ...counts)
  const skipped = set.cases.length - tallies.length
  const partial = skipped > 0 && !isRepeat(run)
  const parts = [partial ? `${tallies.length} of ${set.cases.length} cases` : plural(tallies.length, 'case')]
  if (most > 1) parts.push(`${counts.every((count) => count === most) ? '' : 'up to '}${most} tries each`)
  return parts.join(', ')
}

function ByRun({ set, runs }: { set: EvalSet; runs: readonly EvalRun[] }) {
  const withClean = cleanOf(set).length > 0
  const { open, toggle } = useOpenRow()
  return (
    <Table className='text-base'>
      <TableHeader>
        <TableRow>
          <TableHead>
            <Muted>Run</Muted>
          </TableHead>
          <TableHead className='max-md:px-2'>
            <Muted>{WORDS[set.scoring].run}</Muted>
          </TableHead>
          {withClean && (
            <TableHead className='max-md:px-2'>
              <Muted>{judgedIn(set) ? 'No wrong stop' : 'Clean approved'}</Muted>
            </TableHead>
          )}
          <TableHead className='max-md:hidden'>
            <Muted>Vinaya version</Muted>
          </TableHead>
          <TableHead className='text-right max-md:hidden'>
            <Muted>Tokens written</Muted>
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {runs.map((run) => {
          return (
            <TableDisclosureRow
              key={run.id}
              id={`eval-run-${run.id}`}
              open={open === run.id}
              onToggle={() => toggle(run.id)}
              title={run.model}
              line={[dayOf(run), coverage(set, run), run.raw && RAW[run.raw]].filter(Boolean).join(', ')}
              columns={withClean ? 5 : 4}
              detail={
                <div className='grid gap-x-12 gap-y-8 py-2 md:px-6 lg:grid-cols-2'>
                  {groupsOf(set, [run]).map((group) => (
                    <div key={group.id} className='flex flex-col gap-3'>
                      <Text size='lg' weight='semibold' tone='foreground' className='m-0'>
                        {group.name}
                      </Text>
                      <ul className='flex flex-col gap-3'>
                        {group.cases.map((item) => (
                          <li key={item.id} className='flex items-center justify-between gap-4'>
                            <Muted>{item.change}</Muted>
                            <Outcome set={set} item={item} run={run} />
                          </li>
                        ))}
                      </ul>
                    </div>
                  ))}
                </div>
              }
            >
              <TableCell className='py-2 max-md:px-2'>
                <Total score={scoreOf([run], mainOf(set), set.scoring)} />
              </TableCell>
              {withClean && (
                <TableCell className='py-2 max-md:px-2'>
                  <Total score={scoreOf([run], cleanOf(set), set.scoring)} />
                </TableCell>
              )}
              <TableCell className='py-2 max-md:hidden'>
                {run.commit === null ? (
                  <Muted>{run.commitNote ?? 'Not recorded'}</Muted>
                ) : (
                  <NextLink href={`${REPOSITORY}/commit/${run.commit}`} variant='nav'>
                    <Text as='span' family='mono'>
                      {run.commit.slice(0, 7)}
                    </Text>
                  </NextLink>
                )}
                {run.commit !== null && run.commitNote && <Muted className='block'>{run.commitNote}</Muted>}
              </TableCell>
              <TableCell className='py-2 text-right tabular-nums max-md:hidden'>
                {run.outputTokens === null ? (
                  <Muted>Not recorded</Muted>
                ) : (
                  <Text as='span'>{NUMBER.format(run.outputTokens)}</Text>
                )}
              </TableCell>
            </TableDisclosureRow>
          )
        })}
      </TableBody>
    </Table>
  )
}

const VIEWS = [
  { id: 'model', name: 'By model' },
  { id: 'run', name: 'By run' }
] as const

function SetResults({
  set,
  sets,
  runs: allRuns
}: {
  set: EvalSet
  sets: readonly EvalSet[]
  runs: readonly EvalRun[]
}) {
  const [view, setView] = useState<(typeof VIEWS)[number]['id']>('model')
  const runs = runsOf(set, allRuns)
  const standing = standingOf(set, allRuns)
  const comparison = comparisonOf(set, { sets, runs: allRuns })
  const caught = (model: string) => {
    const counted = runs.filter((run) => run.model === model && !isRepeat(run))
    const score = scoreOf(counted, mainOf(set), set.scoring)
    return score.tries === 0 ? 0 : score.right / score.tries
  }
  const models = [...new Set(runs.map((run) => run.model))].toSorted((a, b) => caught(b) - caught(a))
  const repeats = runs.some(isRepeat)
  const pending = pendingOf(set, allRuns).map((item) => (
    <div key={item.model} className='flex flex-wrap items-center gap-x-3 gap-y-2'>
      <ScoreBadge
        label={item.state === 'running' ? 'Running now' : 'Up next'}
        tone={item.state === 'running' ? 'accent' : undefined}
      />
      <Muted>{item.model}</Muted>
    </div>
  ))
  return (
    <div className='flex flex-col gap-5'>
      <div className='flex flex-wrap items-center justify-between gap-x-8 gap-y-4'>
        <Text tone='muted' className='m-0 max-w-160'>
          {set.line}
        </Text>
        {runs.length > 0 && (
          <ToggleGroup
            type='single'
            value={view}
            onValueChange={(next) => setView(next as typeof view)}
            aria-label='Read the results'
          >
            {VIEWS.map((option) => (
              <ToggleGroupItem key={option.id} value={option.id}>
                {option.name}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        )}
      </div>
      {set.compare && comparison.length > 0 && (
        <Card>
          <CardContent className='flex flex-col items-start gap-3'>
            <Text tone='foreground' className='m-0 max-w-160'>
              {set.compare.line}
            </Text>
            <Table className='text-base' aria-label={`${set.compare.name}, ${set.compare.other}`}>
              <TableHeader>
                <TableRow>
                  <TableHead className='max-md:px-2'>Model</TableHead>
                  <TableHead className='max-md:px-2'>{set.compare.name}</TableHead>
                  <TableHead className='max-md:px-2'>{set.compare.other}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {comparison.map((row) => (
                  <TableRow key={row.name}>
                    <TableHead scope='row' className='max-md:px-2'>
                      {row.name}
                    </TableHead>
                    <TableCell className='max-md:px-2'>
                      <Total score={row.score} />
                    </TableCell>
                    <TableCell className='max-md:px-2'>
                      <Total score={row.other} />
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      )}
      {runs.length > 0 && pending}
      {runs.length === 0 ? (
        <Card variant='placeholder'>
          <CardContent className='flex flex-col items-start gap-3'>
            <ScoreBadge label={standing.name} tone={standing.state === 'running' ? 'accent' : undefined} />
            <Text tone='foreground' className='m-0'>
              {standing.line}
            </Text>
          </CardContent>
        </Card>
      ) : view === 'model' ? (
        <ByModel set={set} runs={runs} models={models} />
      ) : (
        <ByRun set={set} runs={runs} />
      )}
      {runs.length === 0 && pending}
      {runs.length === 0 && set.cases.length > 0 && (
        <div className='mt-6 flex flex-col gap-4'>
          <Heading level={3} variant='subtitle' tone='foreground' className='m-0'>
            What we check
          </Heading>
          <ul className='grid gap-x-16 gap-y-5 md:grid-cols-2'>
            {set.cases.map((item) => (
              <li key={item.id}>
                <Text weight='semibold' tone='foreground' className='m-0'>
                  {item.change}
                </Text>
                <Text tone='muted' className='m-0'>
                  {item.note}
                </Text>
              </li>
            ))}
          </ul>
        </div>
      )}
      {runs.length > 0 && (
        <Text tone='muted' className='m-0 max-w-160'>
          {WORDS[set.scoring].rule}
          {repeats && ' When cases were run again, a second total includes those tries.'}
        </Text>
      )}
      {set.limits && (
        <div className='mt-6 flex flex-col gap-4'>
          <Heading level={3} variant='subtitle' tone='foreground' className='m-0'>
            {runs.length > 0 ? 'Before you compare' : 'Good to know'}
          </Heading>
          <div className='grid gap-x-16 gap-y-5 md:grid-cols-2'>
            {set.limits.map((limit) => (
              <Text key={limit} tone='muted' className='m-0'>
                {limit}
              </Text>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}

export function EvalResults({ sets, runs }: { sets: readonly EvalSet[]; runs: readonly EvalRun[] }) {
  // the first set that has something to show
  const first = sets.find((set) => runsOf(set, runs).length > 0) ?? sets[0]
  return (
    <Tabs defaultValue={first?.id}>
      <TabsList variant='text' aria-label='Set of cases'>
        {sets.map((set) => (
          <TabsTrigger key={set.id} value={set.id}>
            {set.name}
          </TabsTrigger>
        ))}
      </TabsList>
      {sets.map((set) => (
        <TabsContent key={set.id} value={set.id} className='min-w-0'>
          <SetResults set={set} sets={sets} runs={runs} />
        </TabsContent>
      ))}
    </Tabs>
  )
}
