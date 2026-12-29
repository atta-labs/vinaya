import { afterEach, describe, expect, test } from 'bun:test'
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Finding, FindingsCoverage } from '@harness/kernel/telemetry/findings/findings'
import { findingCause } from '@harness/kernel/telemetry/findings/status'
import { createStatisticsStore } from '@harness/kernel/telemetry/statistics/store'
import {
  decideProposal,
  findingId,
  listProposalIds,
  type NewProposal,
  newestProposals,
  proposalStatus,
  proposalsFolder,
  readAllProposals,
  readProposal,
  readStoredProposals,
  storeProposal
} from './store'

const dirs: string[] = []
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})
const runtime = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'council-store-'))
  dirs.push(d)
  return d
}

const finding = {
  kind: 'pause',
  key: 'pause:a:b',
  count: 4,
  denominator: { known: false, reason: 'none' }
} as unknown as Finding
const coverage = {
  runsRead: 6,
  runsKept: 5,
  firstStart: null,
  lastStart: null,
  unknown: { workRef: 1 }
} as FindingsCoverage
const input = (over: Partial<NewProposal> = {}): NewProposal => ({
  finding,
  coverage,
  runs: { behind: 7, read: [{ runId: 'r1', startedAt: '2026-12-01T00:00:00Z', records: 3 }], unreadable: [] },
  established: true,
  cause: 'c',
  kind: 'vinaya-defect',
  change: { type: 'check', description: 'd' },
  expectedEffect: 'e',
  missingEvidence: null,
  against: ['a'],
  citations: [{ kind: 'record', runId: 'r1', recordId: 'x', path: null, lineStart: null, lineEnd: null, shows: 's' }],
  agent: 'codex',
  model: null,
  commit: 'a'.repeat(40),
  date: '2026-12-23T00:00:00.000Z',
  ...over
})

const storeOf = (dir: string): string => join(dir, 'statistics')
const newest = (dir: string) => newestProposals(dir, storeOf(dir))

describe('proposals', () => {
  test('are stored as one file under the runtime folder and read back whole', () => {
    const dir = runtime()
    const stored = storeProposal(dir, input())
    expect(existsSync(join(proposalsFolder(dir), `${stored.id}.json`))).toBe(true)
    const back = readProposal(dir, stored.id)
    expect(back).toEqual(stored)
    expect(back.finding).toEqual(finding)
    expect(back.coverage).toEqual(coverage)
    expect(back.model).toBeNull()
    expect(proposalStatus(back)).toBe('open')
  })
  test('two investigations of one finding store two files', () => {
    const dir = runtime()
    const when = new Date('2026-12-23T00:00:00.000Z')
    const a = storeProposal(dir, input(), when)
    const b = storeProposal(dir, input(), when)
    expect(a.id).not.toBe(b.id)
    expect(readdirSync(proposalsFolder(dir)).filter((n) => n.endsWith('.json'))).toHaveLength(2)
    expect(listProposalIds(dir)).toHaveLength(2)
  })
  test('an id that is not one is refused', () => {
    expect(() => readProposal(runtime(), '../x')).toThrow('not a proposal id')
  })
  test('a stored file that is not valid is an error', () => {
    const dir = runtime()
    const stored = storeProposal(dir, input())
    writeFileSync(join(proposalsFolder(dir), `${stored.id}.json`), '{"x":1}')
    expect(() => readProposal(dir, stored.id)).toThrow('not valid')
  })
})

describe('decisions', () => {
  test('a second decision keeps the first and counts', () => {
    const dir = runtime()
    const { id } = storeProposal(dir, input())
    decideProposal(dir, id, { decision: 'dismissed', name: 'Dani', reason: 'noise', date: '2026-12-24' })
    expect(proposalStatus(readProposal(dir, id))).toBe('dismissed')
    decideProposal(dir, id, { decision: 'accepted', name: 'Dani', reason: 'on second look', date: '2026-12-25' })
    const back = readProposal(dir, id)
    expect(back.decisions.map((d) => d.decision)).toEqual(['dismissed', 'accepted'])
    expect(proposalStatus(back)).toBe('accepted')
  })
  test('a decision without a name, or with another word, is refused and stores nothing', () => {
    const dir = runtime()
    const { id } = storeProposal(dir, input())
    expect(() => decideProposal(dir, id, { decision: 'accepted', name: '', reason: 'r', date: 'd' })).toThrow()
    expect(() => decideProposal(dir, id, { decision: 'maybe' as never, name: 'n', reason: 'r', date: 'd' })).toThrow()
    expect(readProposal(dir, id).decisions).toHaveLength(0)
  })
})

