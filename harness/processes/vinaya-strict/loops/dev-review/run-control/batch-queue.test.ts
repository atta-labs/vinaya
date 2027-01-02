import { createMemoryTracker } from '@harness/kernel/adapters/tracker/memory-tracker'
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DRIVER_LOCK_FILENAME, runPath } from '@harness/kernel/run-paths'
import type { ForgeTrancheSource } from '@harness/workflow/tools/sources/forge-adapter'
import type { BatchReadDeps, ForgeTaskReading } from './batch-controller'
import { type BatchRunReading, NO_RUN } from './batch-eligibility'
import { recordBatch } from './batch-record'
import { listOpenIssues, type OpenIssue, type QueueDeps, readQueue } from './batch-queue'
import { createPlanReader } from './batch-queue'

type Snapshot = Awaited<ReturnType<ForgeTrancheSource['getTrancheSnapshot']>>
type Planned = { id: string; issue: number; dependsOn?: string[]; conflictsWith?: string[] }

const repo = { owner: 'acme', repo: 'widgets' }
const edges = (values: string[]) => (values.length === 0 ? '—' : values.join(', '))

/** A plan's snapshot as the code host's reader returns it, with a rationale that validates. */
function snapshot(plan: string, tasks: Planned[]): Snapshot {
  const rationale = ({ dependsOn = [], conflictsWith = [] }: Planned) =>
    [
      '## Planner rationale',
      `**Boundary** — In ${plan}.`,
      '**Sizing** — One pull request.',
      `**Dependency rationale** — \`Depends-on: ${edges(dependsOn)}\`; \`Conflicts-with: ${edges(conflictsWith)}\``,
      '**Suggested agent-class** — Medium.',
      '**Traps to avoid** — Stay in scope.',
      '**Project(s) + blast radius** — `vinaya`.',
      '**Stop-and-escalate** — Stop on a conflict.',
      '**Docs to keep coherent** — `docs/x.md`.'
    ].join('\n\n')
  return {
    tranche: {
      name: plan,
      lifecycle: 'active',
      goal: '',
      backlog: [],
      tasks: tasks.map((task) => ({
        id: task.id,
        title: `task ${task.id}`,
        issue: task.issue,
        dependsOn: task.dependsOn ?? [],
        conflictsWith: task.conflictsWith ?? [],
        rationaleMarkdown: rationale(task)
      }))
    } as unknown as Snapshot['tranche'],
    openIssues: new Map(tasks.map((task) => [task.issue, { number: task.issue }])) as Snapshot['openIssues'],
    milestoneTranchesByIssue: new Map()
  }
}

let runtimeDir: string

beforeEach(() => {
  runtimeDir = mkdtempSync(join(realpathSync(tmpdir()), 'vinaya-queue-'))
})

afterEach(() => {
  rmSync(runtimeDir, { recursive: true, force: true })
})

type World = {
  plans: Record<string, Planned[]>
  merged?: number[]
  runs?: Record<number, Partial<BatchRunReading>>
}

function deps(world: World): QueueDeps & { branches: string[] } {
  const branches: string[] = []
  const reads: BatchReadDeps = {
    runtimeDir,
    repo,
    readForge: async (batch, tasks) =>
      new Map(
        tasks.map((task) => {
          const plan = (task as { plan?: { tranche: string; number: string } }).plan
          branches.push(`task/${plan?.tranche ?? batch.tranche}/${plan?.number ?? task.id}`)
          const merged = world.merged?.includes(task.issue) === true
          const reading: ForgeTaskReading = { pullRequest: merged ? 'merged' : 'none', remoteBranch: false }
          return [task.id, reading] as const
        })
      ),
    readOutsideMerged: async () => false,
    readRun: (task) => {
      const run = world.runs?.[task.issue]
      return run ? { ...NO_RUN, recorded: true, ...run } : NO_RUN
    }
  }
  const open: OpenIssue[] = Object.entries(world.plans).flatMap(([plan, tasks]) =>
    tasks.map((task) => ({ number: task.issue, labels: [{ name: `vinaya/tranche:${plan}` }] }))
  )
  return {
    reads,
    listOpenIssues: async () => open,
    source: { getTrancheSnapshot: async (slug) => snapshot(slug, world.plans[slug] ?? []) },
    branches
  }
}

function folder(issue: number, lock?: string): void {
  const directory = runPath(runtimeDir, issue, { area: 'task' })
  mkdirSync(directory, { recursive: true })
  if (lock !== undefined) writeFileSync(join(directory, DRIVER_LOCK_FILENAME), lock)
}

const summary = (rows: Awaited<ReturnType<typeof readQueue>>['rows']) =>
  rows.map((row) => [row.issue, row.starts, row.reason])

