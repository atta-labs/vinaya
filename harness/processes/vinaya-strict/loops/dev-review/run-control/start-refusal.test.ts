import { describe, expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { CommandRecord, RecordScope } from '@harness/kernel/log/outside-log'
import {
  dispatchPremiseRefusals,
  reviewRecordReason,
  checkStaleAgainstRemote
} from '@harness/workflow/tools/task-contract/brief-assembly.js'
import { liveBatchRefusal } from './batch-background.js'
import { hostPauseRefusalText } from './host-pause.js'
import { freshStartReadinessRefusal } from './start-readiness.js'
import {
  launchWithStartMark,
  recordBuild,
  recordStart,
  START_MARK_ENV,
  type StartRefusalKind,
  startRefusalKind
} from './start-refusal.js'
import { taskHoldStartRefusal } from './task-hold.js'
import { engineStartRefusal } from './task-run-engine.js'
import { RunTaskRefusedError } from './task-run.js'

const HEAD = 'a'.repeat(40)
const TIP = 'b'.repeat(40)

const held = await taskHoldStartRefusal(
  () => 7,
  () => ({ kind: 'held', setBy: 'ada', setAt: '2026-12-01T00:00:00.000Z' })
)
const unread = await taskHoldStartRefusal(
  () => {
    throw new Error('boom')
  },
  () => null
)

const cases: [string, unknown, StartRefusalKind][] = [
  [
    'a paused computer',
    hostPauseRefusalText({ kind: 'paused', pausedBy: 'ada', pausedAt: '2026-12-01T00:00:00.000Z', reason: 'x' }),
    'host_paused'
  ],
  ['a held task', held?.message, 'task_held'],
  ['an Issue that cannot be read', unread?.message, 'code_host_unanswered'],
  [
    'a live batch',
    liveBatchRefusal('plan', {
      id: 'batch',
      first: { pid: 1 },
      current: { pid: 1 },
      logFile: null
    } as unknown as Parameters<typeof liveBatchRefusal>[1]),
    'task_running'
  ],
  ['a missing Engine program', engineStartRefusal('/nowhere', () => false), 'program_missing'],
  [
    'a missing runtime',
    engineStartRefusal(
      '/engine',
      () => true,
      () => null
    ),
    'program_missing'
  ],
  ['a program that does not spawn', spawnSync('vinaya-no-such-program').error, 'program_missing'],
  ['a code host limit', new Error('gh: API rate limit exceeded'), 'code_host_rate_limit'],
  ['a stale review record', reviewRecordReason({ state: 'stale', changed: ['the Surface'] }), 'review_record_stale'],
  ['a missing review record', reviewRecordReason({ state: 'missing' }), 'review_record_missing'],
  [
    'a review record that cannot be read',
    reviewRecordReason({ state: 'unread', reason: 'timed out' }),
    'code_host_unanswered'
  ],
  [
    'a checkout behind the default branch',
    checkStaleAgainstRemote(HEAD, () => ({ branch: 'main', sha: TIP }))[0],
    'checkout_not_current'
  ],
  ['a remote that does not answer', checkStaleAgainstRemote(HEAD, () => null)[0], 'code_host_unanswered'],
  [
    'a stated fact that no longer holds',
    dispatchPremiseRefusals('## Premises\n- `src/gone.ts` contains `created`\n', 'revision', 'all', () => null).join(
      '\n'
    ),
    'stated_fact_stale'
  ],
  [
    'a task that is not ready, quoting a code host failure in its check',
    freshStartReadinessRefusal({ ready: false, output: 'dispatch-gate depends-on: an ambiguous edge' }),
    'task_not_ready'
  ],
  ['an error that carries its kind', new RunTaskRefusedError('any words at all', 'run_cancelled'), 'run_cancelled'],
  ['an error nothing names', new Error('something unforeseen'), 'other']
]

describe('the kind of a refused start', () => {
  for (const [name, error, kind] of cases) {
    test(`${name} is ${kind}`, () => {
      expect(error).toBeTruthy()
      expect(startRefusalKind(error)).toBe(kind)
    })
  }
})

describe('the record of a start', () => {
  function written(run: (write: (record: CommandRecord, scope?: RecordScope) => void) => void) {
    const records: [CommandRecord, RecordScope | undefined][] = []
    run((record, scope) => records.push([record, scope]))
    return records
  }

  test('names the task and the kind, and no word of the error', () => {
    const error = new Error('secret words of the refusal')
    const records = written((write) =>
      recordStart({ tranche: 'plan', n: 2, issue: 41 }, startRefusalKind(error), write)
    )
    expect(records).toEqual([
      [{ action: 'task_start', target: 'task:plan/2 issue:41', result: 'refused', errorType: 'other' }, { task: 41 }]
    ])
    expect(JSON.stringify(records)).not.toContain('secret')
  })

  test('a start that goes on has no kind, and a batch is named by itself', () => {
    expect(written((write) => recordStart({ issue: 41 }, null, write))[0]?.[0]).toEqual({
      action: 'task_start',
      target: 'issue:41',
      result: 'ok'
    })
    expect(written((write) => recordStart({ batch: 'plan' }, 'task_held', write))).toEqual([
      [{ action: 'batch_start', target: 'plan', result: 'refused', errorType: 'task_held' }, undefined]
    ])
  })

  test('a Log that cannot be written throws nothing', () => {
    expect(() =>
      recordStart({ issue: 1 }, 'other', () => {
        throw new Error('the Log is not writable')
      })
    ).not.toThrow()
  })
})

describe('the record of a start, through the real writer into a Log folder', () => {
  /** Every record a process of its own writes for one start, read back from the folder under its own home. */
  function recordsOfStart(subject: Parameters<typeof recordStart>[0]): string {
    const root = mkdtempSync(join(tmpdir(), 'vinaya-start-title-'))
    try {
      const repo = join(root, 'repo')
      mkdirSync(join(repo, '.git'), { recursive: true })
      writeFileSync(join(repo, '.git', 'config'), '[remote "origin"]\n\turl = https://github.com/acme/widgets.git\n')
      const { VINAYA_TASK: _task, VINAYA_RUNTIME_DIR: _runtime, ...env } = process.env
      const module = JSON.stringify(join(import.meta.dir, 'start-refusal'))
      const child = spawnSync(
        process.execPath,
        ['-e', `require(${module}).recordStart(${JSON.stringify(subject)}, null)`],
        { cwd: repo, env: { ...env, HOME: root }, encoding: 'utf8' }
      )
      expect(child.status).toBe(0)
      return readdirSync(root, { recursive: true, encoding: 'utf8' })
        .filter((name) => name.endsWith('.logs.jsonl'))
        .map((name) => readFileSync(join(root, name), 'utf8'))
        .join('')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }

  test("writes a known title in the field a run's own records use", () => {
    const records = recordsOfStart({ issue: 41, title: 'A task with a title' })
    expect(records).toContain('vinaya.command.completed')
    expect(records).toContain('vinaya.work.title')
    expect(records).toContain('A task with a title')
  })

  test('writes the record as before when no title is known', () => {
    const records = recordsOfStart({ issue: 41 })
    expect(records).toContain('vinaya.command.completed')
    expect(records).not.toContain('vinaya.work.title')
  })
})

describe('the mark of a launched command', () => {
  test('is found only when the command recorded its start, and leaves the environment as it was', () => {
    const run = (child: string) => {
      const module = JSON.stringify(join(import.meta.dir, 'start-refusal'))
      const launched = launchWithStartMark(() =>
        spawnSync(process.execPath, ['-e', child.replace('MODULE', module)], { env: { ...process.env } })
      )
      expect(launched.child.status).toBe(0)
      return launched.recorded()
    }
    expect(run("require(MODULE).recordStart({ issue: 1 }, 'other', () => {})")).toBe(true)
    expect(run('process.exit(0)')).toBe(false)
    expect(process.env[START_MARK_ENV]).toBeUndefined()
  })
})

describe('the record of a build', () => {
  test('holds the plan name, result and optional fixed kind', () => {
    const records: CommandRecord[] = []
    recordBuild('export-lists-v1', 'review_findings', (record) => records.push(record))
    recordBuild('export-lists-v1', null, (record) => records.push(record))
    expect(records).toEqual([
      { action: 'plan_build', target: 'export-lists-v1', result: 'refused', errorType: 'review_findings' },
      { action: 'plan_build', target: 'export-lists-v1', result: 'ok' }
    ])
  })

  test('records a usage limit as its own kind', () => {
    const records: CommandRecord[] = []
    recordBuild('export-lists-v1', 'usage_limit', (record) => records.push(record))
    expect(records[0]).toMatchObject({ result: 'refused', errorType: 'usage_limit' })
  })

  test('swallows a write failure', () => {
    expect(() =>
      recordBuild('export-lists-v1', 'publish_refused', () => {
        throw new Error('the Log is not writable')
      })
    ).not.toThrow()
  })
})
