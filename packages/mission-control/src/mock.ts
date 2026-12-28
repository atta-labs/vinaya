import recorded from './demo-board.json'
import { MOCK_LOOP, MOCK_PLACES, type MockPlace, type MockRun, mockTimes } from './mock-runs'
import { STORY_PER_TASK_MAX, type StoryEntryView, type TaskView, type TerminalLineView } from './protocol'
import type { MissionControlState, RepositoryState, TerminalFetch } from './state'

/**
 * The mock engine: a made-up Mission Control picture that plays by itself, for a demo or a landing page. It is a pure
 * function of the clock: every page that asks at the same moment draws the same board. The board's places (`MOCK_PLACES`
 * in `mock-runs.ts`) each replay their runs on a loop of one length, started at different points, so something on the
 * board always moves and it never starts over as a whole.
 *
 * What a task shows at each moment of its run is not written here: `demo-board.json` holds what the live board's own
 * Log reading made of the run's Log, second by second (the Brain's `scripts/demo-board.ts` writes it). This only plays it.
 */

/** The repository the mock tasks belong to. */
export const MOCK_REPOSITORY = 'atta-labs/vinaya'

/** The pull request a run opens: a number of its own, never a task's. */
export const mockPullRequest = (run: MockRun): number => run.task + 412

/** A task's view without its story, as recorded; every moment in it is in milliseconds after the run's start. */
type View = Omit<TaskView, 'story' | 'timeZone'>

type Line = [
  second: number,
  at: number,
  recordName: string,
  mark: TerminalLineView['mark'],
  seat: string,
  round: number | null,
  words: string,
  detail: string | null
]

/** One run as recorded: what changed at which second, its story's entries and its terminal lines, oldest first. */
type Recorded = {
  frames: [second: number, changed: unknown][]
  story: [second: number, entry: Omit<StoryEntryView, 'id'>][]
  lines: Line[]
}

const RECORDED = recorded as unknown as Record<string, Recorded>

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value)

/** `before` with one recorded change: a whole object under `=`, a list's places under `@`, an object's changed fields. */
function changed(before: unknown, change: unknown): unknown {
  if (!isRecord(change)) return change
  if ('=' in change) return change['=']
  if (Array.isArray(before) && isRecord(change['@'])) {
    const list = [...before]
    for (const [i, each] of Object.entries(change['@'])) list[Number(i)] = changed(before[Number(i)], each)
    return list
  }
  if (!isRecord(before)) return change
  const after = { ...before }
  for (const [key, each] of Object.entries(change)) after[key] = key in before ? changed(before[key], each) : each
  return after
}

const played = new Map<number, { second: number; view: View }[]>()

/** Every view a run has had, built once. */
function viewsOf(task: number): { second: number; view: View }[] {
  let views = played.get(task)
  if (!views) {
    let view: unknown = {}
    views = (RECORDED[task]?.frames ?? []).map(([second, change]) => {
      view = changed(view, change)
      return { second, view: view as View }
    })
    played.set(task, views)
  }
  return views
}

const MOMENTS = new Set(['startedAt', 'endedAt', 'readyAt', 'prStateSince', 'attentionSince', 'lastSign', 'at'])

/** A recorded value on the clock of a run that began at `from`. */
function since<Value>(value: Value, from: number, key = ''): Value {
  if (Array.isArray(value)) return value.map((item) => since(item, from)) as Value
  if (isRecord(value))
    return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, since(item, from, name)])) as Value
  return typeof value === 'number' && MOMENTS.has(key) ? (Math.round(from + value) as Value) : value
}

/** The board's places with the moment of the loop each of their runs starts at. */
const PLACES = MOCK_PLACES.map((place: MockPlace) => {
  let at = 0
  const runs = place.runs.map((run, i) => {
    const times = mockTimes(run)
    const skipped = i === 0 && place.before ? (times.rounds[place.before]?.from ?? 0) : 0
    const from = at - skipped
    at = from + times.to
    return { run, from, shows: from + skipped }
  })
  return { offset: place.offset, runs }
})

/** The last item, of items in order, that `began`. */
function newest<Item>(items: readonly Item[], began: (item: Item) => boolean): Item | undefined {
  let found: Item | undefined
  for (const item of items) {
    if (!began(item)) break
    found = item
  }
  return found
}

type Playhead = { run: MockRun; cycle: number; startedAt: number; seconds: number }

/** The run a place shows at `now`: which loop it is in, when that run began, and how far into it the moment falls. */
function playhead({ offset, runs }: (typeof PLACES)[number], now: number): Playhead {
  const loopMs = MOCK_LOOP * 1_000
  const cycle = Math.floor((now + offset * 1_000) / loopMs)
  const loopStart = cycle * loopMs - offset * 1_000
  const inLoop = (now - loopStart) / 1_000
  const shown = newest(runs, (run) => run.shows <= inLoop) ?? (runs[0] as (typeof runs)[number])
  const startedAt = Math.round(loopStart + shown.from * 1_000)
  return { run: shown.run, cycle, startedAt, seconds: (now - startedAt) / 1_000 }
}

