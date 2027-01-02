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
  type BrainRepository,
  taskView,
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

/** A chat session's own records, as the Log SDK's session hooks write them, marked with a task or with none. */
async function sessionOf(task: number | undefined): Promise<string[]> {
  runs += 1
  const root = join(scratch, `run-${runs}`)
  mkdirSync(join(root, 'repo'), { recursive: true })
  const log = connect({
    runId: `chat-${runs}`,
    repository: 'acme/widgets',
    repoRoot: join(root, 'repo'),
    runtimeDir: join(root, 'runtime'),
    destination: { folder: join(root, 'logs') },
    processName: 'claude-code',
    ...(task === undefined ? {} : { workRef: String(task) })
  })
  for (let turn = 0; turn < 2; turn += 1) {
    log.agent.sent({ seat: 'main' })
    log.agent.returned({ outcome: 'done' })
  }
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

const traceOf = (document: string) => /"traceId":"([0-9a-f]{32})"/.exec(document)?.[1] ?? ''

/** A records route over `documents`: the route's own answer shape, a record's position its place in the list. */
function recordsRoute(
  documents: string[],
  receivedAt?: (record: string) => number,
  options: { ignoresTrace?: boolean; before?: (trace: string | null) => Promise<number | undefined> } = {}
) {
  const asked: number[] = []
  /** Each request for one trace: the trace and the position it read after. */
  const traced: { trace: string; after: number }[] = []
  const fetchImpl: ServerFeedOptions['fetchImpl'] = async (url) => {
    const query = new URL(url).searchParams
    const after = Number(query.get('after'))
    const trace = query.get('trace')
    if (trace === null) asked.push(after)
    else traced.push({ trace, after })
    const status = (await options.before?.(trace)) ?? 200
    const page = documents
      .map((record, index) => ({ record, seq: index + 1 }))
      .filter((line) => line.seq > after)
      .filter((line) => trace === null || options.ignoresTrace || traceOf(line.record) === trace)
      .slice(0, Number(query.get('limit')))
    const headers: Record<string, string> = {
      'vinaya-log-next-after': String(page.at(-1)?.seq ?? after),
      'vinaya-log-last-seq': String(documents.length)
    }
    return {
      ok: status === 200,
      status,
      headers: { get: (name) => headers[name] ?? null },
      text: async () =>
        page
          .map(({ record, seq }) => {
            const received = receivedAt ? `"received_at":${receivedAt(record)},` : ''
            return `{"seq":${seq},${received}"record":${record}}\n`
          })
          .join('')
    }
  }
  return { asked, traced, fetchImpl }
}

const URL_OF_LOG = 'https://log.example/v1/repos/acme/widgets/otlp'
const REPOSITORY: BrainRepository = {
  root: 'acme/widgets',
  remote: { owner: 'acme', repo: 'widgets' },
  source: { ok: true, spec: { kind: 'server', url: URL_OF_LOG, readHeaders: {} } }
}

/** A service with no timers of its own, over a records route. */
function serviceOver(
  documents: string[],
  options: {
    stretch?: number
    align?: number
    keepLeft?: number
    clock?: () => number
    receivedAt?: (record: string) => number
    pageSize?: number
    earlier?: ServerFeedOptions['earlier']
    route?: ReturnType<typeof recordsRoute>
  } = {}
) {
  const { keepLeft, clock, receivedAt, route: given, ...feed } = options
  const route = given ?? recordsRoute(documents, receivedAt)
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

describe('a task whose run started before the newest records', () => {
  const now = Date.now() + 60_000
  const turn = (log: LogHandle, round: number) => {
    log.agent.sent({ seat: 'developer', round })
    log.agent.returned({ outcome: 'done' })
  }
  const twoRounds = (log: LogHandle) => {
    turn(log, 1)
    log.round.started({ number: 2 })
    turn(log, 2)
  }

  /** A Log with the first records of `run` before `others`, and its last `kept` records after them. */
  function straddling(run: string[], others: string[], kept: number) {
    return { documents: [...run.slice(0, -kept), ...others, ...run.slice(-kept)], stretch: others.length + kept }
  }

  async function opened(documents: string[], options: Parameters<typeof serviceOver>[1] = {}) {
    const over = serviceOver(documents, { clock: () => now, ...options })
    await over.service.start()
    return over
  }

  const viewOf = (over: Awaited<ReturnType<typeof opened>>, task: number) => {
    const found = over.snapshot().picture.tasks.find((t) => t.task === task)
    if (!found) throw new Error(`task ${task} is on the board`)
    return taskView(found, 'UTC')
  }

  test('is shown with its start, sources and both rounds, as the whole Log shows it', async () => {
    const long = await runOf(1, twoRounds)
    const { documents, stretch } = straddling(long, [...(await runOf(2)), ...(await runOf(3))], 3)
    const recent = await opened(documents, { stretch })
    const whole = await opened(documents)
    expect(viewOf(recent, 1)).toEqual(viewOf(whole, 1))
    expect(viewOf(recent, 1).startedAt).not.toBeNull()
    expect(viewOf(recent, 1).rounds.map((round) => round.n)).toEqual([1, 2])
    expect(recent.snapshot().partialTasks).toEqual([])
    expect(recent.snapshot().coverage.limits.map((limit) => limit.kind)).toEqual(['opening-limited'])
  })

  test('that paused for a person needs one, though only signs of life and the end of its process are new', async () => {
    const paused = await runOf(4, (log) => {
      turn(log, 1)
      log.run.paused({ why: 'developer_turn_needs_ruling', round: 1 })
      log.run.alive()
      log.run.alive()
      log.run.exited({ kind: 'paused' })
    })
    const { documents, stretch } = straddling(paused, await runOf(5), 3)
    expect(paused.slice(-3).join('')).not.toContain('vinaya.run.id')
    const recent = await opened(documents, { stretch })
    const whole = await opened(documents)
    expect(viewOf(recent, 4).state).toBe('needs_you')
    expect(viewOf(recent, 4).nowLine).toBe(viewOf(whole, 4).nowLine)
    expect(viewOf(recent, 4)).toEqual(viewOf(whole, 4))
  })

  test('that merged is shown merged, with its model and its rounds', async () => {
    const merged = await runOf(6, (log) => {
      twoRounds(log)
      log.change.merged()
      log.run.alive()
    })
    const { documents, stretch } = straddling(merged, await runOf(7), 2)
    const recent = await opened(documents, { stretch })
    expect(viewOf(recent, 6)).toEqual(viewOf(await opened(documents), 6))
    expect(viewOf(recent, 6)).toMatchObject({ state: 'merged', model: 'opus' })
    expect(viewOf(recent, 6).rounds).toHaveLength(2)
  })

  test('is asked for alone, up to where the newest records begin, and no record is applied twice', async () => {
    const long = await runOf(11, twoRounds)
    const chat = await sessionOf(12)
    const unnamed = await sessionOf(undefined)
    const started = await runOf(13)
    const documents = [
      ...long.slice(0, -3),
      ...chat.slice(0, 2),
      ...unnamed.slice(0, 2),
      ...started,
      ...chat.slice(2),
      ...unnamed.slice(2),
      ...long.slice(-3)
    ]
    const stretch = started.length + chat.length - 2 + (unnamed.length - 2) + 3
    const recent = await opened(documents, { stretch, pageSize: 2 })
    const trace = traceOf(long[0] as string)
    expect(new Set(recent.route.traced.map((request) => request.trace))).toEqual(new Set([trace]))
    const afters = recent.route.traced.map((request) => request.after)
    expect(afters).toEqual([...new Set(afters)].sort((a, b) => a - b))
    expect(Math.max(...afters)).toBeLessThan(documents.length - stretch)
    expect(recent.snapshot().diagnostics.duplicates).toBe(0)
    expect(recent.snapshot().diagnostics.applied).toBe(stretch + long.length - 3)
    // Following reads on from the end of the newest records, and asks for no run again.
    const requests = recent.route.traced.length
    await recent.service.poll()
    expect(recent.route.asked.at(-1)).toBe(documents.length)
    expect(recent.route.traced).toHaveLength(requests)
  })

  /** Three runs that started before the newest records, the third with the newest of them, and one that did not. */
  async function threeLongRuns() {
    const long = [await runOf(21, twoRounds), await runOf(22, twoRounds), await runOf(23, twoRounds)]
    const started = await runOf(24)
    const documents = [...long.flatMap((run) => run.slice(0, -2)), ...started, ...long.flatMap((run) => run.slice(-2))]
    return { documents, stretch: started.length + 6, traces: long.map((run) => traceOf(run[0] as string)) }
  }

  const kindsOf = (over: Awaited<ReturnType<typeof opened>>) =>
    over.snapshot().coverage.limits.map((limit) => limit.kind)

  test('is left out by the bound on runs or records, newest runs first, and the board says so', async () => {
    const { documents, stretch, traces } = await threeLongRuns()
    const few = await opened(documents, { stretch, earlier: { runs: 1 } })
    expect(few.route.traced.map((request) => request.trace)).toEqual([traces[2] as string])
    expect(few.snapshot().partialTasks).toEqual([21, 22])
    expect(kindsOf(few)).toEqual(['opening-limited', 'earlier-records-missing'])
    expect(few.snapshot().status.live).toBe(true)

    const size = documents.filter((document) => traceOf(document) === traces[2]).length - 2
    const small = await opened(documents, { stretch, earlier: { records: size * 2 + 1 } })
    expect(small.snapshot().partialTasks).toEqual([21])
    expect(kindsOf(small)).toContain('earlier-records-missing')

    const short = await opened(documents, { stretch, earlier: { runRecords: 1 } })
    expect(short.snapshot().partialTasks).toEqual([21, 22, 23])
    expect(kindsOf(short)).toContain('earlier-records-missing')
  })

  test('whose request is refused or fails leaves the opening and the other tasks whole', async () => {
    const { documents, stretch, traces } = await threeLongRuns()
    for (const failure of [
      async () => 403,
      async (): Promise<number> => {
        throw new Error('socket hang up')
      }
    ]) {
      const route = recordsRoute(documents, undefined, {
        before: async (trace) => (trace === traces[1] ? failure() : undefined)
      })
      const over = await opened(documents, { stretch, route })
      expect(over.snapshot().status).toEqual({ live: true, connection: 'live', reason: null })
      expect(over.snapshot().partialTasks).toEqual([22])
      expect(kindsOf(over)).toEqual(['opening-limited', 'earlier-records-missing'])
    }
  })

  test('may be missed when a later page of the newest records fails, and the board says so', async () => {
    const { documents, stretch } = await threeLongRuns()
    const route = recordsRoute(documents)
    const opening = await createServerFeed({
      url: URL_OF_LOG,
      readHeaders: {},
      env: {},
      stretch,
      pageSize: 2,
      fetchImpl: async (url, init) => {
        const query = new URL(url).searchParams
        if (!query.has('trace') && Number(query.get('after')) > documents.length - stretch) {
          throw new Error('socket hang up')
        }
        return route.fetchImpl(url, init)
      }
    }).open()
    expect(opening.limits.map((limit) => limit.kind)).toEqual(['opening-limited', 'earlier-records-missing'])
  })

  test('is shown as today by a server that does not know the parameter, which is asked once', async () => {
    const { documents, stretch } = await threeLongRuns()
    const route = recordsRoute(documents, undefined, { ignoresTrace: true })
    const over = await opened(documents, { stretch, route })
    expect(route.traced).toHaveLength(1)
    expect(over.snapshot().partialTasks).toEqual([21, 22, 23])
    expect(over.snapshot().diagnostics.applied).toBe(stretch)
    expect(kindsOf(over)).toEqual(['opening-limited', 'earlier-records-missing'])
    expect(over.snapshot().status.live).toBe(true)
  })

  test('is read the same by two feeds, whatever order the answers arrive in', async () => {
    const long: string[][] = []
    for (const task of [31, 32, 33, 34]) long.push(await runOf(task, twoRounds))
    const started = await runOf(35)
    const documents = [...long.flatMap((run) => run.slice(0, -2)), ...started, ...long.flatMap((run) => run.slice(-2))]
    const feedWith = async (delays: number[]) => {
      let calls = 0
      const answered: string[] = []
      const route = recordsRoute(documents, undefined, {
        before: async (trace) => {
          if (trace === null) return undefined
          await Bun.sleep(delays[calls++] ?? 0)
          answered.push(trace)
          return undefined
        }
      })
      const opening = await createServerFeed({
        url: URL_OF_LOG,
        readHeaders: {},
        env: {},
        fetchImpl: route.fetchImpl,
        stretch: started.length + 8,
        earlier: { runs: 3 }
      }).open()
      return { opening, answered }
    }
    // The first run is asked for alone; the other two are open together and answer in opposite orders.
    const first = await feedWith([0, 5, 60])
    const second = await feedWith([0, 60, 5])
    const [alone, early, late] = first.answered as [string, string, string]
    expect(second.answered).toEqual([alone, late, early])
    expect(second.opening.records).toEqual(first.opening.records)
    expect(second.opening.limits).toEqual(first.opening.limits)
  })

  test('costs no request for the run that only records its merge', async () => {
    const mergeOf = async (task: number) =>
      (await runOf(task, (log) => log.change.merged())).filter((document) => document.includes('vinaya.change.merged'))
    const long = await runOf(41, twoRounds)
    const started = await runOf(42)
    const documents = [
      ...long.slice(0, -2),
      ...started,
      ...long.slice(-2),
      ...(await mergeOf(41)),
      ...(await mergeOf(42))
    ]
    const over = await opened(documents, { stretch: started.length + 4, earlier: { runs: 1 } })
    expect(over.route.traced.map((request) => request.trace)).toEqual([traceOf(long[0] as string)])
    expect(over.snapshot().partialTasks).toEqual([])
    expect(kindsOf(over)).toEqual(['opening-limited'])
  })

  test('whose first request fails has the others asked for several at a time', async () => {
    const { documents, stretch, traces } = await threeLongRuns()
    let open = 0
    let most = 0
    const route = recordsRoute(documents, undefined, {
      before: async (trace) => {
        if (trace === null) return undefined
        most = Math.max(most, ++open)
        await Bun.sleep(5)
        open -= 1
        return trace === traces[2] ? 500 : undefined
      }
    })
    const over = await opened(documents, { stretch, route })
    expect(most).toBe(2)
    expect(over.snapshot().partialTasks).toEqual([23])
  })
})

describe('records that reach the Log server late', () => {
  const work = (log: LogHandle) => {
    log.agent.sent({ seat: 'developer', round: 1 })
    log.agent.returned({ outcome: 'done' })
  }
  const TIME = /([tT]imeUnixNano":")(\d+)/g
  const madeAt = (document: string) => Math.max(...[...document.matchAll(TIME)].map((m) => Number(m[2]) / 1e6))
  const anHourEarlier = (document: string) =>
    document.replace(TIME, (_, key, nanos) => `${key}${BigInt(nanos) - BigInt(HOUR) * 1_000_000n}`)

  /** Two finished tasks' records with no start, made an hour ago, and one running task's records. */
  async function stretch() {
    const finished = [...(await runOf(71, work)), ...(await runOf(72, work))]
      .filter((document) => !document.includes('vinaya.run.started'))
      .map(anHourEarlier)
    const running = await runOf(73, work)
    return [...finished, ...running]
  }
  const shown = async (receivedAt?: (record: string) => number) => {
    const { service, snapshot } = serviceOver(await stretch(), receivedAt ? { receivedAt } : {})
    await service.start()
    return snapshot()
      .picture.tasks.map((task) => [task.task, task.state])
      .sort()
  }

  test('open no task: only the running one is on the board', async () => {
    const now = Date.now()
    expect(await shown((record) => Math.round(Math.max(madeAt(record), now - 60_000)))).toEqual([[73, 'running']])
  })

  test('that take a shown task off again send a whole snapshot', async () => {
    const documents = (
      await runOf(74, (log) => {
        log.run.stopRuleMet({ rule: 'round_limit' })
        log.round.started({ number: 2 })
      })
    ).filter((document) => !document.includes('vinaya.run.started'))
    const growing = documents.slice(0, -1)
    const { service, snapshot } = serviceOver(growing, { receivedAt: (record) => Math.round(madeAt(record)) + HOUR })
    await service.start()
    expect(snapshot().picture.tasks.map((task) => task.state)).toEqual(['stopped_itself'])
    const events: string[] = []
    service.subscribe((event) => events.push(event.type))
    growing.push(...documents.slice(-1))
    await service.poll()
    expect(events).toContain('snapshot')
    expect(snapshot().picture.tasks).toEqual([])
  })

  test('are read as before from a server that states no received time', async () => {
    expect(await shown()).toEqual([
      [71, 'presumed_dead'],
      [72, 'presumed_dead'],
      [73, 'running']
    ])
  })
})
