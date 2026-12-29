import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSyncBudgeted, stripVinayaEnv } from '@harness/kernel/conformance/unit/process-fixture'
import { runTaskContinue } from '@harness/workflow/integration/cli-services.js'
import { taskContinueCommand } from '../../src/commands/task-continue.js'

const INDEX_PATH = fileURLToPath(new URL('../../src/index.ts', import.meta.url))

const bunThere = { find: () => '/somewhere/bun', needed: () => '', missingNotice: () => '' }
const taskContinue = (args: string[], run: Parameters<typeof taskContinueCommand>[1]) =>
  taskContinueCommand(args, run, bunThere)

let home: string
let err: string[]

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'vinaya-task-continue-cli-'))
  err = []
  spyOn(console, 'error').mockImplementation((...args: unknown[]) => void err.push(args.join(' ')))
})

afterEach(() => {
  process.exitCode = 0
  rmSync(home, { recursive: true, force: true })
})

describe('task continue', () => {
  test('task continue: the real entry reads the real records of the checkout and, with --list, starts nothing', () => {
    const env = { ...stripVinayaEnv(), HOME: home }
    const run = (command: string, args: string[]) =>
      spawnSyncBudgeted(command, args, { cwd: home, encoding: 'utf8', env })
    expect(run('git', ['init', '-q']).status).toBe(0)
    expect(run('git', ['remote', 'add', 'origin', 'https://github.com/example/widgets.git']).status).toBe(0)
    const batch = join(home, '.vinaya', 'runtime', 'example-widgets', 'batches', 'example', 'widgets', 'plan')
    mkdirSync(join(batch, 'control'), { recursive: true, mode: 0o700 })
    const id = '11111111-1111-4111-8111-111111111111'
    // No process has this number: the batch was cut off.
    const gone = { pid: 2_000_000_000, startedAt: 'then', command: 'bun' }
    writeFileSync(
      join(batch, 'control', 'batch-process.json'),
      JSON.stringify({ version: 1, batchId: id, first: gone, current: gone, logFile: null })
    )
    writeFileSync(
      join(batch, 'batch.json'),
      JSON.stringify({
        version: 1,
        id,
        repo: { owner: 'example', repo: 'widgets' },
        tranche: 'plan',
        createdAt: '2026-12-01T00:00:00.000Z',
        agent: 'claude',
        capacity: 2,
        tasks: []
      }),
      { mode: 0o600 }
    )

    const result = run('bun', [INDEX_PATH, 'task', 'continue', '--list'])

    expect(result.stdout).toContain('batch plan: will start it again (agent claude, capacity 2)')
    expect(result.status).toBe(0)
  })

  test('task continue: the command and its service start what the records on disk name', async () => {
    const repo = { owner: 'example', repo: 'widgets' }
    const batch = join(home, 'batches', 'example', 'widgets', 'plan')
    mkdirSync(join(batch, 'control'), { recursive: true, mode: 0o700 })
    const id = '11111111-1111-4111-8111-111111111111'
    const gone = { pid: 2_000_000_000, startedAt: 'then', command: 'bun' }
    writeFileSync(
      join(batch, 'control', 'batch-process.json'),
      JSON.stringify({ version: 1, batchId: id, first: gone, current: gone, logFile: null })
    )
    writeFileSync(
      join(batch, 'batch.json'),
      JSON.stringify({
        version: 1,
        id,
        repo,
        tranche: 'plan',
        createdAt: '2026-12-01T00:00:00.000Z',
        agent: 'codex',
        capacity: 1,
        tasks: []
      }),
      { mode: 0o600 }
    )
    const started: string[][] = []
    const out: string[] = []

    await taskContinue([], (input) =>
      runTaskContinue(input, {
        runtimeDir: home,
        repo,
        say: (line) => void out.push(line),
        // Neither the computer's room nor its pause is this test's to depend on.
        room: () => ({
          disk: () => ({ free: null, unread: [] }),
          memory: async () => ({ availableBytes: null, totalBytes: 1 })
        }),
        hostPause: () => null,
        startBatch: async (_scope, argv) => {
          started.push(argv)
          return { pid: 1, logFile: null, started: true }
        }
      })
    )

    expect(started).toEqual([['batch', 'run', 'plan', '--agent', 'codex', '--capacity', '1']])
    expect(out).toContain('batch plan: running (process 1)')
    expect(process.exitCode).toBe(0)
  })

  test('task continue: the command hands its flag to the run and ends with its code', async () => {
    const inputs: unknown[] = []
    await taskContinue([], async (input) => {
      inputs.push(input)
      return { exitCode: 1 }
    })
    expect(process.exitCode).toBe(1)
    await taskContinue(['--list'], async (input) => {
      inputs.push(input)
      return { exitCode: 0 }
    })
    expect(inputs).toEqual([{ list: false }, { list: true }])
    await taskContinue(['--now'], runTaskContinue)
    expect(process.exitCode).toBe(2)
    expect(err.join('\n')).toContain('Usage: vinaya task continue [--list]')
  })
})