describe('the list across every plan', () => {
  test('every plan: the older Issue is listed and taken first', async () => {
    const queue = await readQueue(
      deps({ plans: { 'a-plan': [{ id: '1', issue: 20 }], 'b-plan': [{ id: '1', issue: 10 }] } }),
      1
    )
    expect(summary(queue.rows)).toEqual([
      [10, true, ''],
      [20, false, 'waiting for capacity (1/1)']
    ])
  })

  test('every plan: two plans that reuse a task number keep their own branches', async () => {
    const world = deps({ plans: { 'a-plan': [{ id: '1', issue: 10 }], 'b-plan': [{ id: '1', issue: 20 }] } })
    const queue = await readQueue(world, 2)
    expect(world.branches).toEqual(['task/a-plan/1', 'task/b-plan/1'])
    expect(queue.rows.map((row) => [row.plan, row.task, row.starts])).toEqual([
      ['a-plan', '1', true],
      ['b-plan', '1', true]
    ])
  })

  test("every plan: a conflict named only by the other plan's task holds the task", async () => {
    const queue = await readQueue(
      deps({
        plans: { 'a-plan': [{ id: '1', issue: 10, conflictsWith: ['#20'] }], 'b-plan': [{ id: '1', issue: 20 }] }
      }),
      4
    )
    expect(summary(queue.rows)).toEqual([
      [10, true, ''],
      [20, false, 'waiting on conflicting #10']
    ])
  })

  test("every plan: a dependency on another plan's task holds until that task is merged", async () => {
    const plans = {
      'a-plan': [{ id: '1', issue: 10 }],
      'b-plan': [{ id: '1', issue: 20, dependsOn: ['#10'] }]
    }
    expect(summary((await readQueue(deps({ plans }), 4)).rows)[1]).toEqual([20, false, 'waiting on #10'])
    expect(summary((await readQueue(deps({ plans, merged: [10] }), 4)).rows)).toEqual([
      [10, false, 'its pull request is merged'],
      [20, true, '']
    ])
  })

  test('every plan: every working loop uses one place, a waiting or published loop none', async () => {
    const plans = { 'a-plan': [10, 11, 12, 13].map((issue, i) => ({ id: String(i + 1), issue })) }
    // 90 and 91 are a loop by hand and a single Issue's loop; 92 waits for a person and 93 is published.
    for (const issue of [10, 90, 91, 92, 93]) folder(issue)
    const pause = { reason: 'escalation' as const, disposition: 'awaiting_ruling' as const }
    const queue = await readQueue(
      deps({
        plans,
        runs: {
          10: { driverLive: true },
          90: { driverLive: true },
          91: { driverLive: true },
          92: { driverLive: true, pause },
          93: { driverLive: true, publishedRound: 1 }
        }
      }),
      4
    )
    // Three places are used, so of four places one is free, and the listed loop counts once.
    expect(summary(queue.rows)).toEqual([
      [10, false, 'running'],
      [11, true, ''],
      [12, false, 'waiting for capacity (4/4)'],
      [13, false, 'waiting for capacity (4/4)']
    ])
  })

  test('every plan: a folder that cannot be read uses a place and is named', async () => {
    folder(90, 'not json')
    folder(10, 'not json')
    const queue = await readQueue(
      deps({
        plans: {
          'a-plan': [
            { id: '1', issue: 10 },
            { id: '2', issue: 11 },
            { id: '3', issue: 12 }
          ]
        }
      }),
      3
    )
    expect(queue.unreadableFolders).toEqual([10, 90])
    expect(summary(queue.rows)).toEqual([
      [10, false, 'its task folder cannot be read'],
      [11, true, ''],
      [12, false, 'waiting for capacity (3/3)']
    ])
  })

  test('every plan: a plan with a finding is listed with it and the others go on', async () => {
    const queue = await readQueue(
      deps({
        plans: {
          'a-plan': [
            { id: '1', issue: 10, dependsOn: ['7'] },
            { id: '2', issue: 11 }
          ],
          'b-plan': [{ id: '1', issue: 20 }]
        }
      }),
      4
    )
    expect(summary(queue.rows)).toEqual([
      [10, false, 'its plan does not validate'],
      [11, false, 'its plan does not validate'],
      [20, true, '']
    ])
    expect(queue.invalidPlans.map(({ plan }) => plan)).toEqual(['a-plan'])
    expect(queue.invalidPlans[0]?.findings.join('\n')).toContain('Depends-on names 7')
  })

  test('every plan: an edge naming no Issue is a finding of its plan and the others go on', async () => {
    const world = deps({
      plans: {
        'a-plan': [{ id: '1', issue: 10, dependsOn: ['#999'], conflictsWith: ['#998'] }],
        'b-plan': [{ id: '1', issue: 20 }]
      }
    })
    const { readForge } = world.reads
    let reads = 0
    world.reads.readForge = async (batch, tasks) => {
      reads++
      const named = tasks.flatMap((task) => [...task.dependsOn, ...task.conflictsWith])
      const missing = ['#999', '#998'].filter((edge) => named.includes(edge))
      if (missing.length > 0) {
        throw new Error(
          missing.map((edge) => `gh: Could not resolve to an Issue with the number of ${edge.slice(1)}.`).join('\n')
        )
      }
      return readForge(batch, tasks)
    }
    const queue = await readQueue(world, 4)
    expect(reads).toBe(2)
    expect(summary(queue.rows)).toEqual([
      [10, false, 'its plan does not validate'],
      [20, true, '']
    ])
    expect(queue.invalidPlans).toEqual([
      {
        plan: 'a-plan',
        findings: [
          'task 1 (Issue #10): names #999, which is no Issue',
          'task 1 (Issue #10): names #998, which is no Issue'
        ]
      }
    ])
  })

  test('every plan: the failure of a plan read carries no control character', async () => {
    const world = deps({ plans: { 'a-plan': [{ id: '1', issue: 10 }] } })
    world.source = {
      getTrancheSnapshot: async () => {
        throw new Error('bad \u001b[2J\u202e answer')
      }
    }
    await expect(readQueue(world, 1)).rejects.toThrow('Cannot read plan a-plan: bad \\u{1b}[2J\\u{202e} answer')
  })

  test('every plan: a plan with an unfinished batch is listed as held by it', async () => {
    const batch = recordBatch(runtimeDir, repo, { tranche: 'a-plan', agent: 'claude', capacity: 1 }, [
      { id: '1', issue: 10, dependsOn: [], conflictsWith: [] }
    ])
    const queue = await readQueue(
      deps({
        plans: { 'a-plan': [{ id: '1', issue: 10 }], 'b-plan': [{ id: '1', issue: 20 }] }
      }),
      1
    )
    expect(summary(queue.rows)).toEqual([
      [10, false, `held by the unfinished batch ${batch.id} of its plan`],
      [20, true, '']
    ])
  })
})

