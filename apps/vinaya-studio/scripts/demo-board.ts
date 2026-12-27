import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { repoSegment } from '@attalabs/vinaya-log-sdk'
import { createFolderSource, createReader, type OtelRecord } from '@attalabs/vinaya-log-sdk/reader'
import { emptyPicture } from '@harness/workflow/tools/mission-control/picture'
import { reduceRecord, tick } from '@harness/workflow/tools/mission-control/reading'
import { MOCK_PLACES, MOCK_REPOSITORY, type MockRun, mockTimes } from '@vinaya/mission-control'
import { taskView, terminalPage } from '../../../packages/mission-control-reading/src/projection.ts'
import { writeRun } from './demo-log.ts'

/**
 * The demo's board, worked out by the real Log-reading code from a made-up Log. Each run the Mission Control mock plays
 * (`@vinaya/mission-control`'s `MOCK_PLACES`) is written through the Log SDK's own writer, read back, and given record
 * by record to the reducer and the clock the live board uses. What that board would show is kept for every second it
 * changes. Nothing here names a state or words a line.
 *
 * It writes `packages/mission-control/src/demo-board.json`, which the mock engine plays in a browser. Run it again, from
 * this app's folder, whenever the mock's runs or the Log reading change: `bun scripts/demo-board.ts [out]`.
 */

const OUT = process.argv[2] ?? join(import.meta.dir, '../../../packages/mission-control/src/demo-board.json')

/** The moment every run is written from; the file holds times as milliseconds after it. */
const START = Date.UTC(2026, 11, 22, 12, 0, 0)

/** The release the demo's runs ran under. */
const VERSION = '0.50.0'

/** The fields of a view that hold a moment, not a length. */
const MOMENTS = new Set(['startedAt', 'endedAt', 'readyAt', 'prStateSince', 'attentionSince', 'lastSign', 'at'])

/** Every moment of a value as milliseconds after the start. */
function fromStart(value: unknown, key = ''): unknown {
  if (Array.isArray(value)) return value.map((item) => fromStart(item))
  if (value !== null && typeof value === 'object')
    return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, fromStart(item, name)]))
  return typeof value === 'number' && MOMENTS.has(key) ? value - START : value
}

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b)
const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value)

/**
 * What changed from `before` to `after`: an object's changed fields, a list's changed places under `@`, else the new
 * value, an object's under `=`. The mock engine applies it.
 */
function changes(before: unknown, after: unknown): unknown {
  if (isRecord(before) && isRecord(after) && Object.keys(before).every((key) => key in after))
    return Object.fromEntries(
      Object.entries(after)
        .filter(([key, value]) => !(key in before) || !same(before[key], value))
        .map(([key, value]) => [key, key in before ? changes(before[key], value) : value])
    )
  if (Array.isArray(before) && Array.isArray(after) && after.length >= before.length && before.length > 0)
    return {
      '@': Object.fromEntries(
        after.flatMap((value, i) =>
          i >= before.length ? [[i, value]] : same(before[i], value) ? [] : [[i, changes(before[i], value)]]
        )
      )
    }
  // An object that lost a field is given whole, marked so it is not merged into the old one.
  return isRecord(after) ? { '=': after } : after
}

/**
 * The records as they would read from the run's own machine and agents: the writer stamps the machine this script runs
 * on, and one writer for two reviewers stamps the later one's seat on both.
 */
function asRun(records: readonly OtelRecord[], run: MockRun): OtelRecord[] {
  const agents = new Map(
    records.flatMap((record) => {
      const seat = record.attributes['gen_ai.agent.name']
      return record.spanId && typeof seat === 'string' ? [[record.spanId, seat] as const] : []
    })
  )
  const parents = new Map(records.flatMap((r) => (r.spanId && r.parentSpanId ? [[r.spanId, r.parentSpanId]] : [])))
  return records.map((record) => {
    const step = record.name === 'vinaya.step.started' || record.name.startsWith('execute_tool')
    const seat = step ? agents.get(parents.get(record.spanId ?? '') ?? '') : undefined
    return {
      ...record,
      resource: { ...record.resource, 'os.type': run.machine === 'mac' ? 'darwin' : 'linux' },
      attributes: seat ? { ...record.attributes, 'vinaya.seat': seat } : record.attributes
    }
  })
}

const moment = (record: OtelRecord): number => Number(BigInt(record.time) / 1_000_000n)

async function boardOf(run: MockRun) {
  const dir = mkdtempSync(join(tmpdir(), 'vinaya-demo-board-'))
  try {
    // A folder with no settings files, outside the Log folder, for the writer's repository root.
    const repoRoot = join(dir, 'repository')
    mkdirSync(repoRoot, { recursive: true })
    const runId = `demo-${run.task}`
    await writeRun(
      {
        run,
        process: 'vinaya-strict',
        version: VERSION,
        startedAt: START,
        ran: { runnerVersion: '0.1.0', cliVersion: VERSION, flowId: 'vinaya-dev-review-v2' }
      },
      { runId, runtimeDir: dir, repoRoot, until: Number.MAX_SAFE_INTEGER }
    )
    const source = createFolderSource({ folder: join(dir, 'logs', repoSegment(MOCK_REPOSITORY)), runId })
    const read = (await createReader(source).readAll()).records
    const records = asRun(read, run).sort((a, b) => moment(a) - moment(b))

    let picture = emptyPicture()
    let next = 0
    let shown: unknown = {}
    const frames: [second: number, changed: unknown][] = []
    const story: [second: number, entry: unknown][] = []
    const lines: unknown[][] = []
    const told = new Set<string>()
    const end = Math.ceil(mockTimes(run).to)
    for (let second = 0; second <= end; second += 1) {
      const now = START + second * 1_000
      for (let record = records[next]; record && moment(record) <= now; record = records[next]) {
        picture = reduceRecord(picture, { record, position: next, receivedAt: moment(record) })
        next += 1
      }
      picture = tick(picture, now, 'UTC').picture
      const task = picture.tasks[0]
      if (!task) continue
      const { story: entries, timeZone: _, ...view } = taskView(task, 'UTC')
      for (const { id, ...entry } of entries) {
        if (told.has(id)) continue
        told.add(id)
        // A quiet run's line names the clock of its last sign; the mock words it again on its own clock.
        const text = entry.text.replace(/last sign \d\d:\d\d:\d\d UTC$/, 'last sign {sign}')
        story.push([second, fromStart({ ...entry, text })])
      }
      const kept = fromStart(view)
      if (!same(shown, kept)) frames.push([second, changes(shown, kept)])
      shown = kept
      for (const line of terminalPage(task, lines.length, repoRoot).lines) {
        const at = line.at === null ? null : line.at - START
        lines.push([second, at, line.recordName, line.mark, line.seat, line.round, line.words, line.detail])
      }
    }
    return { frames, story, lines }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

const runs: Record<number, Awaited<ReturnType<typeof boardOf>>> = {}
for (const run of MOCK_PLACES.flatMap((place) => place.runs)) runs[run.task] = await boardOf(run)
await Bun.write(OUT, `${JSON.stringify(runs)}\n`)
await Bun.$`bunx biome format --write ${OUT}`.nothrow().quiet()
console.info(`${Object.keys(runs).length} runs read; ${OUT}`)
