import { afterAll, describe, expect, test } from 'bun:test'
import { appendFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ATTRIBUTE_NAMES as A, EVENT_NAMES as E, SPAN_NAMES as S } from '@attalabs/vinaya-log-sdk/catalogue'
import { traceIdFor } from '@attalabs/vinaya-log-sdk/ids'
import { runStats, type StatsDeps, type StatsPlace } from '../src/commands/stats'

const root = mkdtempSync(join(tmpdir(), 'stats-command-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))
let counter = 0

const TOKEN = 'secret-read-token-value'
const NS = 1_000_000_000n
const at = (seconds: number): string => (BigInt(seconds) * NS).toString()
const str = (key: string, value: string) => ({ key, value: { stringValue: value } })
const num = (key: string, value: number) => ({ key, value: { intValue: String(value) } })
const stamp = (seq: number, provenance = 'governed') => [
  num(A.seq, seq),
  str(A.writerId, 'w1'),
  str(A.eventId, `w1:${seq}`),
  str(A.provenance, provenance)
]

function startedDocument(runId: string, extra: ReturnType<typeof str>[] = [], provenance = 'governed') {
  return {
    resourceLogs: [
      {
        resource: { attributes: [] },
        scopeLogs: [
          {
            logRecords: [
              {
                eventName: E.runStarted,
                traceId: traceIdFor(runId),
                spanId: 'a'.repeat(16),
                timeUnixNano: at(10),
                attributes: [str(A.runId, runId), ...extra, ...stamp(0, provenance)]
              }
            ]
          }
        ]
      }
    ]
  }
}

function runSpanDocument(runId: string, extra: ReturnType<typeof str>[] = [], provenance = 'governed') {
  return {
    resourceSpans: [
      {
        resource: { attributes: [] },
        scopeSpans: [
          {
            spans: [
              {
                name: S.run,
                traceId: traceIdFor(runId),
                spanId: 'a'.repeat(16),
                startTimeUnixNano: at(10),
                endTimeUnixNano: at(20),
                attributes: [str(A.runId, runId), str(A.runOutcome, 'merged'), ...extra, ...stamp(1, provenance)]
              }
            ]
          }
        ]
      }
    ]
  }
}

function writeCopy(folder: string, runId: string, signal: 'logs' | 'traces', document: unknown): void {
  appendFileSync(join(folder, `${runId}~w1~000000000000.${signal}.jsonl`), `${JSON.stringify(document)}\n`)
}

type Harness = {
  deps: StatsDeps
  place: StatsPlace
  out: string[]
  err: string[]
  requests: { url: string; authorization: string | undefined }[]
}

/** A temporary folder pair, a fake records route holding `served` runs, and the command's dependencies. */
function harness(
  options: { served?: string[]; env?: NodeJS.ProcessEnv; readHeaders?: Record<string, string> | null } = {}
) {
  const base = join(root, `case-${counter++}`)
  const folder = join(base, 'logs')
  mkdirSync(folder, { recursive: true })
  const records = (options.served ?? []).flatMap((runId) => [
    { kind: 'started', traceId: traceIdFor(runId), record: startedDocument(runId) },
    { kind: 'span', traceId: traceIdFor(runId), record: runSpanDocument(runId) }
  ])
  const requests: Harness['requests'] = []
  const fetch: StatsDeps['fetch'] = async (input, init) => {
    const headers = (init?.headers ?? {}) as Record<string, string>
    requests.push({ url: input, authorization: headers.authorization })
    if (options.env?.READ_TOKEN === 'unreachable') throw new Error('connect ECONNREFUSED')
    if (headers.authorization !== `Bearer ${TOKEN}`) return new Response('{"error":"unauthorized"}', { status: 401 })
    const url = new URL(input)
    const after = Number(url.searchParams.get('after'))
    const run = url.searchParams.get('run')
    const matching = records
      .map((stored, index) => ({ stored, seq: index + 1 }))
      .filter(({ stored, seq }) => seq > after && (run === null || stored.traceId === traceIdFor(run)))
    const next = matching.at(-1)?.seq ?? after
    return new Response(
      matching
        .map(({ stored, seq }) => `${JSON.stringify({ seq, kind: stored.kind, record: stored.record })}\n`)
        .join(''),
      { headers: { 'vinaya-log-next-after': String(next), 'vinaya-log-last-seq': String(records.length) } }
    )
  }
  const readHeaders =
    options.readHeaders === null
      ? undefined
      : (options.readHeaders ?? { authorization: 'Bearer ' + '$' + '{READ_TOKEN}' })
  const place: StatsPlace = {
    folder,
    storeDir: join(base, 'statistics'),
    server: { recordsUrl: 'https://log.example/v1/repos/o/r/otlp/records', readHeaders }
  }
  const out: string[] = []
  const err: string[] = []
  const deps: StatsDeps = {
    place: async () => place,
    env: options.env ?? { READ_TOKEN: TOKEN },
    fetch,
    stdout: (text) => void out.push(text),
    stderr: (text) => void err.push(text)
  }
  return { deps, place, out, err, requests } satisfies Harness
}

describe('vinaya stats', () => {
  test('prints the twelve answers from the local copy and the server, each with its coverage', async () => {
    const h = harness({ served: ['run-server'] })
    writeCopy(h.place.folder, 'run-local', 'logs', startedDocument('run-local'))
    writeCopy(h.place.folder, 'run-local', 'traces', runSpanDocument('run-local'))

    expect(await runStats([], h.deps)).toBe(0)
    const text = h.out.join('')
    expect(text).toContain('Collected 2 runs (2 added')
    expect((text.match(/^Question \d+:/gm) ?? []).length).toBe(10)
    expect((text.match(/^ {2}coverage: /gm) ?? []).length).toBe(12 * 2)
    expect(text).toMatch(/unknown \(/)
    expect(h.requests.length).toBeGreaterThan(0)
    expect(h.err.join('')).toBe('')
    expect(text).not.toContain(TOKEN)
  })

  test('the text and --json hold the figures of the Advisor answer', async () => {
    const h = harness({ readHeaders: null })
    const work = [str(A.workRef, '7')]
    writeCopy(h.place.folder, 'run-advice', 'logs', startedDocument('run-advice', work))
    writeCopy(h.place.folder, 'run-advice', 'traces', runSpanDocument('run-advice', work))
    let seq = 10
    const record = (eventName: string, key: string, extra: (ReturnType<typeof str> | ReturnType<typeof num>)[]) => ({
      eventName,
      traceId: traceIdFor('run-advice'),
      spanId: 'a'.repeat(16),
      timeUnixNano: at(seq),
      attributes: [num(A.adviceIssue, 7), num(A.roundNumber, 1), str(A.questionKey, key), ...extra, ...stamp(seq++)]
    })
    const one = str(A.adviceId, 'advice-1')
    const spent = [
      str(A.codingAgent, 'claude'),
      str(A.requestModel, 'opus'),
      num(A.adviceDurationMs, 60_000),
      num(A.adviceInputTokens, 1000),
      num(A.adviceOutputTokens, 200)
    ]
    writeCopy(h.place.folder, 'run-advice', 'logs', {
      resourceLogs: [
        {
          resource: { attributes: [] },
          scopeLogs: [
            {
              logRecords: [
                record(E.adviceAsked, 'k1', [one]),
                record(E.adviceAnswered, 'k1', [one, str(A.adviceOutcome, 'ruling'), ...spent]),
                record(E.adviceChecked, 'k1', [one, str(A.adviceOutcome, 'holds'), ...spent]),
                record(E.adviceNotAsked, 'k2', [str(A.reason, 'daily_limit')])
              ]
            }
          ]
        }
      ]
    })

    expect(await runStats(['--json'], h.deps)).toBe(0)
    const { advisor } = JSON.parse(h.out.join(''))
    const figures = advisor.questions.value
    expect([figures.total.count, figures.asked.count, figures.ready.count]).toEqual([2, 1, 1])
    expect(figures.notAskedByReason).toMatchObject([{ reason: 'daily_limit', count: 1 }])
    expect(figures.readyWithoutDecision.count).toBe(1)
    expect(figures.use).toMatchObject([
      { session: 'advisor', agent: 'claude', model: 'opus', sessions: 1, durationMs: { value: 60_000 } },
      { session: 'checker', agent: 'claude', model: 'opus', sessions: 1, inputTokens: { value: 1000 } }
    ])

    h.out.length = 0
    expect(await runStats([], h.deps)).toBe(0)
    const text = h.out.join('')
    const block = text.slice(text.indexOf('Does the Advisor help?'), text.indexOf('== Workflow'))
    for (const line of [
      'total:\n      count: 2',
      'asked:\n      count: 1',
      'reason: daily_limit',
      'outcome: ruling',
      'outcome: holds',
      'readyWithoutDecision:\n      count: 1',
      'durationMs: 60000',
      'outputTokens: 200'
    ])
      expect(block).toContain(line)
  })

  test('a period without a question says that none was recorded', async () => {
    const h = harness({ served: ['run-server'] })
    expect(await runStats([], h.deps)).toBe(0)
    expect(h.out.join('')).toContain(
      'Does the Advisor help?\n  questions: unknown (no question to the Advisor was recorded)'
    )
  })

  test('--json prints one object keyed by question', async () => {
    const h = harness({ served: ['run-server'] })
    expect(await runStats(['--json'], h.deps)).toBe(0)
    const parsed = JSON.parse(h.out.join('')) as Record<string, { coverage: { runsRead: number } }>
    expect(Object.keys(parsed)).toEqual([
      'q1',
      'q2',
      'q3',
      'q4',
      'q5',
      'q6',
      'q7',
      'q8',
      'q9',
      'q10',
      'confidence',
      'advisor',
      'byWorkflow',
      'batches'
    ])
    expect(parsed.q1?.coverage.runsRead).toBe(1)
  })

  test('the answers are printed over all runs and once per workflow; --json adds them under byWorkflow', async () => {
    const h = harness({ readHeaders: null })
    const runs: [string, ReturnType<typeof str>[], string][] = [
      ['run-vibe', [str(A.workflowName, 'vibe')], 'reported'],
      ['run-loop', [], 'governed'],
      ['run-sp', [str(A.workflowName, 'superpowers')], 'reported'],
      ['run-session', [], 'reported']
    ]
    for (const [id, extra, provenance] of runs) {
      writeCopy(h.place.folder, id, 'logs', startedDocument(id, extra, provenance))
      writeCopy(h.place.folder, id, 'traces', runSpanDocument(id, extra, provenance))
    }

    expect(await runStats([], h.deps)).toBe(0)
    const text = h.out.join('')
    expect((text.match(/^Question \d+:/gm) ?? []).length).toBe(10)
    for (const name of ['session', 'superpowers', 'vibe', 'vinaya-loop']) {
      expect(text).toContain(`== Workflow ${name} (1 runs) ==`)
      expect((text.match(new RegExp(`^\\[${name}\\] Question \\d+:`, 'gm')) ?? []).length).toBe(10)
    }
    expect((text.match(/^ {2}coverage: /gm) ?? []).length).toBe(12 * 5)

    h.out.length = 0
    expect(await runStats(['--json'], h.deps)).toBe(0)
    const parsed = JSON.parse(h.out.join('')) as Record<string, { coverage: { runsRead: number } }>
    expect(Object.keys(parsed)).toEqual([
      'q1',
      'q2',
      'q3',
      'q4',
      'q5',
      'q6',
      'q7',
      'q8',
      'q9',
      'q10',
      'confidence',
      'advisor',
      'byWorkflow',
      'batches'
    ])
    const by = parsed.byWorkflow as unknown as Record<string, Record<string, { coverage: { runsRead: number } }>>
    expect(Object.keys(by)).toEqual(['session', 'superpowers', 'vibe', 'vinaya-loop'])
    expect(parsed.q1?.coverage.runsRead).toBe(4)
    expect(by.vibe?.q1?.coverage.runsRead).toBe(1)
    expect(Object.keys(by.vibe ?? {})).toEqual(
      Object.keys(parsed).filter((key) => key !== 'byWorkflow' && key !== 'batches')
    )
  })

  test('the forge is synced before collecting, its new facts counted in the header; --local skips it', async () => {
    const h = harness({ served: [] })
    const synced: StatsPlace[] = []
    h.deps.syncForge = async (place) => {
      synced.push(place)
      return [{ runId: 'run-local', pr: 7, wrote: ['change.opened', 'checks.ci green'] }]
    }
    expect(await runStats([], h.deps)).toBe(0)
    expect(synced).toEqual([h.place])
    expect(h.out.join('')).toContain('2 pull request facts were brought from the forge.')
    expect(await runStats(['--local'], h.deps)).toBe(0)
    expect(synced).toHaveLength(1)
  })

  test('a forge sync that fails is named and the answers still come from the store', async () => {
    const h = harness({ served: [] })
    h.deps.syncForge = async () => {
      throw new Error('gh is not installed')
    }
    expect(await runStats([], h.deps)).toBe(0)
    expect(h.err.join('')).toContain('vinaya stats: the forge could not be read — gh is not installed')
    expect(h.out.join('')).toContain('Collected 0 runs')
  })

  test('--local makes no request', async () => {
    const h = harness({ served: ['run-server'] })
    writeCopy(h.place.folder, 'run-local', 'logs', startedDocument('run-local'))
    expect(await runStats(['--local'], h.deps)).toBe(0)
    expect(h.requests).toEqual([])
    expect(h.out.join('')).toContain('Collected 1 runs')
  })

  test('a refused credential names the variable, never its value, answers from the store and exits 0', async () => {
    const h = harness({ served: ['run-server'], env: { READ_TOKEN: 'wrong-value-123' } })
    writeCopy(h.place.folder, 'run-local', 'logs', startedDocument('run-local'))
    writeCopy(h.place.folder, 'run-local', 'traces', runSpanDocument('run-local'))
    expect(await runStats([], h.deps)).toBe(0)
    const line = h.err.join('')
    expect(line).toContain('READ_TOKEN')
    expect(line.trim().split('\n').length).toBe(1)
    expect(line).not.toContain('wrong-value-123')
    expect(line).not.toContain(TOKEN)
    expect(h.out.join('')).toContain('the store holds 1')
  })

  test('an unreachable server prints one line and still answers with exit 0', async () => {
    const h = harness({ env: { READ_TOKEN: 'unreachable' } })
    expect(await runStats([], h.deps)).toBe(0)
    expect(h.err.join('').trim().split('\n').length).toBe(1)
    expect(h.err.join('')).toContain('could not be reached')
    expect((h.out.join('').match(/^Question \d+:/gm) ?? []).length).toBe(10)
  })

  test('no configured read headers skips the server with one line', async () => {
    const h = harness({ readHeaders: null })
    expect(await runStats([], h.deps)).toBe(0)
    expect(h.requests).toEqual([])
    expect(h.err.join('')).toContain('logs.readHeaders')
  })

  test('a store that cannot be written exits 1 naming its folder', async () => {
    const h = harness()
    writeCopy(h.place.folder, 'run-local', 'logs', startedDocument('run-local'))
    // A file where the store's folder should be.
    appendFileSync(h.place.storeDir, 'not a folder')
    expect(await runStats(['--local'], h.deps)).toBe(1)
    expect(h.err.join('')).toContain(h.place.storeDir)
  })

  test('folders that cannot be resolved exit 1 with one line', async () => {
    const h = harness()
    const deps: StatsDeps = {
      ...h.deps,
      place: async () => {
        throw new Error('config is not JSON')
      }
    }
    expect(await runStats([], deps)).toBe(1)
    expect(h.err.join('')).toContain('config is not JSON')
  })

  test('an unknown argument exits 1 with the usage', async () => {
    const h = harness()
    expect(await runStats(['--bogus'], h.deps)).toBe(1)
    expect(h.err.join('')).toContain('usage: vinaya stats [--json] [--local] [--sweep [--dry-run]]')
  })

  test('--sweep runs the sweep after collecting and prints what it closed and left', async () => {
    const h = harness({ served: ['r1'] })
    const calls: { dryRun: boolean; server: boolean }[] = []
    const deps: StatsDeps = {
      ...h.deps,
      sweep: async (_place, server, dryRun) => {
        calls.push({ dryRun, server: server !== undefined })
        return {
          closed: [{ runId: 'old', workRef: '7', outcome: 'stopped', rule: 'continued as run new' }],
          left: [{ runId: 'waiting', why: 'paused, waiting for a ruling' }],
          failed: [],
          delivery: 'sent 4 line(s) to the Log server, set aside 0, failed 0'
        }
      }
    }
    expect(await runStats(['--sweep', '--dry-run'], deps)).toBe(0)
    expect(calls).toEqual([{ dryRun: true, server: true }])
    const out = h.out.join('')
    expect(out).toContain('Would close 1 open runs; left 1 open; 0 failed.')
    expect(out).toContain('would close old (work 7): stopped, continued as run new')
    expect(out).toContain('left waiting: paused, waiting for a ruling')
    expect(out).toContain("The closed runs' ends: sent 4 line(s) to the Log server, set aside 0, failed 0.")
  })

  test('--dry-run alone, or --sweep with no sweep to run, exits 1', async () => {
    const h = harness()
    expect(await runStats(['--dry-run'], h.deps)).toBe(1)
    expect(h.err.join('')).toContain('--dry-run goes with --sweep')
    expect(await runStats(['--sweep'], h.deps)).toBe(1)
    expect(h.err.join('')).toContain('--sweep is not available here.')
  })
})

/** One event of a batch, written under the batch's id as its run id. */
function batchDocument(seq: number, name: string, extra: ReturnType<typeof str>[] = []) {
  return {
    resourceLogs: [
      {
        resource: { attributes: [] },
        scopeLogs: [
          {
            logRecords: [
              {
                eventName: name,
                traceId: traceIdFor('batch-1'),
                spanId: 'a'.repeat(16),
                timeUnixNano: at(seq),
                attributes: [
                  str(A.runId, 'batch-1'),
                  str(A.batchId, 'batch-1'),
                  str(A.batchTranche, 'demo-v1'),
                  ...extra,
                  ...stamp(seq)
                ]
              }
            ]
          }
        ]
      }
    ]
  }
}

describe('vinaya stats: batches', () => {
  test('the block and the JSON key show the batches, the refused starts and what held tasks back', async () => {
    const h = harness({ readHeaders: null })
    const waiting = (task: string, reason: string) => [str(A.batchTaskNumber, task), str(A.reason, reason)]
    const documents = [
      batchDocument(1, E.batchStarted),
      batchDocument(2, E.batchStartRefused, [str(A.reason, 'Task 3 (Issue #9): precondition')]),
      batchDocument(3, E.batchStartRefused, [str(A.reason, 'Task 3 (Issue #9): precondition')]),
      batchDocument(4, E.batchTaskWaiting, waiting('1', 'required commit status ci/x is failure')),
      batchDocument(5, E.batchTaskWaiting, waiting('2', 'required commit status ci/x is failure; check lint is queued'))
    ]
    for (const document of documents) writeCopy(h.place.folder, 'batch-1', 'logs', document)

    expect(await runStats([], h.deps)).toBe(0)
    const text = h.out.join('')
    expect(text).toContain('Collected 0 runs (0 added, 0 unfinished, 0 with no run start); the store holds 0.')
    expect(text).toContain('  read: 1\n  ended: 0\n')
    expect(text).toContain('    precondition: 2 refusals, 1 task\n')
    expect(text).toContain('    commit status ci/x: 2 tasks\n    check lint: 1 task\n')
    expect(text).toContain('demo-v1 batch-1: started 1970-01-01T00:00:01.000Z, ended unknown')

    h.out.length = 0
    expect(await runStats(['--json'], h.deps)).toBe(0)
    const parsed = JSON.parse(h.out.join('')) as { batches: unknown; q1: { coverage: { runsRead: number } } }
    expect(parsed.batches).toMatchObject({
      batches: 1,
      ended: 0,
      refusedStarts: { precondition: { refusals: 2, tasks: 1 } },
      heldBack: [
        { type: 'status', name: 'ci/x', tasks: 2 },
        { type: 'check', name: 'lint', tasks: 1 }
      ]
    })
    expect(parsed.q1.coverage.runsRead).toBe(0)
  })

  test('a store with no batch prints that none were read', async () => {
    const h = harness({ readHeaders: null })
    expect(await runStats([], h.deps)).toBe(0)
    expect(h.out.join('')).toContain('Batches: none were read.')
  })
})
