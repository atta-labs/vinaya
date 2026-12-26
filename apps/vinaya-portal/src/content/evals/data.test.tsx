import { afterAll, describe, expect, test } from 'bun:test'
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { renderToStaticMarkup } from 'react-dom/server'
import { EvalResults } from '../../app/(site)/evals/_components/EvalResults'
import { type Evals, comparisonOf, pendingOf, standingOf, suiteStanding } from './index'
import { readEvals } from './load'

const temporary: string[] = []
afterAll(() => {
  for (const folder of temporary) rmSync(folder, { recursive: true, force: true })
})

type Data = Record<string, unknown>

/** A copy of the published data with some files added or replaced: what a person or a script would do, and nothing else. */
function folderWith(files: Record<string, unknown>): string {
  const folder = mkdtempSync(join(tmpdir(), 'evals-'))
  temporary.push(folder)
  for (const part of ['suites.json', 'sets', 'runs'])
    cpSync(join(import.meta.dir, part), join(folder, part), { recursive: true })
  for (const [name, data] of Object.entries(files))
    writeFileSync(join(folder, name), typeof data === 'string' ? data : JSON.stringify(data))
  return folder
}

const MODEL = 'Somebody’s Model 9'
const LONG = 'An invented set with a very long name that nobody would ever choose for a tab'

const NEW_SET: Data = {
  id: 'invented',
  name: LONG,
  // before every published set, so that it is the tab that is open
  order: 1,
  suite: 'breaks',
  public: true,
  casesInRepository: true,
  line: 'An invented question.',
  scoring: 'passed',
  limits: ['An invented limit.'],
  groups: { odd: 'An invented heading' },
  cases: [
    { id: 'odd-1', group: 'odd', kind: 'task', change: 'An invented case' },
    { id: 'odd-2', group: 'odd', kind: 'task', change: 'Another invented case' }
  ]
}

const runOf = (id: string, model: string): Data => ({
  id,
  set: 'invented',
  counted: true,
  startedAt: '2027-01-02T00:00:00Z',
  model,
  commit: null,
  outputTokens: 1234,
  cases: { 'odd-1': { tries: 3, passed: 2, unfinished: 0 }, 'odd-2': { tries: 1, passed: 1, unfinished: 0 } }
})

const show = ({ sets, runs }: Evals) => renderToStaticMarkup(<EvalResults sets={sets} runs={runs} />)

describe('the published files', () => {
  test('are all valid, and each set shows on the page', () => {
    const evals = readEvals(import.meta.dir)
    expect(evals.runs.length).toBeGreaterThan(0)
    const page = show(evals)
    for (const set of evals.sets) expect(page).toContain(set.name)
  })
})

describe('new files, and no other edit', () => {
  const published = readEvals(import.meta.dir)
  /** A counted run of a published set, every case of it right. */
  const publishedRun = (setId: string, id: string, model: string): Data => {
    const { cases } = published.sets.find((set) => set.id === setId)!
    return {
      ...runOf(id, model),
      set: setId,
      cases: Object.fromEntries(cases.map((item) => [item.id, { tries: 1, passed: 1, unfinished: 0 }]))
    }
  }
  /** One published set as the only tab, as a reader sees it. */
  const tab = (setId: string, { sets, runs }: Evals) =>
    show({ suites: [], sets: sets.filter(({ id }) => id === setId), runs }).replace(/<[^>]*>/g, ' ')

  test('no published set waits or is still to come once it has the runs it names', () => {
    const open = published.sets.filter((set) => standingOf(set, []).state === 'waiting' || set.pending)
    for (const set of open) {
      const models = set.pending?.map(({ model }) => model) ?? [MODEL]
      const files = models.map((model, index) => [
        `runs/made-up-${index}.json`,
        publishedRun(set.id, `made-up-${index}`, model)
      ])
      const after = readEvals(folderWith(Object.fromEntries(files)))
      const words = [set.waiting?.name, set.waiting?.line, 'Up next', 'Running now'].filter(
        (word) => word !== undefined
      )
      for (const word of words) expect(tab(set.id, after)).not.toContain(word)
      expect(suiteStanding(after.suites.find(({ id }) => id === set.suite)!, after).name).toBe('Has results')
    }
  })

  test('a sentence counts the cases there are', () => {
    const line = '{Cases} cases: {bugs} bugs and {clean} good changes.'
    const set = (extra: Data[]) => ({
      ...NEW_SET,
      line,
      limits: [line],
      cases: [...(NEW_SET.cases as Data[]), ...extra]
    })
    const lineWith = (extra: Data[]) => readEvals(folderWith({ 'sets/invented.json': set(extra) })).sets[0]!
    expect(lineWith([]).line).toBe('Two cases: two bugs and no good changes.')
    const more = Array.from({ length: 21 }, (_, index) => ({
      id: `c-${index}`,
      group: 'odd',
      kind: 'clean',
      change: 'Fine'
    }))
    expect(lineWith(more).line).toBe('Twenty-three cases: two bugs and twenty-one good changes.')
    expect(lineWith(more).limits).toEqual([lineWith(more).line])
  })

  test('a new set, heading, model and run appear', () => {
    const evals = readEvals(folderWith({ 'sets/invented.json': NEW_SET, 'runs/new-run.json': runOf('new-run', MODEL) }))
    const page = show(evals)
    for (const words of [LONG, 'An invented heading', 'An invented case', MODEL, 'An invented limit.'])
      expect(page).toContain(words)
    const suite = evals.suites.find(({ id }) => id === 'breaks')!
    expect(suiteStanding(suite, evals).state).toBe('results')
  })

  test('ten models stand side by side', () => {
    const models = Array.from({ length: 10 }, (_, index) => `Model number ${index + 1}`)
    const runs = Object.fromEntries(models.map((model, index) => [`runs/m-${index}.json`, runOf(`m-${index}`, model)]))
    const page = show(readEvals(folderWith({ 'sets/invented.json': NEW_SET, ...runs })))
    for (const model of models) expect(page).toContain(model)
  })

  test('a set without a run is planned, or says what it waits for', () => {
    const planned = readEvals(folderWith({ 'sets/invented.json': NEW_SET }))
    expect(standingOf(planned.sets[0]!, planned.runs).name).toBe('Planned')
    const waiting = readEvals(
      folderWith({ 'sets/invented.json': { ...NEW_SET, waiting: { name: 'Waiting for a key', line: 'Soon.' } } })
    )
    expect(suiteStanding(waiting.suites.find(({ id }) => id === 'breaks')!, waiting).name).toBe('Waiting for a key')
  })

  test('a run takes its model off the list of what is to come', () => {
    const set = { ...NEW_SET, pending: [{ state: 'queued', model: MODEL }] }
    const before = readEvals(folderWith({ 'sets/invented.json': set }))
    expect(pendingOf(before.sets[0]!, before.runs)).toHaveLength(1)
    const after = readEvals(folderWith({ 'sets/invented.json': set, 'runs/new-run.json': runOf('new-run', MODEL) }))
    expect(pendingOf(after.sets[0]!, after.runs)).toHaveLength(0)
  })

  test('two sets side by side are counted again when a run arrives', () => {
    const other = {
      ...NEW_SET,
      id: 'other',
      compare: { set: 'invented', name: 'One', other: 'Two', line: 'Side by side.' }
    }
    const files = {
      'sets/invented.json': NEW_SET,
      'sets/other.json': other,
      'runs/a.json': runOf('a', MODEL),
      'runs/b.json': { ...runOf('b', MODEL), set: 'other', cases: { 'odd-1': { tries: 1, passed: 0, unfinished: 0 } } }
    }
    const rowsOf = (extra: Record<string, unknown>) => {
      const evals = readEvals(folderWith({ ...files, ...extra }))
      const set = evals.sets.find(({ id }) => id === 'other')!
      return comparisonOf(set, evals).map(({ score, other }) => [score.right, score.tries, other.right, other.tries])
    }
    // only the case that both have run
    expect(rowsOf({})).toEqual([[0, 1, 2, 3]])
    const again = {
      ...runOf('c', MODEL),
      set: 'other',
      repeats: true,
      cases: { 'odd-1': { tries: 1, passed: 1, unfinished: 0 } }
    }
    expect(rowsOf({ 'runs/c.json': again })).toEqual([
      [0, 1, 2, 3],
      [1, 2, 2, 3]
    ])
  })
})

