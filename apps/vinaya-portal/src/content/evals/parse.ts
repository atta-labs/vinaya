import type { EvalCase, EvalPending, EvalRun, EvalScoring, EvalSet, EvalSuite, EvalTally, Evals } from './index'

/**
 * Turns the data files into what the page shows, or throws with the file and the reason. A field it does not know is
 * refused, so nothing beyond the fields listed here can reach the page, and a figure that cannot be right is never shown.
 */

/** A data file: its name, for the message, and its parsed JSON. */
export interface EvalFile {
  name: string
  data: unknown
}

export interface EvalFiles {
  suites: EvalFile
  sets: readonly EvalFile[]
  runs: readonly EvalFile[]
}

type Fields = Record<string, unknown>

/** A run names a set or a case that is not here: wrong in the repository, but only newer than the site in the public file. */
class UnknownHere extends Error {}

/** Words that only a private file or a machine's own path would hold. */
const PRIVATE = /held[- ]?out|\/Users\/|\/home\/|\/private\/|\/tmp\//i
const ID = /^[a-z0-9][a-z0-9-]*$/

/** Reads one object's fields, and refuses what is left over. */
class Reader {
  private readonly fields: Fields
  private readonly left: Set<string>

  constructor(
    private readonly at: string,
    data: unknown
  ) {
    if (typeof data !== 'object' || data === null || Array.isArray(data)) this.fail('is not an object')
    this.fields = data as Fields
    this.left = new Set(Object.keys(this.fields))
  }

  fail(reason: string): never {
    throw new Error(`Eval data: ${this.at} ${reason}`)
  }

  has(key: string) {
    return this.fields[key] !== undefined
  }

  raw(key: string): unknown {
    this.left.delete(key)
    return this.fields[key]
  }

  text(key: string): string {
    const value = this.raw(key)
    if (typeof value !== 'string' || value.trim() === '') return this.fail(`needs a text in "${key}"`)
    if (PRIVATE.test(value)) return this.fail(`has private words in "${key}"`)
    return value
  }

  id(key: string): string {
    const value = this.text(key)
    return ID.test(value) ? value : this.fail(`has a "${key}" that is not made of a-z, 0-9 and -`)
  }

  date(key: string): string {
    const value = this.text(key)
    if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d.*(Z|[+-]\d\d:\d\d)$/.test(value) || Number.isNaN(Date.parse(value)))
      return this.fail(`needs a date with time and time zone in "${key}"`)
    return value
  }

  count(key: string): number {
    const value = this.raw(key)
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0)
      return this.fail(`needs a whole number, 0 or more, in "${key}"`)
    return value
  }

  flag(key: string): boolean {
    const value = this.raw(key)
    return typeof value === 'boolean' ? value : this.fail(`needs true or false in "${key}"`)
  }

  oneOf<T extends string>(key: string, options: readonly T[]): T {
    const value = this.raw(key)
    return options.find((option) => option === value) ?? this.fail(`needs one of ${options.join(', ')} in "${key}"`)
  }

  list<T>(key: string, read: (item: unknown, at: string) => T): T[] {
    const value = this.raw(key)
    if (!Array.isArray(value)) return this.fail(`needs a list in "${key}"`)
    return value.map((item, index) => read(item, `${this.at}, ${key} ${index + 1},`))
  }

  optional<T>(key: string, read: () => T): T | undefined {
    return this.has(key) ? read() : undefined
  }

  /** Call when every known field was read. */
  done() {
    if (this.left.size > 0) this.fail(`has a field the page does not know: ${[...this.left].join(', ')}`)
  }
}

/** Without the fields that are absent, so that a file and what is read from it stay alike. */
function present<T extends object>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, field]) => field !== undefined)) as T
}

function textItem(item: unknown, at: string): string {
  return new Reader(at, { text: item }).text('text')
}

function read<T extends object>(at: string, data: unknown, fields: (from: Reader) => T): T {
  const from = new Reader(at, data)
  const value = present(fields(from))
  from.done()
  return value
}

const suiteFrom = (data: unknown, at: string): EvalSuite =>
  read(at, data, (from) => ({
    id: from.id('id'),
    title: from.text('title'),
    line: from.text('line'),
    tests: from.text('tests')
  }))

