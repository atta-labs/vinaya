import { afterEach, beforeEach, expect, test } from 'bun:test'
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { type GhIssue, LABELED_ISSUE_LIMIT } from '@harness/kernel/adapters/code-host/github/gh'
import { checkedTrancheSnapshot } from '@harness/workflow/tools/task-contract/forge/derive-from-forge'
import { type ForgeTaskReading, gatherBatchSnapshot } from './batch-controller'
import { decideBatch, NO_RUN } from './batch-eligibility'
import { batchRecordPath, recordBatchCompletion } from './batch-record'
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

function sourceFor(issues: GhIssue[], milestoneTranchesByIssue = new Map<number, readonly string[]>()) {
  return {
    async getTrancheSnapshot(slug: string) {
      expect(slug).toBe(tranche)
      return { ...checkedTrancheSnapshot(slug, issues), milestoneTranchesByIssue }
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

test('records edges to Issues outside the tranche and reads them on each snapshot', async () => {
  const source = sourceFor([issue(1, rationale('#900', '#901'))])
  const record = await startBatch(input, { source, runtimeDir, repo })
  expect(record.tasks).toEqual([{ id: '1', issue: 101, dependsOn: ['#900'], conflictsWith: ['#901'] }])

  const outsideClosed = { value: false }
  const asked: number[] = []
  const readDeps = {
    runtimeDir,
    repo,
    readForge: async (_: unknown, tasks: readonly { id: string }[]) =>
      new Map<string, ForgeTaskReading>(tasks.map((task) => [task.id, { pullRequest: 'none', remoteBranch: false }])),
    readOutsideMerged: async (outside: number) => {
      asked.push(outside)
      return outside === 900 && outsideClosed.value
    },
    readRun: () => NO_RUN,
    launchedProcessAlive: () => false,
    engineRunInFlight: () => false
  }
  const dispositionOfTask = async () => {
    const { snapshot } = await gatherBatchSnapshot(record, readDeps)
    return decideBatch(snapshot).find(({ id }) => id === '1')?.disposition
  }

  expect(await dispositionOfTask()).toEqual({ kind: 'waiting_dependency', unmerged: ['#900'] })
  outsideClosed.value = true
  expect(await dispositionOfTask()).toMatchObject({ kind: 'ready' })
  // The outside conflict never held the task in either reading.
  expect(asked).toContain(900)
})

test('refuses a bare number naming no task and a slug-qualified edge into another tranche, advising the number form', async () => {
  const bare = sourceFor([issue(1, rationale('99'))])
  await expect(startBatch(input, { source: bare, runtimeDir, repo })).rejects.toThrow(
    'Depends-on names 99, which tranche published-plan does not have'
  )
  const qualified = sourceFor([issue(1, rationale('other-plan 4', 'other-plan 5'))])
  await expect(startBatch(input, { source: qualified, runtimeDir, repo })).rejects.toThrow(
    /Depends-on names other-plan 4.*write its number as #4[\s\S]*Conflicts-with names other-plan 5.*write its number as #5/
  )
  expect(() => readFileSync(batchRecordPath(runtimeDir, scope))).toThrow(/ENOENT/)
})

test('refuses a plan whose edge names a number that is no Issue, and records no batch', async () => {
  const source = sourceFor([issue(1, rationale()), issue(2, rationale('#1', '#900'))])
  const asked: number[][] = []
  const readIssues = async (numbers: readonly number[]) => {
    asked.push([...numbers])
    return { titles: new Map([[900, 'Another plan']]), missing: [1], failure: null }
  }
  await expect(startBatch(input, { source, runtimeDir, repo, readIssues })).rejects.toThrow(
    'Cannot start batch for published-plan:\n- task 2 (Issue #102): Depends-on names #1, which is no Issue. In the Dependency rationale of Issue #102, write the bare number 1 to name task 1 of this plan; then run the batch again.'
  )
  expect(asked).toEqual([[1, 900]])
  expect(() => readFileSync(batchRecordPath(runtimeDir, scope))).toThrow(/ENOENT/)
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

test('names every ambiguous bare edge on a shared Milestone and accepts the qualified plan', async () => {
  const tranches = new Map([[101, [tranche, 'other-plan']]])
  const siblings = [issue(2, rationale()), issue(3, rationale())]
  const source = sourceFor([issue(1, rationale('2', '3')), ...siblings], tranches)
  await expect(startBatch(input, { source, runtimeDir, repo })).rejects.toThrow(
    /Issue #101.*Edges `2`, `3` are bare ids/
  )
  expect(() => readFileSync(batchRecordPath(runtimeDir, scope))).toThrow(/ENOENT/)

  const qualified = sourceFor([issue(1, rationale(`${tranche} 2`, '#103')), ...siblings], tranches)
  const record = await startBatch(input, { source: qualified, runtimeDir, repo })
  expect(record.tasks[0]).toMatchObject({ dependsOn: ['#102'], conflictsWith: ['#103'] })
})

test('refuses an open labeled Issue that the task-title parser omitted', async () => {
  const unrecognized = { ...issue(2, ''), title: 'Edited title' }
  const source = sourceFor([issue(1, rationale()), unrecognized])
  await expect(startBatch(input, { source, runtimeDir, repo })).rejects.toThrow(
    'Issue #102: the title does not identify a tranche task'
  )
  expect(() => readFileSync(batchRecordPath(runtimeDir, scope))).toThrow(/ENOENT/)
})

async function completedBatch(options: { capacity?: number } = {}) {
  const source = sourceFor([issue(1, rationale())])
  const first = await startBatch({ ...input, ...options }, { source, runtimeDir, repo, maxCapacity: 3 })
  recordBatchCompletion(runtimeDir, repo, first, [
    { id: '1', issue: 101, outcome: { kind: 'merged', pullRequest: 7 }, rulings: 0 }
  ])
  return first
}

const batchesFolder = () => dirname(dirname(batchRecordPath(runtimeDir, scope)))

test('a completed batch with open tasks is set aside whole and a fresh batch is recorded, whatever its options', async () => {
  const done = await completedBatch({ capacity: 2 })
  const source = sourceFor([issue(1, rationale(), 'CLOSED'), issue(2, rationale()), issue(3, rationale())])
  const calls: unknown[] = []
  const fresh = await startBatch(input, {
    source,
    runtimeDir,
    repo,
    onCompletedBatchSetAside: (set) => calls.push(set)
  })
  const folder = join(batchesFolder(), `${tranche}.completed-${done.id}`)
  expect(fresh.id).not.toBe(done.id)
  expect(fresh.capacity).toBe(1)
  expect(fresh.tasks.map(({ issue }) => issue)).toEqual([102, 103])
  expect(calls).toEqual([{ completedBatchId: done.id, folder, openTasks: 2, batchId: fresh.id }])
  expect(JSON.parse(readFileSync(join(folder, 'batch.json'), 'utf8'))).toEqual(done)
  expect(readFileSync(join(folder, 'completed.json'), 'utf8')).toContain(done.id)
  expect(JSON.parse(readFileSync(batchRecordPath(runtimeDir, scope), 'utf8'))).toEqual(fresh)
  expect(existsSync(join(dirname(batchRecordPath(runtimeDir, scope)), 'completed.json'))).toBe(false)
})

test('a completed batch with no open task is returned and nothing is set aside', async () => {
  const done = await completedBatch()
  const calls: unknown[] = []
  const result = await startBatch(input, {
    source: sourceFor([issue(1, rationale(), 'CLOSED')]),
    runtimeDir,
    repo,
    onCompletedBatchSetAside: (set) => calls.push(set)
  })
  expect(result).toEqual(done)
  expect(calls).toEqual([])
  expect(readdirSync(batchesFolder())).toEqual([tranche])
})

test('a completed batch whose tranche has a planning finding stays in place', async () => {
  await completedBatch()
  const source = sourceFor([issue(1, rationale(), 'CLOSED'), issue(2, 'Missing the rationale fields')])
  await expect(startBatch(input, { source, runtimeDir, repo })).rejects.toThrow('Cannot start batch')
  expect(readdirSync(batchesFolder())).toEqual([tranche])
})

test('two starts on a completed batch adopt one fresh record and keep the completed files whole', async () => {
  const done = await completedBatch()
  const source = sourceFor([issue(1, rationale(), 'CLOSED'), issue(2, rationale())])
  const [first, second] = await Promise.all([
    startBatch(input, { source, runtimeDir, repo }),
    startBatch(input, { source, runtimeDir, repo })
  ])
  expect(first).toEqual(second)
  expect(first.id).not.toBe(done.id)
  expect(readdirSync(batchesFolder()).sort()).toEqual([tranche, `${tranche}.completed-${done.id}`].sort())
  expect(existsSync(join(batchesFolder(), `${tranche}.completed-${done.id}`, 'completed.json'))).toBe(true)
})

test('escapes control characters quoted by rationale diagnostics', async () => {
  const control = String.fromCharCode(27)
  const body = rationale().replace('`Depends-on: —`', `Depends-on: 2, ${control}[2J`)
  const source = sourceFor([issue(1, body), issue(2, rationale())])
  await expect(startBatch(input, { source, runtimeDir, repo })).rejects.toThrow('Depends-on: 2, \\u{1b}[2J')
})

/** A source that answers each read with the next list, and the last one from then on, with the pauses counted. */
function lateSource(...lists: GhIssue[][]) {
  const seen = { reads: 0, pauses: [] as number[] }
  const source = {
    async getTrancheSnapshot(slug: string) {
      const issues = lists[Math.min(seen.reads++, lists.length - 1)] as GhIssue[]
      return sourceFor(issues).getTrancheSnapshot(slug)
    }
  }
  const pause = async (ms: number) => {
    seen.pauses.push(ms)
  }
  return { seen, source, pause }
}

test('an empty list and then a full one starts the batch of the published Issues', async () => {
  const { seen, source, pause } = lateSource([], [issue(1, rationale())])
  const record = await startBatch(input, { source, pause, runtimeDir, repo, publishedIssues: [101] })
  expect(record.tasks.map((task) => task.issue)).toEqual([101])
  expect(seen).toEqual({ reads: 2, pauses: [5_000] })
})

test('a list holding one of two published Issues waits for the second, even with an edge to it', async () => {
  const one = issue(1, rationale('2'))
  const { seen, source, pause } = lateSource([one], [one, issue(2, rationale())])
  const record = await startBatch(input, { source, pause, runtimeDir, repo, publishedIssues: [101, 102] })
  expect(record.tasks.map((task) => task.issue)).toEqual([101, 102])
  expect(seen.reads).toBe(2)
})

test('a published Issue closed since publication is listed and causes no wait', async () => {
  const { seen, source, pause } = lateSource([issue(1, 'Done', 'CLOSED'), issue(2, rationale())])
  const record = await startBatch(input, { source, pause, runtimeDir, repo, publishedIssues: [101, 102] })
  expect(record.tasks.map((task) => task.issue)).toEqual([102])
  expect(seen).toEqual({ reads: 1, pauses: [] })
})

test('a list that never fills stops at the limit and names the missing Issues with the other findings', async () => {
  const { seen, source, pause } = lateSource([issue(1, rationale('2'))])
  const result = startBatch(input, { source, pause, runtimeDir, repo, publishedIssues: [101, 102, 103] })
  await expect(result).rejects.toThrow(/Issue #102: published, but not found[\s\S]*Issue #103[\s\S]*Depends-on names 2/)
  expect(seen.reads).toBe(13)
  expect(seen.pauses).toEqual(Array(12).fill(5_000))
  expect(() => readFileSync(batchRecordPath(runtimeDir, scope))).toThrow(/ENOENT/)
})

test('a start by hand with no open tasks refuses after one read and no pause', async () => {
  const { seen, source, pause } = lateSource([])
  await expect(startBatch(input, { source, pause, runtimeDir, repo })).rejects.toThrow('has no open task Issues')
  expect(seen).toEqual({ reads: 1, pauses: [] })
})
