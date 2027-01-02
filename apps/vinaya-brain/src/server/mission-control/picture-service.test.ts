import { afterAll, describe, expect, test } from 'bun:test'
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { connect, type LogHandle } from '@attalabs/vinaya-log-sdk'
import { WaitingNotice } from '@vinaya/ui'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import {
  createFolderFeed,
  createPictureService,
  createRealSourceFactory,
  createServerFeed,
  DEFAULT_STRETCH,
  type PictureServiceEvent,
  type RecordFeed,
  type SourceFactory,
  TERMINAL_CAP,
  TICK_INTERVAL_MS
} from './picture-service.ts'
import { repositoryView, terminalPage } from './projection.ts'
import type { BrainRepository } from '../repositories.ts'

// ---------------------------------------------------------------------------
// Records written by the Log SDK's own writer into temporary Log folders: no record is typed by hand.

const scratch = mkdtempSync(join(tmpdir(), 'brain-picture-'))
afterAll(() => rmSync(scratch, { recursive: true, force: true }))
let folders = 0
let runs = 0

/** A fresh Log folder: `logs` as configured, `repoDir` the repository's own folder inside it. */
function logFolder() {
  folders += 1
  const root = join(scratch, `log-${folders}`)
  mkdirSync(join(root, 'repo'), { recursive: true })
  return { root, logs: join(root, 'logs'), repoDir: join(root, 'logs', 'acme-widgets') }
}