const caseFrom = (data: unknown, at: string): EvalCase =>
  read(at, data, (from) => ({
    id: from.id('id'),
    group: from.text('group'),
    kind: from.oneOf('kind', ['planted', 'real', 'clean', 'task']),
    change: from.text('change'),
    bug: from.optional('bug', () => from.text('bug')),
    pullRequest: from.optional('pullRequest', () => from.count('pullRequest')),
    fix: from.optional('fix', () => from.text('fix')),
    note: from.optional('note', () => from.text('note')),
    flag: from.optional('flag', () => from.text('flag'))
  }))

const pendingFrom = (data: unknown, at: string): EvalPending =>
  read(at, data, (from) => ({ state: from.oneOf('state', ['running', 'queued']), model: from.text('model') }))

const waitingFrom = (data: unknown, at: string) =>
  read(at, data, (from) => ({ name: from.text('name'), line: from.text('line') }))

const compareFrom = (data: unknown, at: string): NonNullable<EvalSet['compare']> =>
  read(at, data, (from) => ({
    set: from.id('set'),
    name: from.text('name'),
    other: from.text('other'),
    line: from.text('line')
  }))

/** A set as its file has it: with its own cases, or with the name of the set that has them. */
function setFrom({ name, data }: EvalFile): EvalSet {
  return read(name, data, (from) => {
    if (from.raw('public') !== true) from.fail('is not marked "public": true')
    const set = {
      id: from.id('id'),
      name: from.text('name'),
      order: from.count('order'),
      suite: from.id('suite'),
      casesInRepository: from.flag('casesInRepository'),
      line: from.text('line'),
      scoring: from.oneOf<EvalScoring>('scoring', ['named', 'blocked', 'passed']),
      waiting: from.optional('waiting', () => waitingFrom(from.raw('waiting'), `${name}, waiting,`)),
      pending: from.optional('pending', () => from.list('pending', pendingFrom)),
      compare: from.optional('compare', () => compareFrom(from.raw('compare'), `${name}, compare,`)),
      limits: from.optional('limits', () => from.list('limits', textItem)),
      sameCasesAs: from.optional('sameCasesAs', () => from.id('sameCasesAs'))
    }
    if (set.sameCasesAs) {
      if (from.has('cases') || from.has('groups')) from.fail('has both "sameCasesAs" and cases or groups of its own')
      return { ...set, groups: {}, cases: [] }
    }
    const groups = new Reader(`${name}, groups,`, from.raw('groups'))
    const names = Object.fromEntries(
      Object.keys(from.raw('groups') as object).map((group) => [group, groups.text(group)])
    )
    const cases = from.list('cases', caseFrom)
    if (cases.length === 0) from.fail('has no cases')
    for (const item of cases)
      if (!Object.hasOwn(names, item.group))
        from.fail(`has no name in "groups" for "${item.group}", used by ${item.id}`)
    unique(`${name} has the case`, cases)
    return { ...set, groups: names, cases }
  })
}

function unique(what: string, items: readonly { id: string }[]) {
  const seen = new Set<string>()
  for (const { id } of items) {
    if (seen.has(id)) throw new Error(`Eval data: ${what} ${id} twice`)
    seen.add(id)
  }
}

/** One case's figures: exactly those its set and its kind carry, none higher than its tries. */
function tallyFrom(data: unknown, at: string, set: EvalSet, item: EvalCase): EvalTally {
  return read(at, data, (from) => {
    const tries = from.count('tries')
    const right = (key: string) => {
      const figure = from.count(key)
      return figure <= tries ? figure : from.fail(`has more in "${key}" (${figure}) than tries (${tries})`)
    }
    const clean = item.kind === 'clean'
    const passed = set.scoring === 'passed'
    const tally: EvalTally = {
      tries,
      unfinished: from.count('unfinished'),
      outOfTime: from.optional('outOfTime', () => from.count('outOfTime')),
      cutOff: from.optional('cutOff', () => from.count('cutOff')),
      notShown: from.optional('notShown', () => from.count('notShown')),
      passed: passed ? right('passed') : undefined,
      falseAlarms: clean && !passed ? right('falseAlarms') : undefined,
      blocked: !clean && !passed ? right('blocked') : undefined,
      named: !clean && set.scoring === 'named' ? right('named') : undefined
    }
    if (tries + tally.unfinished + (tally.outOfTime ?? 0) + (tally.cutOff ?? 0) + (tally.notShown ?? 0) === 0)
      from.fail('has no try at all')
    return tally
  })
}

