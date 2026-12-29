import { afterAll, afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { REVIEW_WORKFLOW_PATH } from '@harness/kernel/gates/ring1-ci/workflows/managed-workflow-paths.js'
import { loadGateTrigger } from '@harness/workflow/integration/cli-services.js'
import { BATCH_LOG_FILE_ENV } from '@harness/workflow/loops/dev-review/run-control/batch-background.js'
import { BATCH_SUPERVISOR_ENV } from '@harness/workflow/loops/dev-review/run-control/batch-source-copies.js'
import { batchRunCommand } from '../../src/commands/batch.js'
import {
  buildCommand,
  GATE_READ_LIMIT_MS,
  type GateReadDeps,
  warnWhenGateCannotStart
} from '../../src/commands/build.js'

const bunThere = { find: () => '/somewhere/bun', needed: () => '', missingNotice: () => '' }

const root = mkdtempSync(join(tmpdir(), 'gate-warning-'))
mkdirSync(dirname(join(root, REVIEW_WORKFLOW_PATH)), { recursive: true })
writeFileSync(join(root, REVIEW_WORKFLOW_PATH), 'name: review\n')
const bare = mkdtempSync(join(tmpdir(), 'gate-warning-bare-'))

type Answer = 'blocked' | 'allowed' | 'private' | 'unknown' | 'silent'

let asked: string[]
let events: string[]

function reading(answer: Answer, repoRoot = root): GateReadDeps {
  return {
    detectRepo: async () => ({ repoRoot, owner: 'o', repo: 'r' }),
    limitMs: 50,
    readGitHub: (path) => {
      asked.push(path)
      if (answer === 'silent') return new Promise(() => {})
      if (answer === 'unknown') return Promise.reject(new Error('refused'))
      if (path === 'repos/o/r') return Promise.resolve({ visibility: answer === 'private' ? 'private' : 'public' })
      if (path.endsWith('?per_page=100')) {
        const policies = answer === 'allowed' ? [{ id: 1, enforcement: 'active' }] : []
        return Promise.resolve({ total_count: policies.length, policies })
      }
      return Promise.resolve({
        enforcement: 'active',
        rules: [{ type: 'restrict_action_events', parameters: { allowed_events: ['pull_request_target'] } }]
      })
    }
  }
}

const ran = async () => {
  events.push('run')
}

const build = (args: string[], gate: GateReadDeps) =>
  buildCommand(
    args,
    async () => {
      await ran()
      return { kind: 'started', message: 'started' }
    },
    bunThere,
    () => warnWhenGateCannotStart(loadGateTrigger, gate)
  )

const batch = (args: string[], gate: GateReadDeps) =>
  batchRunCommand(
    args,
    async () => {
      await ran()
      return { exitCode: 0 }
    },
    bunThere,
    () => warnWhenGateCannotStart(loadGateTrigger, gate)
  )

const forms = {
  'build <document>': (gate: GateReadDeps) => build(['idea.md', '--agent', 'claude'], gate),
  'build --approve': (gate: GateReadDeps) => build(['--approve', 'sha256:a'], gate),
  'batch run': (gate: GateReadDeps) => batch(['plan', '--agent', 'claude'], gate)
}

const saved = [BATCH_LOG_FILE_ENV, BATCH_SUPERVISOR_ENV].map((name) => [name, process.env[name]] as const)

beforeEach(() => {
  asked = []
  events = []
  for (const [name] of saved) delete process.env[name]
  spyOn(console, 'error').mockImplementation((...args: unknown[]) => void events.push(args.join(' ')))
  spyOn(console, 'log').mockImplementation(() => {})
  spyOn(process.stdout, 'write').mockImplementation(() => true)
})

afterEach(() => {
  process.exitCode = 0
  for (const [name, value] of saved) {
    if (value === undefined) delete process.env[name]
    else process.env[name] = value
  }
})

afterAll(() => {
  rmSync(root, { recursive: true, force: true })
  rmSync(bare, { recursive: true, force: true })
})

describe('the warning that the review gate cannot start', () => {
  for (const [name, start] of Object.entries(forms)) {
    test(`${name} prints it once on standard error before it starts`, async () => {
      await start(reading('blocked'))
      expect(events).toHaveLength(2)
      expect(events[0]).toContain('the review gate cannot start')
      expect(events[0]).toContain('pull requests will not merge')
      expect(events[0]).toContain('vinaya init --dry-run --diff')
      expect(events[1]).toBe('run')
    })

    test(`${name} says nothing when the gate can start, is not needed, or could not be read`, async () => {
      for (const answer of ['allowed', 'private', 'unknown'] as const) await start(reading(answer))
      await start(reading('blocked', bare))
      expect(events).toEqual(['run', 'run', 'run', 'run'])
    })
  }

  test('a reading that never answers lets the run start within the limit', async () => {
    const began = Date.now()
    await forms['batch run'](reading('silent'))
    expect(events).toEqual(['run'])
    expect(Date.now() - began).toBeLessThan(2_000)
    expect(GATE_READ_LIMIT_MS).toBeLessThanOrEqual(10_000)
  })

  test('the background form prints it in the starting process, and the processes of the batch print nothing', async () => {
    await batch(['plan', '--agent', 'claude', '--background'], reading('blocked'))
    expect(events.filter((event) => event.includes('cannot start'))).toHaveLength(1)
    for (const [name] of saved) {
      events = []
      asked = []
      process.env[name] = 'set by the batch'
      await batch(['plan', '--agent', 'claude'], reading('blocked'))
      delete process.env[name]
      expect(events).toEqual(['run'])
      expect(asked).toEqual([])
    }
  })

  test('--help, a usage error and --dry-run never ask', async () => {
    const gate = reading('blocked')
    await build(['--help'], gate)
    await build([], gate)
    await batch(['--help'], gate)
    await batch(['plan'], gate)
    await batch(['--all', '--dry-run'], gate)
    expect(asked).toEqual([])
  })
})