describe('every stored proposal', () => {
  const at = (day: number) => new Date(`2026-12-${day}T00:00:00.000Z`)
  const key = findingId('pause', 'pause:a:b')

  test('the newest of a finding wins, with whether its cause was established', async () => {
    const dir = runtime()
    const older = storeProposal(dir, input(), at(20))
    const newer = storeProposal(dir, input({ established: false }), at(21))
    decideProposal(dir, older.id, { decision: 'accepted', name: 'Ada', reason: 'ok', date: 'd' })
    expect(readStoredProposals(dir).proposals.map((p) => p.id)).toEqual([newer.id, older.id])
    expect((await newest(dir)).get(key)).toEqual({
      id: newer.id,
      decision: 'open',
      established: false,
      cause: 'c',
      missingEvidence: null
    })
    expect((await newest(dir)).unreadable).toBe(0)
  })
  test('a damaged file is named and the others are returned', async () => {
    const dir = runtime()
    const whole = storeProposal(dir, input(), at(20))
    const damaged = storeProposal(dir, input(), at(21))
    writeFileSync(join(proposalsFolder(dir), `${damaged.id}.json`), 'not json')
    const read = readStoredProposals(dir)
    expect(read.proposals.map((p) => p.id)).toEqual([whole.id])
    expect(read.unreadable).toEqual([damaged.id])
    expect((await newest(dir)).get(key)?.id).toBe(whole.id)
    expect((await newest(dir)).unreadable).toBe(1)
  })
  test('each of the four causes follows from what is stored', async () => {
    const dir = runtime()
    const causeOf = async () => {
      const stored = await newest(dir)
      return findingCause(stored.get(key), stored.unreadable === 0).state
    }
    expect(await causeOf()).toBe('never looked')
    storeProposal(dir, input({ established: false, cause: null, missingEvidence: 'logs' }), at(20))
    expect(await causeOf()).toBe('not found')
    storeProposal(dir, input(), at(21))
    expect(await causeOf()).toBe('found')
    for (const id of listProposalIds(dir)) writeFileSync(join(proposalsFolder(dir), `${id}.json`), 'not json')
    expect(await causeOf()).toBe('unknown')
  })
  test('a missing folder gives none', async () => {
    const dir = runtime()
    expect(readStoredProposals(dir)).toEqual({ proposals: [], unreadable: [] })
    expect((await newest(dir)).size).toBe(0)
  })
  test('a path that exists and cannot be listed is an error', async () => {
    const dir = runtime()
    writeFileSync(proposalsFolder(dir), 'a file')
    expect(() => readStoredProposals(dir)).toThrow()
    await expect(newest(dir)).rejects.toThrow()
  })
})

describe('the files and the statistics store joined by id', () => {
  const at = (day: number) => new Date(`2026-12-${day}T00:00:00.000Z`)
  const decision = (day: number, name: string) => ({
    decision: 'accepted' as const,
    name,
    reason: 'ok',
    date: at(day).toISOString()
  })

  /** Keeps the records of a proposal and of its decisions, as collecting would; `cause` stands for a redacted text. */
  async function record(
    dir: string,
    proposal: ReturnType<typeof storeProposal>,
    decisions: ReturnType<typeof decision>[],
    writer: string
  ) {
    const store = createStatisticsStore(storeOf(dir))
    const { decisions: _decisions, ...content } = proposal
    const time = '2026-12-22T00:00:00.000Z'
    await store.putFindingRecord({
      record: 'proposal',
      eventId: `${writer}:p`,
      at: time,
      proposalId: proposal.id,
      finding: { kind: 'pause', key: 'pause:a:b' },
      proposal: { ...content, cause: 'redacted' }
    })
    for (const [i, one] of decisions.entries())
      await store.putFindingRecord({
        record: 'decision',
        eventId: `${writer}:d${i}`,
        at: time,
        proposalId: proposal.id,
        ...one
      })
  }

  test('a proposal in both appears once, with the file text and each decision once', async () => {
    const dir = runtime()
    const stored = storeProposal(dir, input(), at(10))
    decideProposal(dir, stored.id, decision(12, 'Ada'))
    // The store holds the same decision twice, and one the file does not hold.
    await record(dir, stored, [decision(12, 'Ada'), decision(11, 'Grace')], 'a')
    await record(dir, stored, [decision(12, 'Ada')], 'b')
    const { proposals, unreadable } = await readAllProposals(dir, storeOf(dir))
    expect(unreadable).toEqual([])
    expect(proposals).toHaveLength(1)
    expect(proposals[0]?.cause).toBe('c')
    expect(proposals[0]?.decisions.map((d) => d.name)).toEqual(['Grace', 'Ada'])
  })

  test('a proposal only in the store is shown, newest first among the files', async () => {
    const dir = runtime()
    const local = storeProposal(dir, input(), at(10))
    const elsewhere = storeProposal(runtime(), input(), at(11))
    await record(dir, elsewhere, [decision(12, 'Grace')], 'a')
    const { proposals } = await readAllProposals(dir, storeOf(dir))
    expect(proposals.map((p) => p.id)).toEqual([elsewhere.id, local.id])
    expect(proposalStatus(proposals[0] as (typeof proposals)[number])).toBe('accepted')
    expect((await newest(dir)).get(findingId('pause', 'pause:a:b'))?.id).toBe(elsewhere.id)
  })

  test('a record that is no proposal is counted as unreadable, and a decision on nothing belongs to none', async () => {
    const dir = runtime()
    const store = createStatisticsStore(storeOf(dir))
    const time = '2026-12-22T00:00:00.000Z'
    const id = '20261201T000000000Z-deadbeef'
    await store.putFindingRecord({
      record: 'proposal',
      eventId: 'a:p',
      at: time,
      proposalId: id,
      finding: null,
      proposal: { id }
    })
    await store.putFindingRecord({
      record: 'decision',
      eventId: 'a:d',
      at: time,
      proposalId: '20261202T000000000Z-deadbeef',
      ...decision(11, 'Ada')
    })
    expect(await readAllProposals(dir, storeOf(dir))).toEqual({ proposals: [], unreadable: [id] })
  })
})