function unknown(at: string, reason: string): never {
  throw new UnknownHere(`Eval data: ${at} ${reason}`)
}

function runFrom({ name, data }: EvalFile, sets: readonly EvalSet[]): EvalRun {
  return read(name, data, (from) => {
    if (from.raw('counted') !== true) from.fail('is not marked "counted": true')
    const setId = from.id('set')
    const set =
      sets.find((candidate) => candidate.id === setId) ?? unknown(name, `names a set that does not exist: ${setId}`)
    const commit = from.raw('commit')
    if (commit !== null && !(typeof commit === 'string' && /^[0-9a-f]{40}$/.test(commit)))
      from.fail('needs a full commit, or null, in "commit"')
    const cases = from.raw('cases')
    if (typeof cases !== 'object' || cases === null || Object.keys(cases).length === 0) from.fail('has no cases')
    return {
      id: from.id('id'),
      set: setId,
      startedAt: from.date('startedAt'),
      model: from.text('model'),
      commit: commit as string | null,
      commitNote: from.optional('commitNote', () => from.text('commitNote')),
      repeats: from.optional('repeats', () => from.flag('repeats')),
      raw: from.optional('raw', () => from.oneOf('raw', ['kept', 'partly', 'gone'])),
      outputTokens: from.raw('outputTokens') === null ? null : from.count('outputTokens'),
      cases: Object.fromEntries(
        Object.entries(cases as Fields).map(([id, tally]) => {
          const item =
            set.cases.find((candidate) => candidate.id === id) ??
            unknown(name, `has a case that is not in ${setId}: ${id}`)
          return [id, tallyFrom(tally, `${name}, case ${id},`, set, item)]
        })
      )
    }
  })
}

