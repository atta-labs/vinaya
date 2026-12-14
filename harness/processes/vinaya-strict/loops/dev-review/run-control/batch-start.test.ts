import { afterEach, beforeEach, expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type GhIssue, LABELED_ISSUE_LIMIT } from '@harness/kernel/adapters/code-host/github/gh'
import { checkedTrancheSnapshot } from '../../../tools/task-contract/forge/derive-from-forge'
import { batchRecordPath } from './batch-record'
import { startBatch } from './batch-start'

const tranche = 'published-plan'
const repo = { owner: 'example', repo: 'repo' }
const scope = { batch: tranche, repo }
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
      return checkedTrancheSnapshot(slug, issues)
    }
  }
}

test('reports a cycle, unknown dependencies and conflicts, and invalid rationale in one refusal', async () => {
  const source = sourceFor([
    issue(1, rationale('2, 99', 'elsewhere 2')),
    issue(2, rationale('#101')),
    issue(3, 'Missing the rationale fields')
  ])

  const result = startBatch(input, { source, runtimeDir, repo })
  await expect(result).rejects.toThrow(
    /Depends-on names 99[\s\S]*Conflicts-with names elsewhere 2[\s\S]*task 1 → task 2 → task 1[\s\S]*Issue #103.*issue-validation Boundary/
  )
  expect(() => readFileSync(batchRecordPath(runtimeDir, scope))).toThrow(/ENOENT/)
})

test('records only open tasks, keeping edges to closed siblings and resolving Issue references', async () => {
  const source = sourceFor([
    issue(1, 'Historical Issue', 'CLOSED'),
    issue(2, rationale('#101', 'published-plan 3')),
    issue(3, rationale())
  ])

  const record = await startBatch(input, { source, runtimeDir, repo })
  expect(record.capacity).toBe(1)
  expect(record.tasks).toEqual([
    { id: '2', issue: 102, dependsOn: ['#101'], conflictsWith: ['#103'] },
    { id: '3', issue: 103, dependsOn: [], conflictsWith: [] }
  ])
  expect(JSON.parse(readFileSync(batchRecordPath(runtimeDir, scope), 'utf8'))).toEqual(record)
})

test('refuses capacity above the configured maximum before reading the forge', async () => {
  const source = {
    async getTrancheSnapshot(): Promise<never> {
      throw new Error('unexpected forge read')
    }
  }
  await expect(startBatch({ ...input, capacity: 3 }, { source, runtimeDir, repo, maxCapacity: 2 })).rejects.toThrow(
    'batch.maxCapacity = 2'
  )
  await expect(startBatch({ ...input, capacity: 2 }, { source, runtimeDir, repo })).rejects.toThrow(
    'batch.maxCapacity = 1'
  )
  expect(() => readFileSync(batchRecordPath(runtimeDir, scope))).toThrow(/ENOENT/)
})

test('refuses a tranche with no open task Issues', async () => {
  const source = sourceFor([issue(1, rationale(), 'CLOSED')])
  await expect(startBatch(input, { source, runtimeDir, repo })).rejects.toThrow('has no open task Issues')
  expect(() => readFileSync(batchRecordPath(runtimeDir, scope))).toThrow(/ENOENT/)
})

test('replays an identical start without a fresh forge read or a new timestamp', async () => {
  const source = sourceFor([issue(1, rationale())])
  const original = await startBatch(input, { source, runtimeDir, repo })
  const unavailable = {
    async getTrancheSnapshot(): Promise<never> {
      throw new Error('unexpected forge read')
    }
  }
  expect(await startBatch({ ...input, capacity: 1 }, { source: unavailable, runtimeDir, repo })).toEqual(original)
})

test('concurrent starts return the same winning record', async () => {
  const source = sourceFor([issue(1, rationale())])
  const [first, second] = await Promise.all([
    startBatch(input, { source, runtimeDir, repo }),
    startBatch(input, { source, runtimeDir, repo })
  ])
  expect(first).toEqual(second)
})

test('refuses a snapshot at the forge Issue limit without holding a batch', async () => {
  const issues = Array.from({ length: LABELED_ISSUE_LIMIT }, (_, i) => issue(i + 1, rationale()))
  await expect(startBatch(input, { source: sourceFor(issues), runtimeDir, repo })).rejects.toThrow(
    `reached its ${LABELED_ISSUE_LIMIT}-Issue limit`
  )
  expect(() => readFileSync(batchRecordPath(runtimeDir, scope))).toThrow(/ENOENT/)
})

test('an explicit edge to a closed original never resolves to its open replacement', async () => {
  const original = issue(1, 'Historical Issue', 'CLOSED')
  const replacement = { ...issue(1, rationale('2')), number: 201 }
  const referrer = issue(2, rationale('#101'))
  const source = sourceFor([original, replacement, referrer])
  const record = await startBatch(input, { source, runtimeDir, repo })
  expect(record.tasks.map(({ issue, dependsOn }) => ({ issue, dependsOn }))).toEqual([
    { issue: 201, dependsOn: ['#102'] },
    { issue: 102, dependsOn: ['#101'] }
  ])
})

test('names the live batch and the maximum when both prevent the requested start', async () => {
  const source = sourceFor([issue(1, rationale())])
  const original = await startBatch(input, { source, runtimeDir, repo })
  const refusal = startBatch({ ...input, capacity: 2 }, { source, runtimeDir, repo })
  await expect(refusal).rejects.toThrow(new RegExp(`live batch ${original.id}.*batch.maxCapacity = 1`))
})
