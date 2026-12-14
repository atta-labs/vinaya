import { afterEach, beforeEach, expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { GhIssue } from '@harness/kernel/adapters/code-host/github/gh'
import { trancheFromIssues } from '../../../tools/task-contract/forge/derive-from-forge'
import { batchRecordPath } from './batch-record'
import { startBatch } from './batch-start'

const tranche = 'published-plan'
const input = { tranche, agent: 'codex' as const }
let runtimeDir: string

beforeEach(() => {
  runtimeDir = mkdtempSync(join(realpathSync(tmpdir()), 'vinaya-batch-'))
})

afterEach(() => {
  rmSync(runtimeDir, { recursive: true, force: true })
})

function rationale(dependsOn = '—', conflictsWith = '—'): string {
  return [
    '**Boundary** — source files',
    '**Sizing** — small change',
    '**Project(s) + blast radius** — this project',
    `**Dependency rationale** — \`Depends-on: ${dependsOn}\` \`Conflicts-with: ${conflictsWith}\``,
    '**Traps to avoid** — check the shared interface',
    '**Suggested agent-class** — standard',
    '**Stop-and-escalate** — if the interface moved',
    '**Docs to keep coherent** — command reference'
  ].join('\n\n')
}

function issue(task: number, body: string, state: GhIssue['state'] = 'OPEN'): GhIssue {
  return { number: 100 + task, title: `[${tranche}] ${task} — Planned work`, body, state, labels: [], milestone: null }
}

function sourceFor(issues: GhIssue[]) {
  return {
    async getTrancheSnapshot(slug: string) {
      expect(slug).toBe(tranche)
      return {
        tranche: trancheFromIssues(slug, issues),
        openIssues: new Set(issues.filter(({ state }) => state === 'OPEN').map(({ number }) => number))
      }
    }
  }
}

test('reports a cycle, unknown dependencies and conflicts, and invalid rationale in one refusal', async () => {
  const source = sourceFor([
    issue(1, rationale('2, 99', 'elsewhere 2')),
    issue(2, rationale('#101')),
    issue(3, 'Missing the rationale fields')
  ])

  const result = startBatch(input, { source, runtimeDir })
  await expect(result).rejects.toThrow(
    /Depends-on names 99[\s\S]*Conflicts-with names elsewhere 2[\s\S]*task 1 → task 2 → task 1[\s\S]*Issue #103.*issue-validation Boundary/
  )
  expect(() => readFileSync(batchRecordPath(runtimeDir, tranche))).toThrow(/ENOENT/)
})

test('records only open tasks, keeping edges to closed siblings and resolving Issue references', async () => {
  const source = sourceFor([
    issue(1, 'Historical Issue', 'CLOSED'),
    issue(2, rationale('#101', 'published-plan 3')),
    issue(3, rationale())
  ])

  const record = await startBatch(input, { source, runtimeDir })
  expect(record.capacity).toBe(1)
  expect(record.tasks).toEqual([
    { id: '2', issue: 102, dependsOn: ['1'], conflictsWith: ['3'] },
    { id: '3', issue: 103, dependsOn: [], conflictsWith: [] }
  ])
  expect(JSON.parse(readFileSync(batchRecordPath(runtimeDir, tranche), 'utf8'))).toEqual(record)
})

test('refuses capacity above the configured maximum before reading the forge', async () => {
  const source = {
    async getTrancheSnapshot(): Promise<never> {
      throw new Error('unexpected forge read')
    }
  }
  await expect(startBatch({ ...input, capacity: 3 }, { source, runtimeDir, maxCapacity: 2 })).rejects.toThrow(
    'batch.maxCapacity = 2'
  )
  await expect(startBatch({ ...input, capacity: 2 }, { source, runtimeDir })).rejects.toThrow('batch.maxCapacity = 1')
  expect(() => readFileSync(batchRecordPath(runtimeDir, tranche))).toThrow(/ENOENT/)
})

test('refuses a tranche with no open task Issues', async () => {
  const source = sourceFor([issue(1, rationale(), 'CLOSED')])
  await expect(startBatch(input, { source, runtimeDir })).rejects.toThrow('has no open task Issues')
  expect(() => readFileSync(batchRecordPath(runtimeDir, tranche))).toThrow(/ENOENT/)
})

test('replays an identical start without a fresh forge read or a new timestamp', async () => {
  const source = sourceFor([issue(1, rationale())])
  const original = await startBatch(input, { source, runtimeDir })
  const unavailable = {
    async getTrancheSnapshot(): Promise<never> {
      throw new Error('unexpected forge read')
    }
  }
  expect(await startBatch({ ...input, capacity: 1 }, { source: unavailable, runtimeDir })).toEqual(original)
})

test('concurrent starts return the same winning record', async () => {
  const source = sourceFor([issue(1, rationale())])
  const [first, second] = await Promise.all([
    startBatch(input, { source, runtimeDir }),
    startBatch(input, { source, runtimeDir })
  ])
  expect(first).toEqual(second)
})