/** A stable 24-hex id for a story entry, as the protocol asks. */
function storyId(task: number, cycle: number, index: number): string {
  return [task, cycle, index].map((n) => (n >>> 0).toString(16).padStart(8, '0')).join('')
}

const clock = (at: number): string => new Date(at).toISOString().slice(11, 19)

/** A quiet run's line names the clock of its last sign, five minutes before the line. */
function worded(text: string, at: number | null): string {
  return at === null ? text : text.replace('{sign}', `${clock(at - 5 * 60_000)} UTC`)
}

/** One task as its run has played it: the view of that moment and the story told by then, on the page's clock. */
function taskAt({ run, cycle, startedAt, seconds }: Playhead): TaskView {
  const view = newest(viewsOf(run.task), (each) => each.second <= seconds) ?? viewsOf(run.task)[0]
  if (!view) throw new Error(`no recorded board for task ${run.task}`)
  const story = (RECORDED[run.task]?.story ?? [])
    .filter(([second]) => second <= seconds)
    .map(([, entry]) => since(entry, startedAt))
    .sort((a, b) => (a.at ?? 0) - (b.at ?? 0))
    .slice(-STORY_PER_TASK_MAX)
    .map((entry, index) => ({ ...entry, id: storyId(run.task, cycle, index), text: worded(entry.text, entry.at) }))
  return { ...since(view.view, startedAt), story }
}

/** How many moments of each place's runs are kept, for the few pictures of one page that stand a little apart. */
const KEPT = 4
const kept = new Map<(typeof PLACES)[number], Map<string, TaskView>>()

/**
 * One task as its run has played it by `now`. Between two recorded changes nothing on a task changes, so the same
 * object is given again and a board draws only the rows that moved. Still a pure function of the clock: the moment
 * names the task.
 */
function mockTask(place: (typeof PLACES)[number], now: number): TaskView {
  const head = playhead(place, now)
  const began = (items: readonly (readonly [number, ...unknown[]])[]) =>
    items.filter(([second]) => second <= head.seconds).length
  const run = RECORDED[head.run.task]
  const key = `${head.run.task}:${head.cycle}:${began(run?.frames ?? [])}:${began(run?.story ?? [])}`
  const tasks = kept.get(place) ?? new Map<string, TaskView>()
  kept.set(place, tasks)
  const task = tasks.get(key) ?? taskAt(head)
  // the newest used stays last, the oldest goes first
  tasks.delete(key)
  tasks.set(key, task)
  if (tasks.size > KEPT) tasks.delete(tasks.keys().next().value as string)
  return task
}

/** The whole mock picture at `now`: one repository, one task in each place, every one at its own point in its loop. */
export function mockMissionControl(now: number): MissionControlState {
  const tasks: Record<number, TaskView> = {}
  for (const place of PLACES) {
    const task = mockTask(place, now)
    tasks[task.task] = task
  }
  const repository: RepositoryState = {
    id: 'mock',
    remote: MOCK_REPOSITORY,
    status: { live: true, connection: 'live', reason: null },
    coverage: { complete: true, limits: [] },
    tasks
  }
  return { phase: 'open', generation: 1, repositories: { [repository.id]: repository }, lastUpdateAt: now, attempts: 0 }
}

/**
 * The terminal lines a task's run has written by `now`, oldest first and numbered so a new loop's lines follow the last
 * loop's. A task that shares its place with another writes none while the other one runs.
 */
export function mockTerminalLines(task: number, now: number): TerminalLineView[] {
  const place = PLACES.find(({ runs }) => runs.some(({ run }) => run.task === task))
  if (!place) return []
  const { run, cycle, startedAt, seconds } = playhead(place, now)
  if (run.task !== task) return []
  return (RECORDED[task]?.lines ?? [])
    .filter(([second]) => second <= seconds)
    .map(([, at, recordName, mark, seat, round, words, detail], index) => ({
      n: cycle * 1_000 + index + 1,
      position: index,
      at: Math.round(startedAt + at),
      recordName,
      mark,
      seat,
      round,
      words,
      detail
    }))
}

/** A terminal reader for one mock task, on the page's clock: the lines after the cursor, oldest first. */
export function mockTerminal(_repository: string, task: number, clock: () => number = Date.now): TerminalFetch {
  return async (after) => {
    const lines = mockTerminalLines(task, clock()).filter((line) => line.n > after)
    const next = lines.at(-1)?.n ?? after
    return { lines, next, more: false, leftOut: 0 }
  }
}
