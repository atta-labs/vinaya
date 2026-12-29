import { afterEach, describe, expect, test } from 'bun:test'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { type CollectOptions, collectSummaries } from '@harness/kernel/telemetry/statistics/collect.ts'
import { createStatisticsStore } from '@harness/kernel/telemetry/statistics/store.ts'
import { known } from '@harness/kernel/telemetry/statistics/summary.ts'
import { type FindingsConfig, readFindings } from '@harness/kernel/telemetry/findings-live.ts'
import { decideProposal } from '@harness/workflow/tools/council/store.ts'
import type { FindingsAnswer } from '@vinaya/statistics'
import { findingsPlaceOf } from '../repositories.ts'
import { createStatisticsService } from '../statistics/service.ts'
import { createFindingsRoute, createProposalsRoute } from './route.ts'
import { type Checkout, call, checkout, collectElsewhere, daysBefore, keep, propose, run } from './test-store.ts'

const LIMITS: FindingsConfig = { minRuns: 2, count: 2, rounds: 2 }
/** Three runs inside seven days, one inside thirty, one older. */
const RUNS = [run(1, 0, '1'), run(2, 1, '2'), run(3, 2, '1'), run(4, 20, '3'), run(5, 60, '4')]

/** A header referencing a variable, as a configuration writes it. */
const bearer = (name: string) => `Bearer \${${name}}`

const made: Checkout[] = []
afterEach(() => {
  for (const one of made.splice(0)) one.remove()
})

async function setup(
  options: {
    config?: Record<string, unknown>
    env?: Record<string, string>
    runs?: typeof RUNS
    fetch?: (input: string, init?: RequestInit) => Promise<Response>
  } = {}
) {
  const env = options.env ?? {}
  const made1 = checkout({ findings: LIMITS, ...options.config }, env)
  made.push(made1)
  await keep(made1.place.storeDir, options.runs ?? RUNS)
  await createStatisticsStore(made1.place.storeDir).putStart({
    eventId: 'e1',
    at: daysBefore(0),
    action: 'task_start',
    target: 'issue:9',
    result: 'refused',
    kind: 'conflict'
  })
  const calls: CollectOptions[] = []
  const fetch = options.fetch ?? (async () => new Response(''))
  const statistics = createStatisticsService({
    repositories: [made1.repository],
    placeOf: () => made1.place,
    env,
    fetch,
    now: () => 0,
    collect: (collectOptions) => {
      calls.push(collectOptions)
      return collectSummaries(collectOptions)
    }
  })
  const route = createFindingsRoute({
    statistics,
    repositories: [made1.repository],
    placeOf: (repository) => findingsPlaceOf(repository)
  })
  const answer = async (query = '') => {
    const reply = await call(route, `/api/findings${query}`)
    expect(reply.status).toBe(200)
    return reply.json as FindingsAnswer
  }
  return { ...made1, statistics, calls, answer }
}

/** The findings of an answer without what the route adds to them, to compare with the command's. */
const bare = (answer: FindingsAnswer) =>
  answer.findings.map(
    ({ status, statusWords, cause, proposals, valid, state, linkedTasks, history, investigationsRead, ...finding }) =>
      finding
  )

async function commands(one: Awaited<ReturnType<typeof setup>>, recent: boolean, from?: string) {
  const live = await readFindings({
    place: async () => ({ folder: one.place.folder, storeDir: one.place.storeDir }),
    config: () => LIMITS,
    env: { NODE_ENV: 'test' },
    fetch: async () => new Response(''),
    filter: from === undefined ? {} : { from },
    recent
  })
  return JSON.parse(JSON.stringify(live.result))
}

