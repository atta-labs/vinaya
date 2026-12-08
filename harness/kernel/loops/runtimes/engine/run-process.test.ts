import { describe, expect, test } from 'bun:test'
import { MemorySaver } from '@langchain/langgraph'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRunControl, type RoleBinaryConfig, type SpawnFn, type SpawnedProcessLike } from '@attalabs/vinaya-engine'
import type { GeneratedAgentConfig } from '@harness/kernel/isolation/policy'
import { loadProcess } from '@harness/kernel/dev-process-socket/loader/load-process'
import {
  createRoleLauncher,
  resumeProcessRun,
  startProcessRun,
  type ProcessBindings,
  type ProcessRunOptions
} from './run-process'

// A sample process with one mechanical step, one agent step and one decision
// that loops back to the agent step once.
const FLOW = `schema_version: "2.0"
id: sample-flow
display_name: Sample
description: Sample flow.
experimental: true
benchmarked: false
defaults:
  model: process-supplied
agents:
  - role: worker
steps:
  - { id: prepare, type: mechanical, action: sample.prepare }
  - id: work
    type: agent
    role: worker
    prompt_template: "Work on {{question}}."
    permission: worker/grants.yaml
    working_directory: "."
    max_turns: 5
  - id: check
    type: mechanical
    action: sample.check
    decision: { examine: work, if_true: work, if_false: finish, max_revisions: 2 }
  - { id: finish, type: mechanical, action: sample.finish }
`

function sampleProcess() {
  const folder = mkdtempSync(join(tmpdir(), 'engine-runtime-'))
  mkdirSync(join(folder, 'worker'))
  writeFileSync(join(folder, 'worker', 'grants.yaml'), 'role: worker\n')
  writeFileSync(join(folder, 'flow.yaml'), FLOW)
  writeFileSync(join(folder, 'process.yaml'), 'id: sample\nversion: "1"\nflow: flow.yaml\nroles:\n  - worker\n')
  return { folder, loaded: loadProcess(folder) }
}

function fakeAgentProcess(onKill: () => void, exitCode = 0): SpawnedProcessLike {
  const closeListeners: Array<(code: number | null) => void> = []
  let stdoutListener: ((chunk: string) => void) | undefined
  return {
    stdin: {
      write: () => {},
      end: () => {
        setTimeout(() => {
          stdoutListener?.('{"type":"result","session_id":"s1"}\n')
          for (const listener of closeListeners) listener(exitCode)
        }, 0)
      }
    },
    stdout: {
      on: (_event, listener) => {
        stdoutListener = listener as (chunk: string) => void
      }
    },
    stderr: { on: () => {} },
    on: ((event: string, listener: (code: number | null) => void) => {
      if (event === 'close') closeListeners.push(listener)
    }) as SpawnedProcessLike['on'],
    kill: () => {
      onKill()
      for (const listener of closeListeners) listener(null)
    }
  }
}

function harness(overrides: Partial<ProcessBindings> = {}) {
  const calls: Record<string, number> = {}
  const spawned: string[] = []
  const count = (name: string) => {
    calls[name] = (calls[name] ?? 0) + 1
  }
  const step = (name: string) => {
    count(name)
    return { exitCode: 0 }
  }
  const role: RoleBinaryConfig = {
    command: 'worker-agent',
    buildArgs: () => ['--run'],
    allowedPermissions: ['worker/grants.yaml']
  }
  const checks: number[] = [1, 0]
  const bindings: ProcessBindings = {
    actions: {
      'sample.prepare': () => step('prepare'),
      'sample.check': () => step('check'),
      'sample.finish': () => step('finish')
    },
    decisions: { check: () => (checks.shift() ?? 0) !== 0 },
    roles: { worker: role },
    ...overrides
  }
  const spawnFn: SpawnFn = (command) => {
    spawned.push(command)
    return fakeAgentProcess(() => {})
  }
  const { folder, loaded } = sampleProcess()
  const options: ProcessRunOptions = {
    process: loaded,
    question: 'the sample',
    bindings,
    checkpointer: new MemorySaver(),
    workingDirectoryRoot: folder,
    spawnFn
  }
  return { options, calls, spawned }
}

function* filesUnder(path: string): Generator<string> {
  for (const entry of readdirSync(path)) {
    const full = join(path, entry)
    if (statSync(full).isDirectory()) yield* filesUnder(full)
    else yield full
  }
}

