import { afterAll, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { connect, type LogHandle } from '@attalabs/vinaya-log-sdk'
import type { TaskPicture } from '@harness/workflow/tools/mission-control/picture'
import {
  createPictureService,
  createServerFeed,
  openingPosition,
  type ServerFeedOptions,
  type StudioRepository,
  terminalPage
} from './index'

/* A repository's records route read with no file system and no timers, as a server of short-lived requests reads it.
   Every record is written by the Log SDK's own writer. */

const scratch = mkdtempSync(join(tmpdir(), 'mission-control-reading-'))
afterAll(() => rmSync(scratch, { recursive: true, force: true }))

const HOUR = 60 * 60_000
let runs = 0

/** One task's run as the documents a records route stores, in the order they were written. */
async function runOf(task: number, write: (log: LogHandle) => void = () => {}): Promise<string[]> {
  runs += 1
  const root = join(scratch, `run-${runs}`)
  mkdirSync(join(root, 'repo'), { recursive: true })
  const log = connect({
    runId: `run-${task}-${runs}`,
    repository: 'acme/widgets',
    repoRoot: join(root, 'repo'),
    runtimeDir: join(root, 'runtime'),
    destination: { folder: join(root, 'logs') },
    workRef: String(task)
  })
  log.run.started({
    process: 'vinaya-strict',
    roundLimit: 5,
    work: { title: `Task ${task}` },
    seats: [{ seat: 'developer', model: 'opus' }, { seat: 'code-reviewer' }]
  })
  log.round.started({ number: 1 })
  write(log)
  await log.shutdown()
  const folder = join(root, 'logs', 'acme-widgets')
  return readdirSync(folder)
    .sort()
    .filter((file) => file.endsWith('.jsonl'))
    .flatMap((file) => readFileSync(join(folder, file), 'utf8').split('\n'))
    .filter((line) => line.trim() !== '')
    .sort((a, b) => sequenceOf(a) - sequenceOf(b))
}

/** A document's place among its writer's records: a run's log and trace files arrive interleaved, not one after the other. */
function sequenceOf(document: string): number {
  return Number(/"vinaya\.seq","value":\{"intValue":"?(\d+)/.exec(document)?.[1])
}

/** A records route over `documents`: the route's own answer shape, a record's position its place in the list. */
function recordsRoute(documents: string[]) {
  const asked: number[] = []
  const fetchImpl: ServerFeedOptions['fetchImpl'] = async (url) => {
    const query = new URL(url).searchParams
    const after = Number(query.get('after'))
    asked.push(after)
    const page = documents.slice(after, after + Number(query.get('limit')))
    const headers: Record<string, string> = {
      'vinaya-log-next-after': String(after + page.length),
      'vinaya-log-last-seq': String(documents.length)
    }
    return {
      ok: true,
      status: 200,
      headers: { get: (name) => headers[name] ?? null },
      text: async () => page.map((record) => `{"record":${record}}\n`).join('')
    }
  }
  return { asked, fetchImpl }
}

const URL_OF_LOG = 'https://log.example/v1/repos/acme/widgets/otlp'
const REPOSITORY: StudioRepository = {
  root: 'acme/widgets',
  remote: { owner: 'acme', repo: 'widgets' },
  source: { ok: true, spec: { kind: 'server', url: URL_OF_LOG, readHeaders: {} } }
}

/** A service with no timers of its own, over a records route. */
function serviceOver(
  documents: string[],
  options: { stretch?: number; align?: number; keepLeft?: number; clock?: () => number } = {}
) {
  const route = recordsRoute(documents)
  const { keepLeft, clock, ...feed } = options
  const service = createPictureService({
    repositories: [REPOSITORY],
    ...(clock ? { clock } : {}),
    ...(keepLeft === undefined ? {} : { keepLeft }),
    timers: { setInterval: () => null, clearInterval: () => {} },
    createSource: () =>
      createServerFeed({ url: URL_OF_LOG, readHeaders: {}, env: {}, fetchImpl: route.fetchImpl, ...feed })
  })
  const snapshot = () => {
    const [first] = service.snapshots()
    if (!first) throw new Error('the service holds its one repository')
    return first
  }
  return { service, route, snapshot }
}

describe('openingPosition', () => {
  test('is the stretch back from the newest record, never before the first', () => {
    expect(openingPosition(9_000, 5_000)).toBe(4_000)
    expect(openingPosition(3_000, 5_000)).toBe(0)
  })

  test('with an alignment, is one position for a whole span of the Log', () => {
    for (const head of [10_000, 10_001, 12_499]) expect(openingPosition(head, 5_000, 2_500)).toBe(5_000)
    expect(openingPosition(12_500, 5_000, 2_500)).toBe(7_500)
  })
})

describe('two servers that read the same Log', () => {
  test('open at the same aligned record and hold the same tasks and lines, whenever each one opened', async () => {
    const work = (log: LogHandle) => {
      for (let turn = 0; turn < 12; turn += 1) {
        log.agent.sent({ seat: 'developer', round: 1 })
        log.agent.returned({ outcome: 'done' })
      }
    }
    const documents = [...(await runOf(1, work)), ...(await runOf(2, work))]
    const growing = documents.slice(0, -9)
    const options = { stretch: 20, align: 20 }
    const early = serviceOver(growing, options)
    await early.service.start()
    growing.push(...documents.slice(-9, -4))
    await early.service.poll()
    early.service.tick()
    const late = serviceOver(growing, options)
    await late.service.start()
    expect(late.snapshot().coverage.startPosition).toBe(early.snapshot().coverage.startPosition)
    const linesOf = (s: typeof early) =>
      s.snapshot().picture.tasks.map((task) => [task.task, terminalPage(task, 0, '').lines.map((line) => line.words)])
    expect(late.snapshot().picture.tasks.length).toBeGreaterThan(0)
    expect(linesOf(late)).toEqual(linesOf(early))
  })
})

describe('the tasks that left the board', () => {
  const merged = (log: LogHandle) => log.change.merged()

  test('are kept, newest end first and no more than asked for, with their terminal', async () => {
    const documents = [...(await runOf(1, merged)), ...(await runOf(2, merged)), ...(await runOf(3))]
    let now = Date.now()
    const { service, snapshot } = serviceOver(documents, { keepLeft: 1, clock: () => now })
    await service.start()
    expect(
      snapshot()
        .picture.tasks.map((task) => task.task)
        .sort()
    ).toEqual([1, 2, 3])
    expect(snapshot().left).toEqual([])
    now += HOUR + 60_000
    service.tick()
    expect(snapshot().picture.tasks.map((task) => task.task)).toEqual([3])
    const left = snapshot().left as TaskPicture[]
    expect(left.map((task) => [task.task, task.state])).toEqual([[2, 'merged']])
    expect(terminalPage(left[0] as TaskPicture, 0, '').lines.length).toBeGreaterThan(0)
  })

  test('are not carried at all by a service that was not asked to keep them', async () => {
    const { service, snapshot } = serviceOver(await runOf(1, merged), { clock: () => Date.now() + 2 * HOUR })
    await service.start()
    expect(snapshot().picture.tasks).toEqual([])
    expect(snapshot()).not.toHaveProperty('left')
  })
})