describe('the findings route', () => {
  test('gives the findings, order and numbers of the command for seven days, thirty days and all runs', async () => {
    const one = await setup()
    for (const [query, recent, from] of [
      ['', true, undefined],
      ['?period=30d', false, daysBefore(30)],
      ['?period=all', false, undefined]
    ] as const) {
      const answer = await one.answer(query)
      const result = await commands(one, recent, from)
      expect(bare(answer)).toEqual(result.findings)
      expect(answer.findings.length).toBeGreaterThan(1)
      expect(answer.runsKept).toBe(result.coverage.runsKept)
      expect(answer.status).toBe(result.status)
      expect(answer.thresholds).toMatchObject({ minRuns: 2, pauses: 2, taskRounds: 2 })
    }
    expect((await one.answer()).findings.map((f) => f.kind)).toContain('refused-start')
  })

  test('thirty days leaves out an older run, and a period it does not know reads as seven days', async () => {
    const one = await setup()
    const thirty = await one.answer('?period=30d')
    expect(thirty.runsKept).toBe(4)
    expect(thirty.period).toMatchObject({ name: '30d', from: daysBefore(30), to: daysBefore(0) })
    expect((await one.answer('?period=all')).period).toMatchObject({ name: 'all', from: null, to: null })
    const other = await one.answer('?period=year')
    expect(other.period).toMatchObject({ name: '7d', from: daysBefore(7), to: daysBefore(0) })
    expect(other.runsKept).toBe(3)
  })

  test('each finding has its status and its proposals, newest first', async () => {
    const one = await setup()
    const [first, second] = (await one.answer()).findings.filter((f) => f.kind !== 'refused-start')
    if (!first || !second) throw new Error('two findings are needed')
    const older = propose(one.runtimeDir, 5, { kind: first.kind, key: first.key })
    const newer = propose(one.runtimeDir, 1, { kind: first.kind, key: first.key, established: false })
    const decided = propose(one.runtimeDir, 2, { kind: second.kind, key: second.key })
    decideProposal(one.runtimeDir, decided.id, {
      decision: 'accepted',
      name: 'a person',
      reason: 'yes',
      date: daysBefore(0)
    })
    const answer = await one.answer()
    const of = (key: string) => answer.findings.find((f) => f.key === key)
    expect(of(first.key)?.status).toBe('cause not found')
    expect(of(first.key)?.proposals.map((p) => p.id)).toEqual([newer.id, older.id])
    expect(of(second.key)?.status).toBe('accepted')
    const untouched = answer.findings.find((f) => f.key !== first.key && f.key !== second.key)
    expect(untouched).toMatchObject({ status: 'new', statusWords: 'new', proposals: [] })
    expect(untouched?.cause).toEqual({ state: 'never looked', line: 'Never looked' })
    expect(of(first.key)?.cause).toEqual({
      state: 'not found',
      line: 'Cause not found. Missing evidence: the records stop early'
    })
    expect(of(second.key)?.cause).toEqual({ state: 'found', line: 'a cause' })
    expect(answer.unreadableProposals).toBe(0)
    expect(answer.sources).toEqual([
      { source: 'local-copy', state: 'read' },
      { source: 'proposals', state: 'read' }
    ])
  })

  test('a proposal held only in the store gives its finding the status, the cause and the proposal', async () => {
    const one = await setup()
    const elsewhere = checkout()
    made.push(elsewhere)
    const [first] = (await one.answer()).findings.filter((f) => f.kind !== 'refused-start')
    if (!first) throw new Error('a finding is needed')
    const proposal = propose(elsewhere.runtimeDir, 1, { kind: first.kind, key: first.key })
    await collectElsewhere(one.place.storeDir, proposal)
    const found = (await one.answer()).findings.find((f) => f.key === first.key)
    expect(found).toMatchObject({ status: 'proposal waiting', cause: { state: 'found', line: 'a cause' } })
    expect(found?.proposals.map((p) => p.id)).toEqual([proposal.id])
  })

  test('a proposals folder that cannot be listed makes every cause unknown', async () => {
    const one = await setup()
    writeFileSync(join(one.runtimeDir, 'council'), 'a file')
    const { findings } = await one.answer()
    expect(findings.length).toBeGreaterThan(0)
    expect(new Set(findings.map((finding) => finding.cause?.state))).toEqual(new Set(['unknown']))
  })

  test('valid, state, tasks and history come from all runs in a shorter period, oldest first', async () => {
    // Task 7 ran and merged before the seven days; later runs show the finding again.
    const merged = { ...run(4, 20, '7'), mergedAt: known(daysBefore(10)) }
    const one = await setup({ runs: [...RUNS.filter((r) => r.traceId !== merged.traceId), merged] })
    const before = (await one.answer()).findings.find((f) => f.kind === 'pause')
    if (!before) throw new Error('a pause finding is needed')
    expect(before).toMatchObject({ valid: null, state: { name: 'open' }, linkedTasks: [] })

    const { kind, key } = before
    const store = createStatisticsStore(one.place.storeDir)
    const judge = (eventId: string, days: number, judged: 'valid' | 'state', value: string, issue: number | null) =>
      store.putFindingRecord({
        record: 'judgement',
        eventId,
        at: daysBefore(days),
        finding: { kind, key },
        judged,
        value,
        issue,
        proposalId: null,
        name: 'Ada',
        reason: `<b>${value}</b>`
      })
    await judge('j2', 14, 'state', 'planned', 7)
    await judge('j1', 15, 'valid', 'real', null)
    const proposal = propose(one.runtimeDir, 16, { kind, key })

    const answer = await one.answer()
    expect(answer.runsKept).toBe(3)
    const found = answer.findings.find((f) => f.key === key)
    expect(found).toMatchObject({
      valid: 'real',
      state: { name: 'came-back' },
      linkedTasks: [{ issue: 7, mergedAt: daysBefore(10) }],
      investigationsRead: true
    })
    expect(found?.history?.map((entry) => [entry.event, entry.at])).toEqual([
      ['first-seen', daysBefore(60)],
      ['investigation', proposal.date],
      ['judgement', daysBefore(15)],
      ['judgement', daysBefore(14)],
      ['merge', daysBefore(10)],
      ['return', daysBefore(2)]
    ])
    expect(found?.history?.[2]).toMatchObject({ name: 'Ada', reason: '<b>real</b>' })
    const all = (await one.answer('?period=all')).findings.find((f) => f.key === key)
    expect(all?.state).toEqual(found?.state)
    expect(all?.history).toEqual(found?.history)
  })

  test('judgements that cannot be read are unknown, never none', async () => {
    const one = await setup()
    writeFileSync(join(one.place.storeDir, 'finding-records'), 'a file')
    const { findings } = await one.answer()
    expect(findings.length).toBeGreaterThan(0)
    for (const finding of findings) {
      expect(finding).toMatchObject({ valid: 'unknown', linkedTasks: null, history: null })
      expect(finding.state?.name).toBe('unknown')
    }
  })

  test('a method that writes is refused by both routes', async () => {
    const one = await setup()
    const deps = {
      statistics: one.statistics,
      repositories: [one.repository],
      placeOf: () => findingsPlaceOf(one.repository)
    }
    for (const [handler, path] of [
      [createFindingsRoute(deps), '/api/findings'],
      [createProposalsRoute(deps), '/api/proposals']
    ] as const) {
      for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
        expect((await call(handler, path, method)).status).toBe(405)
      }
      expect((await call(handler, path, 'HEAD')).status).toBe(200)
    }
    expect(await createStatisticsStore(one.place.storeDir).findingRecords()).toEqual([])
  })

  test('after a Statistics read, the Log is not read again', async () => {
    const one = await setup()
    await one.statistics.read('acme/one')
    await one.answer()
    await one.answer('?period=all')
    expect(one.calls).toHaveLength(1)
  })

  test('a Log server that does not answer is named as not read, and the local runs are still counted', async () => {
    const one = await setup({
      config: {
        logs: {
          url: 'https://log.example/v1/repos/acme/one/events',
          headers: { authorization: bearer('INGEST_TOKEN') },
          otlp: {
            url: 'https://log.example/v1/repos/acme/one/otlp',
            headers: { authorization: bearer('INGEST_TOKEN') }
          },
          readHeaders: { authorization: bearer('READ_TOKEN') }
        }
      },
      env: { READ_TOKEN: 'secret-value' },
      fetch: async () => {
        throw new Error('connect ECONNREFUSED https://log.example secret-value')
      }
    })
    const answer = await one.answer()
    expect(answer.sources).toContainEqual({ source: 'log-server', state: 'not-read', reason: 'not reached' })
    expect(answer.runsKept).toBe(3)
    expect(JSON.stringify(answer)).not.toContain('log.example')
    expect(JSON.stringify(answer)).not.toContain('secret-value')
  })

  test('too few runs gives the number needed', async () => {
    const one = await setup({ config: { findings: { minRuns: 8 } } })
    const answer = await one.answer()
    expect(answer.tooFew).toEqual({ runsKept: 3, minRuns: 8, missing: 5 })
  })
})
