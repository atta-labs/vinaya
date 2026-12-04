import { afterEach, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { sendLocalCopy, type SendLocalCopyOptions } from '../src/sender/send.js'

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function fixture() {
  const folder = mkdtempSync(join(tmpdir(), 'otlp-recovery-'))
  roots.push(folder)
  const dir = join(folder, 'acme-repo')
  mkdirSync(dir)
  const options = { folder, repository: 'acme/repo', url: 'https://collector.example/base' }
  const observed = new Set<string>()
  const fetch: NonNullable<SendLocalCopyOptions['fetch']> = async (_url, init) => {
    observed.add(String(init.body))
    return new Response()
  }
  function segment(index: number, ...records: string[]) {
    const name = `run~writer~${String(index).padStart(12, '0')}.${index % 2 === 0 ? 'traces' : 'logs'}.jsonl`
    const path = join(dir, name)
    writeFileSync(path, `${records.join('\n')}\n`)
    return path
  }
  return { options, fetch, observed, segment }
}

const trace = '{"resourceSpans":[{"scopeSpans":[{"spans":[{"traceId":"f00d","spanId":"beef"}]}]}]}'
const event =
  '{"resourceLogs":[{"scopeLogs":[{"logRecords":[{"attributes":[{"key":"vinaya.event.id","value":{"stringValue":"event1"}}]}]}]}]}'

test('a staged copy left beside its sent receipt is deleted and not posted again', async () => {
  const { options, fetch, segment } = fixture()
  segment(0, trace)
  const state = join(options.folder, 'acme-repo', '.otlp-delivery')
  const failing: NonNullable<SendLocalCopyOptions['fetch']> = async () => new Response(null, { status: 503 })
  await sendLocalCopy({ ...options, fetch: failing })
  const pending = readdirSync(state).filter((name) => name.endsWith('.pending'))
  expect(pending).toHaveLength(1)
  const bytes = readFileSync(join(state, pending[0] as string))
  expect((await sendLocalCopy({ ...options, fetch })).sent).toBe(1)
  expect(readdirSync(state).filter((name) => name.endsWith('.pending'))).toEqual([])
  // A kill between the receipt and the delete leaves the copy beside its receipt.
  writeFileSync(join(state, pending[0] as string), bytes)
  const refuse: NonNullable<SendLocalCopyOptions['fetch']> = async () => {
    throw new Error('no record should be posted')
  }
  expect(await sendLocalCopy({ ...options, fetch: refuse })).toEqual({ sent: 0, setAside: [], failures: [] })
  const names = readdirSync(state)
  expect(names.filter((name) => name.endsWith('.pending'))).toEqual([])
  expect(names.filter((name) => name.endsWith('.sent'))).toHaveLength(1)
})

test.each(['before', 'during', 'after', 'between the answer and its receipt for'])(
  'recovers after a sender is killed %s a request',
  async (phase) => {
    const { options, fetch, segment, observed } = fixture()
    segment(0, trace, trace.replace('beef', 'cafe'))
    segment(1, event)
    const moduleUrl = new URL('../src/sender/send.ts', import.meta.url).href
    const child = Bun.spawn(
      [
        process.execPath,
        '-e',
        `import { writeSync } from 'node:fs';
       import { sendLocalCopy } from ${JSON.stringify(moduleUrl)};
       const phase = ${JSON.stringify(phase)};
       let requests = 0;
       await sendLocalCopy({ ...${JSON.stringify(options)}, fetch: async (_url, init) => {
         if (phase === 'before') process.kill(process.pid, 'SIGKILL');
         if (phase === 'after' && requests++ > 0) process.kill(process.pid, 'SIGKILL');
         writeSync(1, init.body + '\\n');
         if (phase === 'during') process.kill(process.pid, 'SIGKILL');
         if (phase.startsWith('between')) queueMicrotask(() => process.kill(process.pid, 'SIGKILL'));
         return new Response();
       }});`
      ],
      { stdout: 'pipe', stderr: 'inherit' }
    )
    const output = await new Response(child.stdout).text()
    await child.exited
    expect(child.signalCode).toBe('SIGKILL')
    for (const record of output.trim().split('\n').filter(Boolean)) observed.add(record)
    expect((await sendLocalCopy({ ...options, fetch })).failures).toEqual([])
    expect(observed).toEqual(new Set([trace, trace.replace('beef', 'cafe'), event]))
  }
)

test('a send stopped by its deadline keeps its receipts and the next send delivers the rest once', async () => {
  const { options, segment } = fixture()
  const records = Array.from({ length: 12 }, (_, index) => trace.replace('beef', `be${String(index).padStart(2, '0')}`))
  for (let index = 0; index < 4; index++) segment(index, ...records.slice(index * 3, index * 3 + 3))
  const answered = new Set<string>()
  let requests = 0
  const stopped = await sendLocalCopy({
    ...options,
    deadline: Date.now() + 500,
    fetch: async (_url, init) => {
      if (requests++ >= 3) return new Promise<Response>(() => {})
      answered.add(String(init.body))
      return new Response()
    }
  })
  expect(stopped.sent).toBe(3)
  expect(stopped.failures.some(({ reason }) => reason === 'deadline reached')).toBe(true)

  const rest: string[] = []
  const next = await sendLocalCopy({
    ...options,
    fetch: async (_url, init) => {
      rest.push(String(init.body))
      return new Response()
    }
  })
  expect(next).toEqual({ sent: 9, setAside: [], failures: [] })
  expect(rest.filter((body) => answered.has(body))).toEqual([])
  expect(new Set([...answered, ...rest])).toEqual(new Set(records))
  expect(rest).toHaveLength(9)
})

test('retries staged records after their source segment is removed', async () => {
  const { options, fetch, segment, observed } = fixture()
  const source = segment(0, trace)
  const first = await sendLocalCopy({ ...options, fetch: async () => new Response(null, { status: 503 }) })
  expect(first.failures.map(({ reason }) => reason)).toEqual(['HTTP 503'])
  unlinkSync(source)
  expect((await sendLocalCopy({ ...options, fetch })).sent).toBe(1)
  expect(observed).toEqual(new Set([trace]))
})

test('reports a missing writer segment and still sends the later segment', async () => {
  const { options, fetch, segment, observed } = fixture()
  const missing = segment(0, trace)
  segment(1, event)
  unlinkSync(missing)
  const result = await sendLocalCopy({ ...options, fetch })
  expect(result.sent).toBe(1)
  expect(result.failures).toEqual([
    expect.objectContaining({
      file: expect.stringContaining('run~writer~000000000000'),
      reason: 'lost segment from writer writer (a pattern: the signal is unknown)'
    })
  ])
  expect(observed).toEqual(new Set([event]))
  expect((await sendLocalCopy({ ...options, fetch })).failures).toEqual(result.failures)
})

test('overlapping sends leave continuing segments eligible after old files are deleted', async () => {
  const { options, fetch, segment, observed } = fixture()
  const old = segment(0, trace)
  const entered = Promise.withResolvers<void>()
  const resume = Promise.withResolvers<void>()
  const first = sendLocalCopy({
    ...options,
    fetch: async (url, init) => {
      entered.resolve()
      await resume.promise
      return fetch(url, init)
    }
  })
  await entered.promise
  const continuing = segment(1, event)
  const second = await sendLocalCopy({ ...options, fetch })
  expect(second.sent).toBe(2)
  unlinkSync(old)
  unlinkSync(continuing)
  const finalTrace = trace.replace('beef', 'cafe')
  segment(2, finalTrace)
  resume.resolve()
  expect((await first).failures).toEqual([])
  expect((await sendLocalCopy({ ...options, fetch })).sent).toBe(1)
  expect(observed).toEqual(new Set([trace, event, finalTrace]))
})