describe('engine runtime', () => {
  test('no file under the engine runtime names a particular process', () => {
    const forbidden = new RegExp(['vi', 'naya'].join(''), 'i')
    // The public run-control test and the capability matrix prove the published command line against the
    // engine runtime, so they name that package; they are not the runtime's own source.
    const provingTheCommandLine = new Set([
      'dev-review-engine-capability-matrix.md',
      'dev-review-engine-capability-matrix.json',
      'dev-review-engine-capability-matrix.test.ts',
      'public-run-control.test.ts'
    ])
    // The engine package's own name is where the runtime comes from, not a process it names.
    const enginePackage = new RegExp(['@attalabs/', 'vi', 'naya', '-engine'].join(''), 'g')
    const offending = [...filesUnder(import.meta.dir)]
      .filter((file) => !provingTheCommandLine.has(file.slice(file.lastIndexOf('/') + 1)))
      .filter((file) => forbidden.test(readFileSync(file, 'utf8').replace(enginePackage, '')))
    expect(offending).toEqual([])
  })

  test('runs the Flow through the engine package executor, looping back once', async () => {
    const { options, calls, spawned } = harness()
    const outcome = await startProcessRun(options)
    expect(outcome.reason).toBe('completed')
    expect(spawned).toEqual(['worker-agent', 'worker-agent'])
    expect(calls).toEqual({ prepare: 1, check: 2, finish: 1 })
  })

  test('a completed turn keeps its session and tool effects when the socket pathname disappears', async () => {
    const { options } = harness()
    const control = createRunControl()
    let effects = 0
    options.spawnFn = () => {
      effects++
      return fakeAgentProcess(() => {})
    }
    options.control = control
    options.bindings = {
      ...options.bindings,
      actions: {
        ...options.bindings.actions,
        'sample.check': () => {
          control.halt('observe completed session')
          return { exitCode: 0 }
        }
      }
    }
    options.agentRedispatch = { lost: () => 'socket missing' }
    const outcome = await startProcessRun(options)
    expect(effects).toBe(1)
    expect(outcome.reason).toBe('paused')
    if (outcome.reason === 'paused') expect(outcome.checkpoint?.sessions.work).toBe('s1')
  })

  test('a failed turn with a lost tool transport is named and never replayed', async () => {
    const { options } = harness()
    let effects = 0
    options.spawnFn = () => {
      effects++
      return fakeAgentProcess(() => {}, 1)
    }
    options.agentRedispatch = { lost: () => 'socket missing' }
    const outcome = await startProcessRun(options)
    expect(effects).toBe(1)
    expect(outcome.reason).toBe('failed')
    if (outcome.reason === 'failed') expect(outcome.error).toContain('tool-host-transport-failure')
  })

  test('a halt pauses the run and a resume on the same checkpointer does not replay finished steps', async () => {
    const control = createRunControl()
    const { options, calls } = harness()
    options.bindings = {
      ...options.bindings,
      actions: {
        ...options.bindings.actions,
        'sample.prepare': () => {
          control.halt('stop')
          calls.prepare = (calls.prepare ?? 0) + 1
          return { exitCode: 0 }
        }
      }
    }
    options.control = control
    const paused = await startProcessRun(options)
    expect(paused.reason).toBe('paused')
    const resumed = await resumeProcessRun({ ...options, control: undefined }, paused.identity)
    expect(resumed.reason).toBe('completed')
    expect(calls.prepare).toBe(1)
  })

  test('a step that refuses is not recorded: the resume runs it again, and only it', async () => {
    const control = createRunControl()
    const { options, calls, spawned } = harness()
    let refusing = true
    options.bindings = {
      ...options.bindings,
      actions: {
        ...options.bindings.actions,
        'sample.check': () => {
          calls.check = (calls.check ?? 0) + 1
          if (!refusing) return { exitCode: 0 }
          control.halt('refused')
          return { exitCode: 1, refused: true }
        }
      },
      decisions: { check: () => false }
    }
    options.control = control
    const paused = await startProcessRun(options)
    expect(paused.reason).toBe('paused')
    if (paused.reason === 'paused') {
      expect(paused.haltReason).toBe('refused')
      // The checkpoint holds the refused step pending, never its result.
      expect(paused.checkpoint?.results.check).toBeUndefined()
    }
    refusing = false
    const resumed = await resumeProcessRun({ ...options, control: undefined }, paused.identity)
    expect(resumed.reason).toBe('completed')
    // The step that refused ran again; the steps before it, completed, did not.
    expect(calls).toEqual({ prepare: 1, check: 2, finish: 1 })
    expect(spawned).toEqual(['worker-agent'])
  })

  test('a Flow action with no registry entry is refused by name before any step runs', async () => {
    const { options, calls, spawned } = harness()
    const { 'sample.check': _omitted, ...actions } = options.bindings.actions
    options.bindings = { ...options.bindings, actions }
    await expect(startProcessRun(options)).rejects.toThrow('sample.check')
    expect(calls).toEqual({})
    expect(spawned).toEqual([])
  })

  test('a Flow role with no launcher is refused by name before any step runs', async () => {
    const { options, calls, spawned } = harness({ roles: {} })
    await expect(startProcessRun(options)).rejects.toThrow('worker')
    expect(calls).toEqual({})
    expect(spawned).toEqual([])
  })

  test('a Flow decision with no registry entry is refused by name before any step runs', async () => {
    const { options, calls, spawned } = harness({ decisions: {} })
    await expect(startProcessRun(options)).rejects.toThrow('Decision "check"')
    expect(calls).toEqual({})
    expect(spawned).toEqual([])
  })

  test('the role launcher writes the adapter files and launches with the adapter argv', () => {
    const dir = mkdtempSync(join(tmpdir(), 'engine-launcher-'))
    const generated: GeneratedAgentConfig = {
      vendor: 'claude-code',
      launch: ['agent', '-p', '--settings', 'role.json'],
      env: { HOME_HINT: 'x' },
      files: { 'role.json': '{}\n', 'hooks/pre.mjs': '// hook\n' },
      executableFiles: ['hooks/pre.mjs']
    }
    const launcher = createRoleLauncher(generated, { generatedDir: dir, allowedPermissions: ['worker/grants.yaml'] })
    expect(launcher.command).toBe('agent')
    expect(launcher.buildArgs({ permission: 'worker/grants.yaml', maxTurns: 1 })).toEqual([
      '-p',
      '--settings',
      'role.json'
    ])
    expect(launcher.env).toEqual({ HOME_HINT: 'x' })
    expect(readFileSync(join(dir, 'role.json'), 'utf8')).toBe('{}\n')
    expect(statSync(join(dir, 'hooks/pre.mjs')).mode & 0o111).not.toBe(0)
  })
})