/** Writes one task's run through the SDK into `folder` and returns its run id. */
async function writeRun(
  folder: ReturnType<typeof logFolder>,
  task: number,
  write: (log: LogHandle) => void = () => {},
  governed = false
): Promise<string> {
  runs += 1
  const runId = `run-${task}-${runs}`
  const log = connect({
    runId,
    repository: 'acme/widgets',
    repoRoot: join(folder.root, 'repo'),
    runtimeDir: join(folder.root, 'runtime'),
    destination: { folder: folder.logs },
    workRef: String(task),
    ...(governed ? { provenance: 'governed' as const } : {})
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
  return runId
}

/** Every stored document of a folder's runs, in the order each file holds them: what a records route would serve. */
function documentsOf(repoDir: string): string[] {
  const out: string[] = []
  for (const file of readdirSync(repoDir).sort()) {
    if (!file.endsWith('.jsonl')) continue
    out.push(
      ...readFileSync(join(repoDir, file), 'utf8')
        .split('\n')
        .filter((l) => l.trim() !== '')
    )
  }
  return out
}

// ---------------------------------------------------------------------------
// A fake records route: the route's documented answer shape, served from a list of stored documents.

type Call = { url: string; after: number; limit: number; trace: string | null; headers: Record<string, string> }

function recordsRoute(documents: string[]) {
  const calls: Call[] = []
  const route = {
    documents,
    calls,
    fail: null as null | 'network' | number,
    omitNewest: false,
    fetchImpl: async (url: string, init: { headers: Record<string, string> }) => {
      const parsed = new URL(url)
      const after = Number(parsed.searchParams.get('after') ?? '0')
      const limit = Math.min(Number(parsed.searchParams.get('limit') ?? '1000'), 1000)
      const trace = parsed.searchParams.get('trace')
      calls.push({ url: `${parsed.origin}${parsed.pathname}`, after, limit, trace, headers: init.headers })
      if (route.fail === 'network') throw Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' })
      const head = route.documents.length
      const page = route.documents
        .map((record, i) => ({ seq: i + 1, record }))
        .filter((line) => line.seq > after && (trace === null || line.record.includes(`"traceId":"${trace}"`)))
        .slice(0, limit)
      const body = page.map(({ seq, record }) => JSON.stringify({ seq, kind: 'log', record: JSON.parse(record) }))
      const headers = new Map<string, string>([['vinaya-log-next-after', String(page.at(-1)?.seq ?? after)]])
      if (!route.omitNewest) headers.set('vinaya-log-last-seq', String(head))
      const status = typeof route.fail === 'number' ? route.fail : 200
      return {
        ok: status === 200,
        status,
        headers: { get: (name: string) => headers.get(name.toLowerCase()) ?? null },
        text: async () => (body.length > 0 ? `${body.join('\n')}\n` : '')
      }
    }
  }
  return route
}

// ---------------------------------------------------------------------------
// Service wiring

const READ_VALUE = 'read-token-value-7d1e'
const READ_HEADERS = { authorization: 'Bearer ${VINAYA_LOG_READ_TOKEN}' }
const OTLP_URL = 'https://log.example/v1/repos/acme/widgets/otlp'

function serverRepository(root = '/repos/widgets'): BrainRepository {
  return {
    root,
    remote: { owner: 'acme', repo: 'widgets' },
    source: { ok: true, spec: { kind: 'server', url: OTLP_URL, readHeaders: READ_HEADERS } }
  }
}

function folderRepository(repoDir: string, root = '/repos/widgets'): BrainRepository {
  return {
    root,
    remote: { owner: 'acme', repo: 'widgets' },
    source: { ok: true, spec: { kind: 'folder', folderRoot: join(repoDir, '..'), repoDir } }
  }
}

function fakeTimers() {
  const handlers = new Map<number, { handler: () => void; ms: number }>()
  let next = 1
  return {
    timers: {
      setInterval: (handler: () => void, ms: number) => {
        handlers.set(next, { handler, ms })
        return next++
      },
      clearInterval: (handle: unknown) => void handlers.delete(handle as number)
    },
    fire(ms: number) {
      for (const h of [...handlers.values()]) if (h.ms === ms) h.handler()
    },
    get active() {
      return handlers.size
    }
  }
}

function boot(
  repositories: BrainRepository[],
  createSource: SourceFactory,
  over: { now?: number; budgets?: { identities?: number } } = {}
) {
  let now = over.now ?? Date.now()
  const timers = fakeTimers()
  const events: PictureServiceEvent[] = []
  const service = createPictureService({
    repositories,
    createSource,
    clock: () => now,
    timers: timers.timers,
    ...(over.budgets ? { budgets: over.budgets } : {})
  })
  service.subscribe((event) => events.push(event))
  return {
    service,
    timers,
    events,
    advance(ms: number) {
      now += ms
    },
    snapshot: () => service.snapshots()[0] as NonNullable<ReturnType<typeof service.snapshot>>
  }
}

const serverSource = (route: ReturnType<typeof recordsRoute>, stretch?: number): SourceFactory =>
  createRealSourceFactory({
    env: { VINAYA_LOG_READ_TOKEN: READ_VALUE },
    fetchImpl: route.fetchImpl,
    ...(stretch === undefined ? {} : { stretch })
  })

const tasksOf = (b: ReturnType<typeof boot>) =>
  b
    .snapshot()
    .picture.tasks.map((t) => t.task)
    .sort((a, z) => a - z)

// ---------------------------------------------------------------------------

describe('a repository with logs.otlp follows the records route', () => {
  test('opening reads the route with the read credential and fills the board; the next read follows on', async () => {
    const folder = logFolder()
    await writeRun(folder, 7)
    await writeRun(folder, 8)
    const route = recordsRoute(documentsOf(folder.repoDir))
    const b = boot([serverRepository()], serverSource(route))
    await b.service.start()
    expect(tasksOf(b)).toEqual([7, 8])
    expect(b.snapshot().picture.tasks.find((t) => t.task === 7)?.title).toBe('Task 7')
    expect(b.snapshot().status).toEqual({ live: true, connection: 'live', reason: null })
    expect(b.snapshot().coverage).toMatchObject({ complete: true, limits: [] })
    // Every request goes to the records route, carrying the resolved read header and nothing else.
    for (const call of route.calls) {
      expect(call.url).toBe(`${OTLP_URL}/records`)
      expect(call.headers).toEqual({ authorization: `Bearer ${READ_VALUE}` })
    }
    expect(route.calls[0]).toMatchObject({ after: 0, limit: 1 })
    // A record written later is read from exactly the position read last.
    const readTo = route.documents.length
    await writeRun(folder, 9)
    route.documents = documentsOf(folder.repoDir)
    route.calls.length = 0
    await b.service.poll()
    expect(route.calls[0]?.after).toBe(readTo)
    expect(tasksOf(b)).toEqual([7, 8, 9])
    expect(b.events.some((e) => e.type === 'changed' && e.tasks.includes(9))).toBe(true)
  })

  test('a task known only from a session’s own records is in no event and nothing the page receives until its work is recorded', async () => {
    const folder = logFolder()
    await writeRun(folder, 7)
    const route = recordsRoute(documentsOf(folder.repoDir))
    const b = boot([serverRepository()], serverSource(route))
    await b.service.start()
    b.events.length = 0
    const chat = connect({
      runId: 'chat-9',
      repository: 'acme/widgets',
      repoRoot: join(folder.root, 'repo'),
      runtimeDir: join(folder.root, 'runtime'),
      destination: { folder: folder.logs },
      workRef: '9',
      workflow: 'vibe',
      processName: 'claude-code'
    })
    chat.agent.sent({ seat: 'main', model: 'opus' })
    chat.agent.returned({ outcome: 'done' })
    await chat.shutdown()
    const before = route.documents.length
    route.documents = [...route.documents, ...documentsOf(folder.repoDir).filter((d) => !route.documents.includes(d))]
    expect(route.documents.length).toBeGreaterThan(before)
    await b.service.poll()
    expect(b.snapshot().diagnostics.applied).toBe(route.documents.length)
    expect(tasksOf(b)).toEqual([7])
    expect(b.events.filter((e) => e.type === 'changed')).toEqual([])
    expect(repositoryView('r', b.snapshot()).tasks.map((t) => t.task)).toEqual([7])

    await writeRun(folder, 9)
    route.documents = [...route.documents, ...documentsOf(folder.repoDir).filter((d) => !route.documents.includes(d))]
    await b.service.poll()
    expect(tasksOf(b)).toEqual([7, 9])
    expect(b.events.some((e) => e.type === 'changed' && e.tasks.includes(9))).toBe(true)
  })

  test('opening starts at the newest position less the stretch and states that older records are not shown', async () => {
    const folder = logFolder()
    await writeRun(folder, 1)
    await writeRun(folder, 2)
    const all = documentsOf(folder.repoDir)
    const route = recordsRoute(all)
    const stretch = Math.floor(all.length / 2)
    const b = boot([serverRepository()], serverSource(route, stretch))
    await b.service.start()
    expect(route.calls[1]?.after).toBe(all.length - stretch)
    expect(b.snapshot().coverage.startPosition).toBe(String(all.length - stretch))
    expect(b.snapshot().coverage.complete).toBe(false)
    expect(b.snapshot().coverage.limits).toEqual([
      {
        kind: 'opening-limited',
        detail: `This page reads the newest ${stretch} records of the Log. A task with no record among them, such as one paused long ago, is not shown.`
      }
    ])
    expect(DEFAULT_STRETCH).toBe(5_000)
  })

  test('opening reads a run whose start is older than the stretch, and says so when it cannot', async () => {
    const folder = logFolder()
    await writeRun(folder, 3)
    const all = documentsOf(folder.repoDir)
    const startAt = all.findIndex((document) => document.includes('"vinaya.run.started"'))
    // The start first, so the newest records hold none of it.
    const documents = [all[startAt] as string, ...all.filter((_, i) => i !== startAt)]
    const route = recordsRoute(documents)
    const b = boot([serverRepository()], serverSource(route, documents.length - 1))
    await b.service.start()
    expect(route.calls.filter((call) => call.trace !== null).length).toBeGreaterThan(0)
    for (const call of route.calls) expect(call.headers).toEqual({ authorization: `Bearer ${READ_VALUE}` })
    expect(b.snapshot().picture.tasks[0]?.startedAt).not.toBeNull()
    expect(b.snapshot().partialTasks).toEqual([])
    expect(b.snapshot().coverage.limits.map((limit) => limit.kind)).toEqual(['opening-limited'])

    const refused = recordsRoute(documents)
    const partly = boot(
      [serverRepository()],
      createRealSourceFactory({
        env: { VINAYA_LOG_READ_TOKEN: READ_VALUE },
        stretch: documents.length - 1,
        fetchImpl: async (url, init) => {
          if (new URL(url).searchParams.has('trace')) throw new Error('socket hang up')
          return refused.fetchImpl(url, init)
        }
      })
    )
    await partly.service.start()
    expect(partly.snapshot().status).toEqual({ live: true, connection: 'live', reason: null })
    expect(partly.snapshot().partialTasks).toEqual([3])
    expect(partly.snapshot().coverage.limits).toContainEqual({
      kind: 'earlier-records-missing',
      detail: 'Earlier records of some tasks are missing: those tasks are shown from the newest records.'
    })
  })

  test("a repository's own silence limits decide when its board shows a run quiet and presumed dead", async () => {
    const folder = logFolder()
    await writeRun(folder, 7)
    const silence = { quietMs: 60 * 60_000, deadMs: 120 * 60_000 }
    const b = boot([{ ...folderRepository(folder.repoDir), silence }], createRealSourceFactory({}))
    await b.service.start()
    const at = (minutes: number) => {
      b.advance(minutes * 60_000)
      b.timers.fire(TICK_INTERVAL_MS)
      const task = b.snapshot().picture.tasks[0]
      return { state: task?.state, amber: task?.amber }
    }
    expect(at(30)).toEqual({ state: 'running', amber: false })
    expect(at(40)).toEqual({ state: 'running', amber: true })
    expect(at(60)).toEqual({ state: 'presumed_dead', amber: false })
  })

  test.each([
    ['limit', 'daily_limit', 'because the daily limit was reached'],
    ['computer_paused', 'host_paused', 'because the host paused Advisor requests'],
    ['setting_unreadable', 'unreadable', 'because information needed to ask could not be read'],
    ['facts_unreadable', 'unreadable', 'because information needed to ask could not be read'],
    ['not_started', 'agent_missing', 'because the Advisor could not start'],
    ['not_set', 'not_set', 'because the Advisor was not enabled for this run'],
    ['daily_limit', 'daily_limit', 'because the daily limit was reached'],
    ['host_paused', 'host_paused', 'because the host paused Advisor requests'],
    ['some_private_detail', 'unknown', ', and the reason is unknown']
  ])('carries the recorded Advisor skip %s through the picture to the waiting notice', async (reason, code, words) => {
    const folder = logFolder()
    await writeRun(folder, 7, (log) => {
      const key = 'question:round:1'
      log.change.opened({ change: '17', commit: 'abc', link: 'https://github.com/acme/widgets/pull/17' })
      log.run.paused({ round: 1, why: 'developer_turn_needs_ruling' })
      log.person.asked({ kind: 'authority', key, startTime: Date.now() })
      log.advice.notAsked({ issue: 7, round: 1, key, reason })
    })
    const b = boot([serverRepository()], serverSource(recordsRoute(documentsOf(folder.repoDir))))
    await b.service.start()
    await b.service.close()
    const [task] = repositoryView('acme/widgets', b.snapshot(), 'UTC').tasks
    if (!task) throw new Error('The paused task was not read')
    expect(task.state).toBe('needs_you')
    expect(task.command).toBe('vinaya pr rule 17 --kind <kind> --file <ruling.md>')
    expect(task.rounds[0]?.advice).toMatchObject([{ asked: false, open: true, reason: code }])
    const notice = renderToStaticMarkup(
      createElement(WaitingNotice, { task, repository: 'acme/widgets', now: Date.now() })
    )
    const space = words.startsWith(',') ? '' : ' '
    expect(notice).toContain(`The Advisor was not asked${space}${words}.`)
    expect(notice).not.toContain('some_private_detail')
  })

  test('a repeated record and a read after a failure add nothing twice', async () => {
    const folder = logFolder()
    await writeRun(folder, 5)
    const docs = documentsOf(folder.repoDir)
    const route = recordsRoute([...docs])
    const b = boot([serverRepository()], serverSource(route))
    await b.service.start()
    const applied = b.snapshot().diagnostics.applied
    const before = JSON.stringify(b.snapshot().picture.tasks)

    // The route serves every stored record again, as a resend stored twice would: nothing is applied twice.
    route.documents.push(...docs)
    await b.service.poll()
    expect(b.snapshot().diagnostics.applied).toBe(applied)
    expect(JSON.stringify(b.snapshot().picture.tasks)).toBe(before)

    // The server drops: the board says so with the cause, keeps its picture, and reads on from the same position.
    route.fail = 'network'
    const failedAt = route.documents.length
    await b.service.poll()
    expect(b.snapshot().status).toEqual({
      live: false,
      connection: 'reconnecting',
      reason: 'the Log server could not be reached (ECONNREFUSED).'
    })
    expect(b.snapshot().picture.tasks.map((t) => t.task)).toEqual([5])
    route.fail = null
    route.calls.length = 0
    await b.service.poll()
    expect(route.calls[0]?.after).toBe(failedAt)
    expect(b.snapshot().status.connection).toBe('live')
    expect(b.snapshot().diagnostics.applied).toBe(applied)
    expect(JSON.stringify(b.snapshot().picture.tasks.map((t) => ({ ...t, lastSign: 0 })))).toBe(
      JSON.stringify(JSON.parse(before).map((t: { lastSign: number }) => ({ ...t, lastSign: 0 })))
    )
  })

  test('a failed opening is a stated source failure with its cause, never an empty board', async () => {
    for (const [fail, reason] of [
      ['network', 'the Log server could not be reached (ECONNREFUSED).'],
      [401, 'the read credential was refused (HTTP 401) — set VINAYA_LOG_READ_TOKEN'],
      [500, 'the records route answered HTTP 500.']
    ] as const) {
      const route = recordsRoute([])
      route.fail = fail
      const b = boot([serverRepository()], serverSource(route))
      await b.service.start()
      expect(b.snapshot().status.live).toBe(false)
      expect(b.snapshot().status.connection).toBe('unavailable')
      expect(b.snapshot().status.reason).toContain(reason)
      expect(b.snapshot().status.reason).not.toContain(READ_VALUE)
      // The opening is tried again on the next read, and succeeds once the route answers.
      route.fail = null
      await b.service.poll()
      expect(b.snapshot().status.connection).toBe('live')
      await b.service.close()
    }
  })

  test('a route that states no newest position cannot open, and says why', async () => {
    const route = recordsRoute([])
    route.omitNewest = true
    const b = boot([serverRepository()], serverSource(route))
    await b.service.start()
    expect(b.snapshot().status).toEqual({
      live: false,
      connection: 'unavailable',
      reason: 'the records route states no newest position (vinaya-log-last-seq).'
    })
  })

  test('a read credential with no value is named and nothing is requested', async () => {
    const route = recordsRoute([])
    const b = boot([serverRepository()], createRealSourceFactory({ env: {}, fetchImpl: route.fetchImpl }))
    await b.service.start()
    expect(route.calls).toEqual([])
    expect(b.snapshot().status.connection).toBe('unavailable')
    expect(b.snapshot().status.reason).toContain('VINAYA_LOG_READ_TOKEN')
  })
})

describe('a repository with no logs.otlp follows every run in its Log folder', () => {
  test('every run in the folder fills the board, and a run that starts after opening appears', async () => {
    const folder = logFolder()
    await writeRun(folder, 11)
    await writeRun(folder, 12, (log) => log.run.paused({ round: 1, why: 'developer_turn_blocked' }))
    const b = boot([folderRepository(folder.repoDir)], createRealSourceFactory())
    await b.service.start()
    expect(tasksOf(b)).toEqual([11, 12])
    expect(b.snapshot().picture.tasks.find((t) => t.task === 12)?.state).toBe('needs_you')
    expect(b.snapshot().status).toEqual({ live: true, connection: 'live', reason: null })
    expect(b.snapshot().coverage).toMatchObject({ complete: true, startPosition: null })
    expect(b.snapshot().sourceKind).toBe('folder')

    await writeRun(folder, 13)
    await b.service.poll()
    expect(tasksOf(b)).toEqual([11, 12, 13])
    expect(b.events.some((e) => e.type === 'changed' && e.tasks.includes(13))).toBe(true)
    // Reading again adds nothing twice.
    const applied = b.snapshot().diagnostics.applied
    await b.service.poll()
    expect(b.snapshot().diagnostics.applied).toBe(applied)
  })

  test('opening reads the most recently written runs and states how many older runs are not shown', async () => {
    const folder = logFolder()
    await writeRun(folder, 21)
    await Bun.sleep(20)
    await writeRun(folder, 22)
    await Bun.sleep(20)
    await writeRun(folder, 23)
    const factory: SourceFactory = (spec) =>
      createFolderFeed({ repoDir: spec.kind === 'folder' ? spec.repoDir : '', recentRuns: 2 })
    const b = boot([folderRepository(folder.repoDir)], factory)
    await b.service.start()
    expect(tasksOf(b)).toEqual([22, 23])
    expect(b.snapshot().coverage.limits).toEqual([
      {
        kind: 'opening-limited',
        detail: 'opened on the 2 most recently written runs of 3; the 1 older runs are not shown.'
      }
    ])
    // A left-out run is not read later as if it were new.
    await b.service.poll()
    expect(tasksOf(b)).toEqual([22, 23])
  })

  const EMPTY_AND_LIVE = { live: true, connection: 'live' as const, reason: null, holdsNoTask: true as const }

  test('no Log folder yet: the repository opens live, with no reason, and holds no task yet', async () => {
    const folder = logFolder()
    const b = boot([folderRepository(folder.repoDir)], createRealSourceFactory())
    await b.service.start()
    expect(b.snapshot().status).toEqual(EMPTY_AND_LIVE)
    expect(b.snapshot().coverage.complete).toBe(true)
    await b.service.poll()
    expect(b.snapshot().status).toEqual(EMPTY_AND_LIVE)
  })

  test('no Log folder yet: the first run that appears is on the board at the next read, and the mark is gone', async () => {
    const folder = logFolder()
    const b = boot([folderRepository(folder.repoDir)], createRealSourceFactory())
    await b.service.start()
    b.events.length = 0
    await writeRun(folder, 31)
    await b.service.poll()
    expect(tasksOf(b)).toEqual([31])
    expect(b.snapshot().status).toEqual({ live: true, connection: 'live', reason: null })
    const changed = b.events.find((e) => e.type === 'changed')
    expect(changed?.snapshot.status.holdsNoTask).toBeUndefined()
  })

  test('no Log folder yet, then one that is removed after a run was read from it, is a failure', async () => {
    const folder = logFolder()
    const b = boot([folderRepository(folder.repoDir)], createRealSourceFactory())
    await b.service.start()
    await writeRun(folder, 31)
    await b.service.poll()
    rmSync(folder.repoDir, { recursive: true })
    await b.service.poll()
    expect(b.snapshot().status).toEqual({
      live: false,
      connection: 'reconnecting',
      reason: "the repository's Log folder no longer exists, though it was read before."
    })
    expect(tasksOf(b)).toEqual([31])
  })

  test('no Log folder yet is not the answer for a path that is no folder: a failure, without the path in the words', async () => {
    const folder = logFolder()
    const notAFolder = join(folder.root, 'a-file')
    writeFileSync(notAFolder, 'x')
    const unreadable = boot([folderRepository(notAFolder)], createRealSourceFactory())
    await unreadable.service.start()
    expect(unreadable.snapshot().status.connection).toBe('unavailable')
    expect(unreadable.snapshot().status.reason).toBe("the repository's Log folder cannot be read (ENOTDIR).")
    expect(unreadable.snapshot().status.reason).not.toContain(folder.root)
    expect(unreadable.snapshot().status.holdsNoTask).toBeUndefined()
  })

  const chatSession = async (folder: ReturnType<typeof logFolder>) => {
    const chat = connect({
      runId: 'chat-unmarked',
      repository: 'acme/widgets',
      repoRoot: join(folder.root, 'repo'),
      runtimeDir: join(folder.root, 'runtime'),
      destination: { folder: folder.logs },
      workflow: 'vibe',
      processName: 'claude-code'
    })
    chat.agent.sent({ seat: 'main', model: 'opus' })
    chat.agent.returned({ outcome: 'done' })
    await chat.shutdown()
  }

  test('a Log with only chat sessions holds no task yet', async () => {
    const folder = logFolder()
    await chatSession(folder)
    const b = boot([folderRepository(folder.repoDir)], createRealSourceFactory())
    await b.service.start()
    expect(b.snapshot().diagnostics.applied).toBeGreaterThan(0)
    expect(b.snapshot().status).toEqual(EMPTY_AND_LIVE)
    expect(repositoryView('r', b.snapshot()).status).toEqual(EMPTY_AND_LIVE)
  })

  test('a record naming a task with no row ends the claim that the Log holds no task yet, and says so', async () => {
    const folder = logFolder()
    const b = boot([folderRepository(folder.repoDir)], createRealSourceFactory())
    await b.service.start()
    b.events.length = 0
    const chat = connect({
      runId: 'chat-marked',
      repository: 'acme/widgets',
      repoRoot: join(folder.root, 'repo'),
      runtimeDir: join(folder.root, 'runtime'),
      destination: { folder: folder.logs },
      workRef: '9',
      workflow: 'vibe',
      processName: 'claude-code'
    })
    chat.agent.sent({ seat: 'main', model: 'opus' })
    await chat.shutdown()
    await b.service.poll()
    expect(tasksOf(b)).toEqual([])
    expect(b.events.map((e) => e.type)).toEqual(['status'])
    expect(b.events[0]?.snapshot.status.holdsNoTask).toBeUndefined()
  })

  test('a Log read in part never claims that it holds no task yet', async () => {
    const folder = logFolder()
    await chatSession(folder)
    await writeRun(folder, 32)
    for (const file of readdirSync(folder.repoDir)) {
      if (file.startsWith('run-32-')) utimesSync(join(folder.repoDir, file), 1_000, 1_000)
    }
    const b = boot([folderRepository(folder.repoDir)], createRealSourceFactory({ recentRuns: 1 }))
    await b.service.start()
    expect(tasksOf(b)).toEqual([])
    expect(b.snapshot().coverage.complete).toBe(false)
    expect(b.snapshot().status.holdsNoTask).toBeUndefined()
  })

  test('a Log with a run file that cannot be read never claims that it holds no task yet', async () => {
    const folder = logFolder()
    await writeRun(folder, 33)
    const files = readdirSync(folder.repoDir).map((file) => join(folder.repoDir, file))
    for (const file of files) chmodSync(file, 0o000)
    const b = boot([folderRepository(folder.repoDir)], createRealSourceFactory())
    await b.service.start()
    expect(b.snapshot().status.holdsNoTask).toBeUndefined()
    await b.service.poll()
    expect(b.snapshot().status.holdsNoTask).toBeUndefined()
    for (const file of files) chmodSync(file, 0o600)
  })
})

describe('one source per repository, failures stated per repository', () => {
  test('a repository whose source failed to resolve is unavailable with its own words, beside a working one', async () => {
    const folder = logFolder()
    await writeRun(folder, 41)
    const failed: BrainRepository = {
      root: '/repos/broken',
      remote: null,
      source: { ok: false, code: 'missing_read_credential', message: 'the read credential is missing — set X' }
    }
    let created = 0
    const factory: SourceFactory = (spec, repository) => {
      created += 1
      return createRealSourceFactory()(spec, repository)
    }
    const b = boot([folderRepository(folder.repoDir), failed], factory)
    await b.service.start()
    expect(created).toBe(1)
    const [ok, broken] = b.service.snapshots()
    expect(ok?.picture.tasks.map((t) => t.task)).toEqual([41])
    expect(broken?.status).toEqual({
      live: false,
      connection: 'unavailable',
      reason: 'the read credential is missing — set X'
    })
    expect(broken?.picture.tasks).toEqual([])
  })

  test('each repository reads only its own source', async () => {
    const seen: string[] = []
    const factory: SourceFactory = (spec, repository) => {
      seen.push(`${repository.root}:${spec.kind}`)
      const feed: RecordFeed = {
        kind: spec.kind,
        open: async () => ({ records: [], gaps: [], startPosition: null, limits: [] }),
        pull: async () => ({ records: [], gaps: [] })
      }
      return feed
    }
    const folder = logFolder()
    const b = boot([serverRepository('/repos/a'), folderRepository(folder.repoDir, '/repos/b')], factory)
    await b.service.start()
    await b.service.poll()
    expect(seen).toEqual(['/repos/a:server', '/repos/b:folder'])
  })
})

describe('the clock and the bounds', () => {
  test('only the thirty-second clock moves silence, and closing stops the clock and the poll', async () => {
    const folder = logFolder()
    await writeRun(folder, 51)
    const b = boot([folderRepository(folder.repoDir)], createRealSourceFactory())
    await b.service.start()
    expect(b.timers.active).toBe(2)
    expect(b.snapshot().picture.tasks[0]?.state).toBe('running')
    b.advance(11 * 60_000)
    expect(b.snapshot().picture.tasks[0]?.state).toBe('running')
    b.timers.fire(TICK_INTERVAL_MS)
    expect(b.snapshot().picture.tasks[0]?.state).toBe('presumed_dead')
    await b.service.close()
    expect(b.timers.active).toBe(0)
  })

  test('the snapshot and the events carry no branch, and no checkout head file is read', async () => {
    const factory: SourceFactory = (spec) => ({
      kind: spec.kind,
      open: async () => ({ records: [], gaps: [], startPosition: null, limits: [] }),
      pull: async () => ({ records: [], gaps: [] })
    })
    const b = boot([serverRepository()], factory)
    await b.service.start()
    b.timers.fire(TICK_INTERVAL_MS)
    expect('branch' in b.snapshot()).toBe(false)
    expect(JSON.stringify(b.events)).not.toContain('branch')
  })

  test('a task past 5000 terminal lines keeps the newest 5000 and declares the rest left out', async () => {
    const folder = logFolder()
    await writeRun(
      folder,
      71,
      (log) => {
        log.agent.sent({ seat: 'developer', round: 1 })
        for (let i = 0; i < 2_600; i += 1) {
          const step = log.agent.stepStarted({
            tool: 'Read',
            callId: `call-${i}`,
            kind: 'reading',
            target: `src/file-${i}.ts`
          })
          log.agent.stepEnded(step)
        }
        log.agent.returned({ outcome: 'done' })
      },
      true
    )
    const b = boot([folderRepository(folder.repoDir)], createRealSourceFactory())
    await b.service.start()
    const task = b.snapshot().picture.tasks.find((t) => t.task === 71)
    if (task === undefined) throw new Error('task 71 was not read')
    expect(task.terminal).toHaveLength(TERMINAL_CAP)
    const first = task.terminal[0]?.n ?? 0
    const last = task.terminal.at(-1)?.n ?? 0
    expect(task.terminalLeftOut).toBeGreaterThan(0)
    expect(first).toBe(task.terminalLeftOut + 1)
    expect(last - first + 1).toBe(TERMINAL_CAP)
    // The newest lines are the ones kept: the last step's finish is the last step line.
    expect(task.terminal.some((line) => line.words.includes('src/file-2599.ts'))).toBe(true)
    expect(task.terminal.some((line) => line.words.includes('src/file-0.ts'))).toBe(false)
    // Read from the start, the endpoint's page declares the dropped lines instead of answering as complete.
    const page = terminalPage(task, 0, '/repos/widgets')
    expect(page).toMatchObject({ leftOut: task.terminalLeftOut, more: true })
    expect(page.lines[0]?.n).toBe(first)
    await b.service.close()
    // Writing and reading thousands of real Log records takes seconds on a loaded runner; the default bound is too tight.
  }, 30_000)

  test('a spent identity budget stops reading and declares the picture capacity-limited', async () => {
    const folder = logFolder()
    await writeRun(folder, 61)
    const b = boot([folderRepository(folder.repoDir)], createRealSourceFactory(), { budgets: { identities: 1 } })
    await b.service.start()
    expect(b.snapshot().status).toMatchObject({ live: false, connection: 'stopped' })
    expect(b.snapshot().coverage.limits.map((l) => l.kind)).toEqual(['capacity-limited'])
  })
})

describe('a read that fails part of the way through', () => {
  test('the pages read before the failure are applied, the failure is stated, and the next read loses nothing', async () => {
    const folder = logFolder()
    await writeRun(folder, 81)
    const route = recordsRoute(documentsOf(folder.repoDir))
    // Every request after the one numbered `failAt` fails until it is cleared.
    let calls = 0
    let failAt = Number.POSITIVE_INFINITY
    const fetchImpl: typeof route.fetchImpl = async (url, init) => {
      calls += 1
      if (calls >= failAt) throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' })
      return route.fetchImpl(url, init)
    }
    const factory: SourceFactory = (spec) =>
      createServerFeed({
        url: spec.kind === 'server' ? spec.url : '',
        readHeaders: READ_HEADERS,
        env: { VINAYA_LOG_READ_TOKEN: READ_VALUE },
        fetchImpl,
        pageSize: 2
      })
    const b = boot([serverRepository()], factory)
    await b.service.start()
    expect(tasksOf(b)).toEqual([81])

    // A backlog of more than one page arrives; the second page of the next read fails.
    await writeRun(folder, 82)
    await writeRun(folder, 83)
    const backlog = documentsOf(folder.repoDir).length - route.documents.length
    expect(backlog).toBeGreaterThan(2)
    route.documents = documentsOf(folder.repoDir)
    failAt = calls + 2
    await b.service.poll()
    const partial = b.snapshot().diagnostics.applied
    expect(b.snapshot().status).toEqual({
      live: false,
      connection: 'reconnecting',
      reason: 'the Log server could not be reached (ECONNRESET).'
    })

    // The route answers again: every record of the backlog ends on the board, none applied twice.
    failAt = Number.POSITIVE_INFINITY
    await b.service.poll()
    expect(b.snapshot().status.connection).toBe('live')
    expect(tasksOf(b)).toEqual([81, 82, 83])
    expect(b.snapshot().diagnostics.applied).toBeGreaterThan(partial)

    // The same records read in one clean pass give the same tasks and the same count applied.
    const clean = boot([serverRepository()], serverSource(recordsRoute(documentsOf(folder.repoDir))))
    await clean.service.start()
    expect(b.snapshot().diagnostics.applied).toBe(clean.snapshot().diagnostics.applied)
  })

  test('a redirect from the records route is refused, never followed with the read credential', async () => {
    const route = recordsRoute([])
    const inits: unknown[] = []
    const b = boot(
      [serverRepository()],
      createRealSourceFactory({
        env: { VINAYA_LOG_READ_TOKEN: READ_VALUE },
        fetchImpl: async (url, init) => {
          inits.push(init)
          return route.fetchImpl(url, init)
        }
      })
    )
    await b.service.start()
    expect(inits.length).toBeGreaterThan(0)
    for (const init of inits) expect(init).toMatchObject({ redirect: 'error' })
  })
})

describe('a record keeps the time it was recorded, never later than the clock', () => {
  const nanos = (ms: number) => String(BigInt(ms) * 1_000_000n)

  /** A feed that opens empty and hands, on its next pull, the records of a real run with the given recorded times. */
  async function lateFeed(timeOf: (index: number) => number | null): Promise<SourceFactory> {
    const folder = logFolder()
    await writeRun(folder, 91)
    const real = await createFolderFeed({ repoDir: folder.repoDir }).open()
    const records = real.records.map((record, index) => {
      const at = timeOf(index)
      return at === null ? { ...record, time: '0' } : { ...record, time: nanos(at) }
    })
    let pulled = false
    const feed: RecordFeed = {
      kind: 'folder',
      open: async () => ({ records: [], gaps: [], startPosition: null, limits: [] }),
      pull: async () => {
        if (pulled) return { records: [], gaps: [] }
        pulled = true
        return { records, gaps: [] }
      }
    }
    return () => feed
  }

  test('records followed late keep their recorded time, so the last sign is not the receipt time', async () => {
    const now = Date.now()
    const recorded = now - 20 * 60_000
    const b = boot([folderRepository('/unused')], await lateFeed(() => recorded), { now })
    await b.service.start()
    const task = b.snapshot().picture.tasks[0]
    expect(task?.lastSign).toBe(recorded)
    expect(task?.feed.every((line) => line.at === recorded)).toBe(true)
  })

  test('a record from a clock ahead of the Brain is capped at the Brain clock', async () => {
    const now = Date.now()
    const b = boot([folderRepository('/unused')], await lateFeed(() => now + 3_600_000), { now })
    await b.service.start()
    await b.service.poll()
    expect(b.snapshot().picture.tasks[0]?.lastSign).toBe(now)
  })

  test('a followed record with no readable time takes the receipt time', async () => {
    const now = Date.now()
    const b = boot([folderRepository('/unused')], await lateFeed(() => null), { now })
    await b.service.start()
    await b.service.poll()
    expect(b.snapshot().picture.tasks[0]?.lastSign).toBe(now)
  })
})

describe('the feeds themselves', () => {
  test('a server feed never asks for more than the route serves per page and reads on from its next position', async () => {
    const folder = logFolder()
    await writeRun(folder, 71)
    await writeRun(folder, 72)
    const route = recordsRoute(documentsOf(folder.repoDir))
    const feed = createServerFeed({
      url: OTLP_URL,
      readHeaders: READ_HEADERS,
      env: { VINAYA_LOG_READ_TOKEN: READ_VALUE },
      fetchImpl: route.fetchImpl,
      pageSize: 2
    })
    const opening = await feed.open()
    expect(opening.records.length).toBeGreaterThan(0)
    const afters = route.calls.slice(1).map((c) => c.after)
    expect(afters).toEqual(afters.map((_, i) => i * 2))
    expect(route.calls.every((c) => c.limit <= 2)).toBe(true)
  })
})