describe('the plans as the batch over every plan reads them', () => {
  test('every plan: a known task is closed when its Issue is, and held when its plan no longer lists it', async () => {
    const world: World = { plans: { 'a-plan': [{ id: '1', issue: 10 }], 'b-plan': [{ id: '1', issue: 20 }] } }
    const queue = deps(world)
    const reader = createPlanReader(queue)
    const known = await reader.read([])
    expect(known.map((task) => [task.issue, task.plan?.tranche, task.closed])).toEqual([
      [10, 'a-plan', undefined],
      [20, 'b-plan', undefined]
    ])

    // Issue 10 is closed; Issue 20 stays open and loses its plan's label.
    queue.listOpenIssues = async () => [{ number: 20, labels: [] }]
    const after = await reader.read(known)
    expect(after.map((task) => [task.issue, task.closed, task.plan?.hold])).toEqual([
      [10, true, undefined],
      [20, undefined, 'its plan no longer lists it']
    ])
  })

  test('every plan: a plan published under the reserved name starts nothing and is named', async () => {
    const lines: string[] = []
    const reader = createPlanReader(deps({ plans: { 'all-plans': [{ id: '1', issue: 10 }] } }), (line) =>
      lines.push(line)
    )
    expect(await reader.read([])).toEqual([])
    await reader.read([])
    expect(lines).toEqual([
      'plan all-plans starts nothing: its name all-plans is reserved for the batch over every plan'
    ])
  })
})

describe('the list of open Issues a queue is made from', () => {
  test('is every open task the tracker holds, with its labels and last change, past any former limit', async () => {
    let next = 0
    const tracker = createMemoryTracker({ reference: () => String(++next), now: () => '2026-01-01T00:00:00Z' })
    for (let i = 0; i < 1_001; i++) await tracker.createTask({ title: `task ${i}`, labels: ['vinaya/backlog'] })
    await tracker.updateTask('1', { state: 'closed' })
    const open = await listOpenIssues({ owner: 'acme', repo: 'widgets' }, async () => tracker)
    expect(open).toHaveLength(1_000)
    expect(open[0]).toEqual({ number: 2, labels: [{ name: 'vinaya/backlog' }], updatedAt: '2026-01-01T00:00:00Z' })
  })

  test('a list that cannot be read is an error, never an empty queue', async () => {
    const tracker = createMemoryTracker({ faults: { listTasks: 'offline' } })
    await expect(listOpenIssues({ owner: 'acme', repo: 'widgets' }, async () => tracker)).rejects.toThrow('offline')
  })
})
