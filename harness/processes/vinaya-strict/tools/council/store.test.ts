import { afterEach, describe, expect, test } from 'bun:test'
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Finding, FindingsCoverage } from '@harness/kernel/telemetry/findings/findings'
import { findingCause } from '@harness/kernel/telemetry/findings/status'
import {
  decideProposal,
  findingId,
  listProposalIds,
  type NewProposal,
  newestProposals,
  proposalStatus,
  proposalsFolder,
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

  test('the newest of a finding wins, with whether its cause was established', () => {
    const dir = runtime()
    const older = storeProposal(dir, input(), at(20))
    const newer = storeProposal(dir, input({ established: false }), at(21))
    decideProposal(dir, older.id, { decision: 'accepted', name: 'Ada', reason: 'ok', date: 'd' })
    expect(readStoredProposals(dir).proposals.map((p) => p.id)).toEqual([newer.id, older.id])
    expect(newestProposals(dir).get(key)).toEqual({
      id: newer.id,
      decision: 'open',
      established: false,
      cause: 'c',
      missingEvidence: null
    })
    expect(newestProposals(dir).unreadable).toBe(0)
  })
  test('a damaged file is named and the others are returned', () => {
    const dir = runtime()
    const whole = storeProposal(dir, input(), at(20))
    const damaged = storeProposal(dir, input(), at(21))
    writeFileSync(join(proposalsFolder(dir), `${damaged.id}.json`), 'not json')
    const read = readStoredProposals(dir)
    expect(read.proposals.map((p) => p.id)).toEqual([whole.id])
    expect(read.unreadable).toEqual([damaged.id])
    expect(newestProposals(dir).get(key)?.id).toBe(whole.id)
    expect(newestProposals(dir).unreadable).toBe(1)
  })
  test('each of the four causes follows from what is stored', () => {
    const dir = runtime()
    const causeOf = () => {
      const stored = newestProposals(dir)
      return findingCause(stored.get(key), stored.unreadable === 0).state
    }
    expect(causeOf()).toBe('never looked')
    storeProposal(dir, input({ established: false, cause: null, missingEvidence: 'logs' }), at(20))
    expect(causeOf()).toBe('not found')
    storeProposal(dir, input(), at(21))
    expect(causeOf()).toBe('found')
    for (const id of listProposalIds(dir)) writeFileSync(join(proposalsFolder(dir), `${id}.json`), 'not json')
    expect(causeOf()).toBe('unknown')
  })
  test('a missing folder gives none', () => {
    const dir = runtime()
    expect(readStoredProposals(dir)).toEqual({ proposals: [], unreadable: [] })
    expect(newestProposals(dir).size).toBe(0)
  })
  test('a path that exists and cannot be listed is an error', () => {
    const dir = runtime()
    writeFileSync(proposalsFolder(dir), 'a file')
    expect(() => readStoredProposals(dir)).toThrow()
    expect(() => newestProposals(dir)).toThrow()
  })
})
