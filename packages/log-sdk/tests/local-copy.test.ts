import { expect, spyOn, test } from 'bun:test'
import {
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import * as fsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { connect } from '../src/index.js'
import { cleanLocalCopy, resetCleanedFolders } from '../src/local-copy/file-exporters.js'
import { deliveryStateOf, FINISHED_FILES, sendLocalCopy } from '../src/sender/send.js'

type Attribute = { key: string; value: { stringValue?: string; intValue?: number | string } }
type RecordData = {
  name?: string
  eventName?: string
  kind?: number
  traceId: string
  spanId: string
  timeUnixNano?: string
  startTimeUnixNano?: string
  attributes: Attribute[]
}
type Document = {
  resourceLogs?: { resource: { attributes: Attribute[] }; scopeLogs: { logRecords: RecordData[] }[] }[]
  resourceSpans?: { resource: { attributes: Attribute[] }; scopeSpans: { spans: RecordData[] }[] }[]
}

test('the local copy is synchronous OTLP JSON in record order', () => {
  const runtimeDir = mkdtempSync(join(tmpdir(), 'log-sdk-local-'))
  const folder = join(runtimeDir, 'logs', 'acme-widgets')
  const fetch = spyOn(globalThis, 'fetch').mockImplementation(
    Object.assign(
      () => {
        throw new Error('unexpected network call')
      },
      { preconnect: globalThis.fetch.preconnect }
    )
  )
  const errors: unknown[] = []
  try {
    const handle = connect({
      runId: 'run-1',
      repository: 'acme/widgets',
      repoRoot: join(runtimeDir, 'repo'),
      runtimeDir,
      destination: { url: 'https://collector.example' },
      processName: 'local-test',
      serviceVersion: 'test-version',
      onError: (error) => errors.push(error)
    })
    const read = () =>
      readdirSync(folder)
        .sort()
        .flatMap((file) => {
          expect(file).toStartWith(`run-1~${handle.writerId}~`)
          const text = readFileSync(join(folder, file), 'utf8')
          expect(text).toEndWith('\n')
          return text
            .trimEnd()
            .split('\n')
            .map((line) => {
              const doc = JSON.parse(line) as Document
              expect(Object.keys(doc)).toEqual([file.endsWith('.logs.jsonl') ? 'resourceLogs' : 'resourceSpans'])
              const groups = doc.resourceLogs ?? doc.resourceSpans ?? []
              expect(groups).toHaveLength(1)
              const group = groups[0]!
              expect(group.resource.attributes).toContainEqual({
                key: 'service.name',
                value: { stringValue: 'local-test' }
              })
              expect(group.resource.attributes).toContainEqual({
                key: 'service.version',
                value: { stringValue: 'test-version' }
              })
              const records =
                'scopeLogs' in group
                  ? group.scopeLogs.flatMap((scope) => scope.logRecords)
                  : group.scopeSpans.flatMap((scope) => scope.spans)
              expect(records).toHaveLength(1)
              const record = records[0]!
              expect(record.traceId).toBe(handle.traceId)
              expect(record.spanId).toMatch(/^[a-f0-9]{16}$/)
              expect(record.attributes).toContainEqual({
                key: 'vinaya.writer.id',
                value: { stringValue: handle.writerId }
              })
              expect(record.timeUnixNano ?? record.startTimeUnixNano).toMatch(/^\d+$/)
              if (record.name) expect(Number.isInteger(record.kind)).toBe(true)
              return [
                Number(record.attributes.find(({ key }) => key === 'vinaya.seq')?.value.intValue),
                record.eventName ?? record.name
              ]
            })
        })
    handle.run.started()
    expect(read()).toEqual([[1, 'vinaya.run.started']])
    handle.run.alive()
    expect(read()).toHaveLength(2)
    handle.run.ended()
    expect(read()).toHaveLength(3)
    handle.run.stageChanged({ to: 'done' })
    // One file per signal: the event after the span joins the events file, so record order is the sequence number.
    expect(readdirSync(folder).sort()).toEqual([
      `run-1~${handle.writerId}~000000000000.logs.jsonl`,
      `run-1~${handle.writerId}~000000000001.traces.jsonl`
    ])
    expect(read().sort(([a], [b]) => Number(a) - Number(b))).toEqual([
      [1, 'vinaya.run.started'],
      [2, 'vinaya.run.alive'],
      [3, 'invoke_workflow'],
      [4, 'vinaya.run.stage_changed']
    ])
    expect(errors).toEqual([])
    expect(fetch).not.toHaveBeenCalled()
  } finally {
    fetch.mockRestore()
    rmSync(runtimeDir, { recursive: true, force: true })
  }
})

test('recording off creates no local copy', () => {
  const runtimeDir = mkdtempSync(join(tmpdir(), 'log-sdk-off-'))
  try {
    const handle = connect({ runId: 'off', repoRoot: join(runtimeDir, 'repo'), runtimeDir, destination: false })
    handle.run.started()
    handle.run.alive()
    handle.run.ended()
    expect(existsSync(join(runtimeDir, 'logs'))).toBe(false)
  } finally {
    rmSync(runtimeDir, { recursive: true, force: true })
  }
})

test('opening a handle deletes old local-copy files once per process per folder', () => {
  const runtimeDir = mkdtempSync(join(tmpdir(), 'log-sdk-clean-'))
  const logs = join(runtimeDir, 'logs')
  const folder = join(logs, 'acme-widgets')
  const state = join(folder, '.otlp-delivery')
  const outside = join(runtimeDir, 'outside')
  try {
    mkdirSync(state, { recursive: true })
    mkdirSync(outside)
    const old = 'old~w1~000000000000.traces.jsonl'
    const recent = 'new~w1~000000000000.traces.jsonl'
    const line = '{"resourceSpans":[]}\n'
    writeFileSync(join(folder, old), line)
    writeFileSync(join(folder, recent), line)
    const { markers, lineKeys } = deliveryStateOf(old, Buffer.from(line))
    const receipts = [...markers, `${lineKeys[0]}.${'a'.repeat(64)}.sent`]
    for (const name of receipts) writeFileSync(join(state, name), String(Buffer.byteLength(line)))
    const keptMarker = deliveryStateOf(recent, Buffer.from(line)).markers[0] as string
    writeFileSync(join(state, keptMarker), 'x')
    const longAgo = new Date(Date.now() - 100 * 86_400_000)
    utimesSync(join(folder, old), longAgo, longAgo)
    for (const name of receipts) utimesSync(join(state, name), longAgo, longAgo)
    // Outside the folder: a sibling file, and a symbolic link in the folder pointing out of it.
    const beside = join(logs, 'beside~w1~000000000000.traces.jsonl')
    const target = join(outside, 'target~w1~000000000000.traces.jsonl')
    const linkName = 'link~w1~000000000000.traces.jsonl'
    writeFileSync(beside, line)
    writeFileSync(target, line)
    utimesSync(beside, longAgo, longAgo)
    utimesSync(target, longAgo, longAgo)
    symlinkSync(target, join(folder, linkName))

    const errors: unknown[] = []
    const open = () =>
      connect({
        runId: 'run-9',
        repository: 'acme/widgets',
        repoRoot: join(runtimeDir, 'repo'),
        runtimeDir,
        onError: (e) => errors.push(e)
      })
    resetCleanedFolders()
    const handle = open()
    handle.run.started()
    expect(existsSync(join(folder, old))).toBe(false)
    expect(existsSync(join(state, receipts[2]!))).toBe(true)
    for (const name of markers) expect(existsSync(join(state, name))).toBe(true)
    expect(existsSync(join(folder, recent))).toBe(true)
    expect(existsSync(join(state, keptMarker))).toBe(true)
    expect(readdirSync(folder).some((f) => f.startsWith(`run-9~${handle.writerId}~`))).toBe(true)
    expect(existsSync(beside)).toBe(true)
    expect(existsSync(target)).toBe(true)
    expect(lstatSync(join(folder, linkName)).isSymbolicLink()).toBe(true)

    // A second handle in the same process does not clean again.
    const second = 'again~w1~000000000000.logs.jsonl'
    writeFileSync(join(folder, second), line)
    utimesSync(join(folder, second), longAgo, longAgo)
    open()
    expect(existsSync(join(folder, second))).toBe(true)
    expect(errors).toEqual([])
  } finally {
    rmSync(runtimeDir, { recursive: true, force: true })
  }
})

test('cleaning expires an old segment and keeps both delivery receipts', async () => {
  const runtimeDir = mkdtempSync(join(tmpdir(), 'log-sdk-sent-'))
  const logs = join(runtimeDir, 'logs')
  const folder = join(logs, 'acme-widgets')
  try {
    mkdirSync(folder, { recursive: true })
    const name = 'sent~w1~000000000000.logs.jsonl'
    writeFileSync(join(folder, name), '{"resourceLogs":[]}\n{"resourceLogs":[]}\n')
    const report = await sendLocalCopy({
      folder: logs,
      repository: 'acme/widgets',
      url: 'https://collector.example',
      fetch: async () => new Response(null, { status: 200 })
    })
    expect(report.sent).toBe(2)
    const state = join(folder, '.otlp-delivery')
    expect(readdirSync(state).length).toBeGreaterThan(0)
    const longAgo = new Date(Date.now() - 100 * 86_400_000)
    utimesSync(join(folder, name), longAgo, longAgo)
    const [oldReceipt, recentReceipt] = readdirSync(state).filter((entry) => entry.endsWith('.sent'))
    utimesSync(join(state, oldReceipt!), longAgo, longAgo)
    resetCleanedFolders()
    connect({ runId: 'run-s', repository: 'acme/widgets', repoRoot: join(runtimeDir, 'repo'), runtimeDir })
    expect(existsSync(join(folder, name))).toBe(false)
    const { markers } = deliveryStateOf(name, Buffer.alloc(0))
    expect(readdirSync(state).sort()).toEqual([FINISHED_FILES, oldReceipt!, recentReceipt!, ...markers].sort())
  } finally {
    rmSync(runtimeDir, { recursive: true, force: true })
  }
})

test('connect reclaims old orphans and preserves receipts that a follow-up send still needs', async () => {
  const runtimeDir = mkdtempSync(join(tmpdir(), 'log-sdk-orphans-'))
  const logs = join(runtimeDir, 'logs')
  const repository = 'acme/widgets'
  const folder = join(logs, 'acme-widgets')
  const state = join(folder, '.otlp-delivery')
  const errors: unknown[] = []
  const open = (runId: string) =>
    connect({
      runId,
      repository,
      repoRoot: join(runtimeDir, 'repo'),
      runtimeDir,
      onError: (error) => errors.push(error)
    })
  const segment = (writer: string, index = '000000000000') => `run~${writer}~${index}.logs.jsonl`
  const old = new Date(Date.now() - 100 * 86_400_000)
  const age = (name: string) => utimesSync(join(state, name), old, old)
  const send = (deliver: (body: string) => number) =>
    sendLocalCopy({
      folder: logs,
      repository,
      url: 'https://collector.example',
      fetch: async (_url, init) => new Response(null, { status: deliver(String(init.body)) })
    })
  const writeSegment = (name: string, record: string, tail = '') => {
    const line = JSON.stringify({ record }) + '\n'
    const data = Buffer.from(line + tail)
    writeFileSync(join(folder, name), data)
    return { ...deliveryStateOf(name, data), line }
  }
  const active = open('active')
  try {
    active.run.stageChanged({ to: 'done' })
    const activeName = readdirSync(folder).find((name) => name.includes(active.writerId))!
    const activeState = deliveryStateOf(activeName, readFileSync(join(folder, activeName)))
    const orphan = writeSegment(segment('orphan'), 'orphan')
    const recent = writeSegment(segment('recent'), 'recent')
    const retained = writeSegment(segment('retained'), 'retained', '{')
    const staged = writeSegment(segment('retry'), 'retry')
    const deliveredWithPending = writeSegment(segment('delivered'), 'delivered')
    const rejected = writeSegment(segment('rejected'), 'rejected')
    const incomplete = writeSegment(segment('incomplete'), 'incomplete', '{')
    writeSegment(segment('sequence'), 'lower')
    const higherName = segment('sequence', '000000000002')
    const higher = writeSegment(higherName, 'higher')
    const gap = {
      file: join(folder, 'run~sequence~000000000001.{traces,logs}.jsonl'),
      reason: 'lost segment from writer sequence (a pattern: the signal is unknown)'
    }
    const first = await send((body) => (body.includes('"retry"') ? 503 : body.includes('"rejected"') ? 422 : 200))
    expect(first).toMatchObject({
      sent: 8,
      failures: expect.arrayContaining([gap, expect.objectContaining({ reason: 'HTTP 503' })]),
      setAside: [{ reason: 'HTTP 422' }]
    })

    const receipt = (entry: { lineKeys: string[] }) =>
      readdirSync(state).find((name) => name.startsWith(entry.lineKeys[0] + '.') && name.endsWith('.sent'))!
    const orphanReceipt = receipt(orphan)
    const recentReceipt = receipt(recent)
    const keptReceipts = [retained, activeState, deliveredWithPending].map(receipt)
    const pending = (entry: { lineKeys: string[] }) => entry.lineKeys[0] + '.logs.pending'
    const rejectedReceipt = rejected.lineKeys[0] + '.rejected.json'
    // Simulate a sender that stopped after writing its delivery receipt and before removing its staged payload.
    writeFileSync(join(state, pending(deliveredWithPending)), deliveredWithPending.line)
    const unknown = orphan.lineKeys[0] + '.foreign'
    const unusedDone = 'run~unused~000000000000.logs.done'
    const recentDone = 'run~unused~000000000000.traces.done'
    const retainedDone = retained.markers[1]!
    const target = join(runtimeDir, 'outside')
    const link = 'b'.repeat(64) + '.' + 'c'.repeat(64) + '.sent'
    const nonregular = 'd'.repeat(64) + '.' + 'e'.repeat(64) + '.sent'
    writeFileSync(join(state, unknown), 'keep')
    writeFileSync(join(state, unusedDone), '0')
    writeFileSync(join(state, recentDone), '0')
    rmSync(join(state, retained.markers[0]!))
    writeFileSync(join(state, retainedDone), '0')
    writeFileSync(join(folder, 'bunfig.toml'), 'invalid = [')
    writeFileSync(join(state, 'bunfig.toml'), 'invalid = [')
    writeFileSync(target, 'keep')
    symlinkSync(target, join(state, link))
    mkdirSync(join(state, nonregular))
    for (const name of [
      orphanReceipt,
      ...orphan.markers,
      ...keptReceipts,
      ...activeState.markers,
      ...incomplete.markers.filter((name) => existsSync(join(state, name))),
      ...higher.markers,
      pending(staged),
      pending(rejected),
      rejectedReceipt,
      unknown,
      unusedDone,
      retainedDone
    ])
      age(name)
    for (const writer of ['orphan', 'recent', 'retry', 'delivered', 'rejected', 'incomplete'])
      rmSync(join(folder, segment(writer)))
    rmSync(join(folder, higherName))

    const files = readdirSync(folder).sort()
    const summary = readFileSync(join(state, FINISHED_FILES), 'utf8')
    const posts: string[] = []
    resetCleanedFolders()
    const originalOpen = fsPromises.open
    let overlapped = false
    let summaryAfterCleanup: string | undefined
    const openFile = spyOn(fsPromises, 'open').mockImplementation(async (path, flags, mode) => {
      if (path === join(state, FINISHED_FILES) && !overlapped) {
        // The sender has listed the markers and is about to read its summary.
        overlapped = true
        open('cleanup')
        summaryAfterCleanup = readFileSync(join(state, FINISHED_FILES), 'utf8')
        rmSync(join(state, FINISHED_FILES))
      }
      return originalOpen(path, flags, mode)
    })
    const second = await send((body) => {
      posts.push(body)
      return 200
    }).finally(() => openFile.mockRestore())
    expect(overlapped).toBe(true)
    expect(summaryAfterCleanup).toBe(summary)
    expect(readdirSync(folder).sort()).toEqual(files)
    expect(existsSync(join(state, unusedDone))).toBe(false)
    for (const name of [
      orphanReceipt,
      recentReceipt,
      ...recent.markers,
      ...keptReceipts,
      ...activeState.markers,
      pending(rejected),
      rejectedReceipt,
      incomplete.markers[0]!,
      ...higher.markers,
      ...orphan.markers,
      recentDone,
      retainedDone,
      unknown
    ])
      expect(existsSync(join(state, name))).toBe(true)
    expect(lstatSync(join(state, link)).isSymbolicLink()).toBe(true)
    expect(lstatSync(join(state, nonregular)).isDirectory()).toBe(true)
    expect(readFileSync(target, 'utf8')).toBe('keep')
    expect(posts).toEqual([staged.line.trim()])
    expect(second.sent).toBe(1)
    expect(second.setAside).toEqual([])
    expect(second.failures).toHaveLength(2)
    expect(second.failures).toContainEqual(gap)
    expect(second.failures).toContainEqual({
      file: join(folder, segment('incomplete')),
      reason: 'lost segment from writer incomplete'
    })
    expect(existsSync(join(state, pending(deliveredWithPending)))).toBe(false)
    expect(errors).toEqual([])

    // An old segment belonging to the caller's own writer is still live.
    utimesSync(join(folder, activeName), old, old)
    resetCleanedFolders()
    expect(
      cleanLocalCopy({ folder: realpathSync(folder), keepDays: 90, now: Date.now(), keepWriterId: active.writerId })
    ).toBe(0)
    expect(existsSync(join(state, receipt(activeState)))).toBe(true)
  } finally {
    await active.shutdown()
    rmSync(runtimeDir, { recursive: true, force: true })
  }
})

test('retention leaves a symlinked delivery directory and its target alone', () => {
  const runtimeDir = mkdtempSync(join(tmpdir(), 'log-sdk-state-link-'))
  try {
    const folder = join(runtimeDir, 'logs', 'acme-widgets')
    const other = join(runtimeDir, 'other')
    const marker = join(other, 'run~unused~000000000000.logs.done')
    mkdirSync(folder, { recursive: true })
    mkdirSync(other)
    writeFileSync(marker, '0')
    const old = new Date(Date.now() - 100 * 86_400_000)
    utimesSync(marker, old, old)
    symlinkSync(other, join(folder, '.otlp-delivery'))

    resetCleanedFolders()
    connect({ runId: 'cleanup', repository: 'acme/widgets', repoRoot: join(runtimeDir, 'repo'), runtimeDir })

    expect(lstatSync(join(folder, '.otlp-delivery')).isSymbolicLink()).toBe(true)
    expect(readFileSync(marker, 'utf8')).toBe('0')
  } finally {
    rmSync(runtimeDir, { recursive: true, force: true })
  }
})

test('retention keeps an expired segment with a hard link and preserves its receipts', async () => {
  const runtimeDir = mkdtempSync(join(tmpdir(), 'log-sdk-unsafe-segment-'))
  const logs = join(runtimeDir, 'logs')
  const folder = join(logs, 'acme-widgets')
  const name = 'source~w1~000000000000.logs.jsonl'
  const source = join(folder, name)
  const state = join(folder, '.otlp-delivery')
  try {
    mkdirSync(folder, { recursive: true })
    writeFileSync(source, '{}\n')
    const orphan = 'orphan~w1~000000000000.logs.jsonl'
    writeFileSync(join(folder, orphan), '{}\n')
    const report = await sendLocalCopy({
      folder: logs,
      repository: 'acme/widgets',
      url: 'https://collector.example',
      fetch: async () => new Response(null, { status: 200 })
    })
    expect(report.sent).toBe(2)
    rmSync(join(folder, orphan))
    const receipts = readdirSync(state).filter((entry) => entry.endsWith('.sent'))
    const old = new Date(Date.now() - 100 * 86_400_000)
    utimesSync(source, old, old)
    for (const receipt of receipts) utimesSync(join(state, receipt), old, old)
    linkSync(source, join(runtimeDir, 'outside'))
    const errors: unknown[] = []
    resetCleanedFolders()
    connect({
      runId: 'cleanup',
      repository: 'acme/widgets',
      repoRoot: join(runtimeDir, 'repo'),
      runtimeDir,
      onError: (error) => errors.push(error)
    })
    expect(errors).toEqual([])
    for (const receipt of receipts) expect(existsSync(join(state, receipt))).toBe(true)
    expect(readFileSync(source, 'utf8')).toBe('{}\n')
  } finally {
    rmSync(runtimeDir, { recursive: true, force: true })
  }
})

test('a window passed to connect decides what is old', () => {
  const runtimeDir = mkdtempSync(join(tmpdir(), 'log-sdk-window-'))
  const folder = join(runtimeDir, 'logs', 'acme-widgets')
  try {
    mkdirSync(folder, { recursive: true })
    const name = 'mid~w1~000000000000.logs.jsonl'
    writeFileSync(join(folder, name), '{}\n')
    const tenDays = new Date(Date.now() - 10 * 86_400_000)
    utimesSync(join(folder, name), tenDays, tenDays)
    resetCleanedFolders()
    connect({ runId: 'run-w', repository: 'acme/widgets', repoRoot: join(runtimeDir, 'repo'), runtimeDir, keepDays: 5 })
    expect(existsSync(join(folder, name))).toBe(false)
  } finally {
    rmSync(runtimeDir, { recursive: true, force: true })
  }
})
