import { installVinayaCheckRegistry } from '@harness/workflow/checks/registry'
installVinayaCheckRegistry()

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import {
  customHooksPath,
  readCoreHooksPath,
  resolveHookDir,
  setCoreHooksPath
} from '@harness/kernel/connectors/git/detect.js'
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
import { runInit } from '../../src/commands/init.js'
import { runUpgrade } from '../../src/commands/upgrade.js'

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

describe("the warning that a git hook lost Vinaya's part", () => {
  const installed = mkdtempSync(join(tmpdir(), 'gate-warning-installed-'))
  const worktree = `${installed}-worktree`
  const names = ['pre-commit', 'commit-msg', 'pre-push']
  const paths = names.map((name) => `.vinaya/hooks/${name}`)
  const foreign = '#!/bin/sh\nnpx lint-staged\n'
  const original = new Map<string, string>()
  let config = ''

  const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' })
  const detectRepo = async () => ({ repoRoot: installed, owner: 'o', repo: 'r' })
  const write = (path: string, content: string) => writeFileSync(join(installed, path), content, 'latin1')
  const hookWarnings = () => events.filter((event) => event.includes("Vinaya's part is gone"))

  beforeAll(async () => {
    spyOn(process.stdout, 'write').mockImplementation(() => true)
    spyOn(console, 'log').mockImplementation(() => {})
    git(installed, 'init', '-q', '-b', 'main')
    git(installed, 'config', 'user.email', 'test@example.com')
    git(installed, 'config', 'user.name', 'Test')
    const code = await runInit(['--yes'], {
      detectRepo,
      checkGhAuth: async () => true,
      labelGateway: () => ({ exists: async () => true, create: async () => {} }),
      hookDirFor: resolveHookDir,
      customHooksPath,
      setHooksPath: setCoreHooksPath,
      confirm: async () => true
    })
    expect(code).toBe(0)
    for (const path of paths) original.set(path, readFileSync(join(installed, path), 'latin1'))
    config = readFileSync(join(installed, 'vinaya.config.json'), 'utf8')
  })

  afterEach(() => {
    for (const [path, content] of original) {
      rmSync(join(installed, path), { recursive: true, force: true })
      write(path, content)
    }
    write('vinaya.config.json', config)
  })

  afterAll(() => {
    rmSync(installed, { recursive: true, force: true })
    rmSync(worktree, { recursive: true, force: true })
  })

  const damages = {
    'all three hooks written anew': {
      lost: paths,
      apply: () => {
        for (const path of paths) write(path, foreign)
      }
    },
    'one hook written anew': { lost: paths.slice(0, 1), apply: () => write(paths[0] as string, foreign) },
    'one hook deleted': { lost: paths.slice(2), apply: () => rmSync(join(installed, paths[2] as string)) }
  }

  for (const [name, start] of Object.entries(forms)) {
    for (const [damage, { lost, apply }] of Object.entries(damages)) {
      test(`${name} names ${damage} before it starts`, async () => {
        apply()
        await start(reading('allowed', installed))
        expect(events).toHaveLength(2)
        expect(events[1]).toBe('run')
        for (const path of paths) expect(events[0]?.includes(path)).toBe(lost.includes(path))
        expect(events[0]).toContain("commits or pushes run without Vinaya's checks on this computer")
        expect(events[0]).toContain('`vinaya upgrade`')
      })
    }
  }

  test('a real install warns after its hooks are overwritten, and no longer after upgrade', async () => {
    for (const path of paths) write(path, foreign)
    await forms['batch run'](reading('allowed', installed))
    expect(hookWarnings()).toHaveLength(1)

    const code = await runUpgrade(['--yes'], {
      detectRepo,
      hookDirFor: resolveHookDir,
      readHooksPath: readCoreHooksPath,
      setHooksPath: setCoreHooksPath,
      confirm: async () => true
    })
    expect(code).toBe(0)
    events = []
    await forms['batch run'](reading('allowed', installed))
    expect(events).toEqual(['run'])
  })

  const silent = {
    'hooks in order': () => {},
    'an older part': () => {
      const path = paths[0] as string
      const older = (original.get(path) as string).replace('# <<< vinaya:managed', 'true\n# <<< vinaya:managed')
      expect(older).not.toBe(original.get(path))
      write(path, older)
    },
    'a hook in another language': () => write(paths[0] as string, '#!/usr/bin/env node\n'),
    'unclear marker lines': () => write(paths[0] as string, `${foreign}# >>> vinaya:managed:pre-commit >>>\n`),
    'a project without a recorded hook': () => {
      const parsed = JSON.parse(config)
      parsed.managed.blocks = []
      write('vinaya.config.json', JSON.stringify(parsed))
      for (const path of paths) write(path, foreign)
    },
    'an unreadable configuration': () => {
      write('vinaya.config.json', '{')
      for (const path of paths) write(path, foreign)
    },
    'an unreadable hook': () => {
      const path = join(installed, paths[0] as string)
      rmSync(path)
      mkdirSync(path)
    }
  }

  for (const [name, arrange] of Object.entries(silent)) {
    test(`${name} prints nothing and starts the work`, async () => {
      arrange()
      for (const start of Object.values(forms)) await start(reading('allowed', installed))
      expect(events).toEqual(['run', 'run', 'run'])
    })
  }

  test('a process of a batch prints nothing and starts the work', async () => {
    for (const path of paths) write(path, foreign)
    for (const [name] of saved) {
      events = []
      process.env[name] = 'set by the batch'
      await forms['batch run'](reading('blocked', installed))
      delete process.env[name]
      expect(events).toEqual(['run'])
    }
  })

  test('a blocked gate and lost hooks print both warnings once', async () => {
    for (const path of paths) write(path, foreign)
    for (const start of Object.values(forms)) {
      events = []
      await start(reading('blocked', installed))
      expect(events).toHaveLength(3)
      expect(hookWarnings()).toHaveLength(1)
      expect(events.filter((event) => event.includes('the review gate cannot start'))).toHaveLength(1)
      expect(events[2]).toBe('run')
    }
  })

  test("a gate reading that never answers still leaves the hooks' warning", async () => {
    for (const path of paths) write(path, foreign)
    await forms['batch run'](reading('silent', installed))
    expect(events).toHaveLength(2)
    expect(hookWarnings()).toHaveLength(1)
    expect(events[1]).toBe('run')
  })

  test('a linked worktree judges the hooks it shares with the main folder', async () => {
    git(installed, 'commit', '-q', '--allow-empty', '--no-verify', '-m', 'Chore: start')
    git(installed, 'worktree', 'add', '-q', worktree, '-b', 'side')
    const parsed = JSON.parse(config)
    parsed.managed.blocks = [{ path: '.git/hooks/pre-commit', marker: 'pre-commit', comment: 'hash' }]
    writeFileSync(join(worktree, 'vinaya.config.json'), JSON.stringify(parsed))
    mkdirSync(join(installed, '.git/hooks'), { recursive: true })
    write('.git/hooks/pre-commit', original.get(paths[0] as string) as string)
    await forms['batch run'](reading('allowed', worktree))
    expect(events).toEqual(['run'])

    events = []
    write('.git/hooks/pre-commit', foreign)
    await forms['batch run'](reading('allowed', worktree))
    expect(hookWarnings()[0]).toContain('.git/hooks/pre-commit')
  })
})