describe('a wrong file stops the build, with its name and the reason', () => {
  const good = runOf('new-run', MODEL)
  const wrongRuns: readonly (readonly [string, unknown, string])[] = [
    ['an unknown field', { ...good, answer: 'line 12' }, 'does not know: answer'],
    ['a run that is not counted', { ...good, counted: false }, '"counted": true'],
    ['a run without the mark', { ...good, counted: undefined }, '"counted": true'],
    ['an unknown set', { ...good, set: 'nowhere' }, 'set that does not exist: nowhere'],
    [
      'an unknown case',
      { ...good, cases: { 'odd-9': { tries: 1, passed: 1, unfinished: 0 } } },
      'not in invented: odd-9'
    ],
    [
      'more right than tries',
      { ...good, cases: { 'odd-1': { tries: 1, passed: 2, unfinished: 0 } } },
      'more in "passed"'
    ],
    [
      'a figure of another scoring',
      { ...good, cases: { 'odd-1': { tries: 1, passed: 1, named: 1, unfinished: 0 } } },
      'does not know: named'
    ],
    ['a case without a try', { ...good, cases: { 'odd-1': { tries: 0, passed: 0, unfinished: 0 } } }, 'no try at all'],
    ['a machine’s path', { ...good, commitNote: 'see /Users/someone/notes' }, 'private words in "commitNote"'],
    ['a name that is not its id', { ...good, id: 'other' }, 'name the file other.json'],
    ['half a file', '{"id": "new-run",', 'cannot be read']
  ]
  test.each(wrongRuns)('%s', (_, run, reason) => {
    const folder = folderWith({ 'sets/invented.json': NEW_SET, 'runs/new-run.json': run })
    expect(() => readEvals(folder)).toThrow(reason)
    expect(() => readEvals(folder)).toThrow('runs/new-run.json')
  })

  const wrongSets: readonly (readonly [string, Data, string])[] = [
    ['a set that is not marked public', { public: undefined }, '"public": true'],
    ['a count of something unknown', { line: '{Tries} tries.' }, 'counts something unknown: {Tries}'],
    ['a heading without a name', { groups: { other: 'Other' } }, 'no name in "groups" for "odd"'],
    ['a suite that does not exist', { suite: 'nowhere' }, 'suite that does not exist: nowhere'],
    [
      'cases of a set that has none',
      { groups: undefined, cases: undefined, sameCasesAs: 'extra-question' },
      'which has none'
    ]
  ]
  test.each(wrongSets)('%s', (_, change, reason) => {
    expect(() => readEvals(folderWith({ 'sets/invented.json': { ...NEW_SET, ...change } }))).toThrow(reason)
  })

  test('the file that is right is really right', () => {
    const file = JSON.parse(readFileSync(join(import.meta.dir, 'sets', 'basics.json'), 'utf8'))
    expect(() => readEvals(folderWith({ 'sets/basics.json': file }))).not.toThrow()
  })
})