/** A file is found by its name, so the name is the id. */
function named<T extends { id: string }>({ name }: EvalFile, value: T): T {
  if (name.replace(/^.*\//, '') !== `${value.id}.json`)
    throw new Error(`Eval data: ${name} holds the id ${value.id}; name the file ${value.id}.json`)
  return value
}

export function parseEvals(files: EvalFiles): Evals {
  const suites = new Reader(files.suites.name, { suites: files.suites.data }).list('suites', suiteFrom)
  unique(`${files.suites.name} has`, suites)

  const own = files.sets.map((file) => named(file, setFrom(file)))
  unique('there is a set', own)
  const sets = own
    .map((set): EvalSet => {
      if (!suites.some((suite) => suite.id === set.suite))
        throw new Error(`Eval data: the set ${set.id} names a suite that does not exist: ${set.suite}`)
      if (set.compare && !own.some((other) => other.id === set.compare?.set))
        throw new Error(`Eval data: the set ${set.id} is compared with a set that does not exist: ${set.compare.set}`)
      if (!set.sameCasesAs) return counted(set)
      const source = own.find((other) => other.id === set.sameCasesAs && !other.sameCasesAs)
      if (!source)
        throw new Error(`Eval data: the set ${set.id} takes its cases from ${set.sameCasesAs}, which has none`)
      return counted({ ...set, groups: source.groups, cases: source.cases })
    })
    .toSorted((a, b) => a.order - b.order || a.id.localeCompare(b.id))

  const runs = files.runs.map((file) => named(file, runFrom(file, sets)))
  unique('there is a run', runs)
  return { suites, sets, runs }
}

const UP_TO_TWENTY = [
  'no',
  'one',
  'two',
  'three',
  'four',
  'five',
  'six',
  'seven',
  'eight',
  'nine',
  'ten',
  'eleven',
  'twelve',
  'thirteen',
  'fourteen',
  'fifteen',
  'sixteen',
  'seventeen',
  'eighteen',
  'nineteen',
  'twenty'
]
const TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety']

/** A count as a word, up to ninety-nine. */
function inWords(count: number): string {
  if (count > 99) return String(count)
  if (count <= 20) return UP_TO_TWENTY[count]!
  return `${TENS[Math.floor(count / 10)]}${count % 10 ? `-${UP_TO_TWENTY[count % 10]}` : ''}`
}

/** A set's own sentences with its counts filled in: `{cases}`, `{bugs}` or `{clean}`, with a capital where it has one. */
function counted(set: EvalSet): EvalSet {
  const clean = set.cases.filter((item) => item.kind === 'clean').length
  const counts: Record<string, number> = { cases: set.cases.length, bugs: set.cases.length - clean, clean }
  const fill = (text: string) =>
    text.replace(/\{(\w+)\}/g, (_, key: string) => {
      const count = counts[key.toLowerCase()]
      if (count === undefined) throw new Error(`Eval data: sets/${set.id}.json counts something unknown: {${key}}`)
      const word = inWords(count)
      return /^[A-Z]/.test(key) ? word.charAt(0).toUpperCase() + word.slice(1) : word
    })
  return present({ ...set, line: fill(set.line), limits: set.limits?.map(fill) })
}

/** A run taken off the page: its id cannot come back. */
export interface RemovedRun {
  id: string
  at: string
  reason: string
}

/** What the public file holds: the runs that ended since, and the ones taken back. */
export interface LiveResults {
  /** When the file last changed. */
  changedAt: string
  runs: readonly EvalRun[]
  removed: readonly RemovedRun[]
}

/** The only free text of a run nobody reads first is its model, so that is held to a plain name. */
const MODEL = /^[A-Za-z0-9][A-Za-z0-9 .()-]{0,59}$/

/** One run as it may be published without anybody reading it first. */
export function parseLiveRun(data: unknown, at: string, sets: readonly EvalSet[]): EvalRun {
  const run = runFrom({ name: at, data }, sets)
  if (run.commitNote !== undefined) throw new Error(`Eval data: ${at} has a commitNote, which an automatic run may not`)
  if (!MODEL.test(run.model)) throw new Error(`Eval data: ${at} has a model that is not a plain name`)
  return run
}

/**
 * The public file, whole or not at all. With `leaveOut`, a run of a set or a case that is not here is given to it and
 * left out, and the others stay: the site may be older than the run. Without it, that run refuses the file too, so a
 * script that writes the file back never loses one.
 */
export function parseLive(
  data: unknown,
  name: string,
  sets: readonly EvalSet[],
  leaveOut?: (reason: string) => void
): LiveResults {
  const known = (run: unknown, at: string): EvalRun[] => {
    try {
      return [parseLiveRun(run, at, sets)]
    } catch (error) {
      if (!leaveOut || !(error instanceof UnknownHere)) throw error
      leaveOut(error.message)
      return []
    }
  }
  const live = read(name, data, (from) => ({
    changedAt: from.date('changedAt'),
    runs: from.list('runs', known).flat(),
    removed: from.list('removed', (item, at) =>
      read(at, item, (gone) => ({ id: gone.id('id'), at: gone.date('at'), reason: gone.text('reason') }))
    )
  }))
  unique(`${name} has the run`, live.runs)
  unique(`${name} takes back`, live.removed)
  const back = live.runs.find((run) => live.removed.some(({ id }) => id === run.id))
  if (back) throw new Error(`Eval data: ${name} both has and takes back the run ${back.id}`)
  return live
}

const sorted = (value: unknown): unknown =>
  typeof value === 'object' && value !== null
    ? Object.fromEntries(
        Object.entries(value)
          .toSorted(([a], [b]) => a.localeCompare(b))
          .map(([key, field]) => [key, sorted(field)])
      )
    : value

/** Whether two runs say the same, in whatever order their fields are. */
export const sameRun = (a: EvalRun, b: EvalRun) => JSON.stringify(sorted(a)) === JSON.stringify(sorted(b))

/** The runs of the repository with the public file's, without those taken back. */
export function withLive(evals: Evals, live: LiveResults): Evals {
  const known = new Map(evals.runs.map((run) => [run.id, run]))
  for (const run of live.runs) {
    const mine = known.get(run.id)
    if (mine && !sameRun(mine, run)) throw new Error(`Eval data: the run ${run.id} has other figures in the repository`)
    known.set(run.id, run)
  }
  for (const { id } of live.removed) known.delete(id)
  return { ...evals, runs: [...known.values()] }
}
