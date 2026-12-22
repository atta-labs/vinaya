import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import { batchRunCommand } from '../../src/commands/batch.js'

type Run = Parameters<typeof batchRunCommand>[1]

let out: string[]
let err: string[]

beforeEach(() => {
  out = []
  err = []
  spyOn(console, 'log').mockImplementation((...args: unknown[]) => void out.push(args.join(' ')))
  spyOn(console, 'error').mockImplementation((...args: unknown[]) => void err.push(args.join(' ')))
})

afterEach(() => {
  process.exitCode = 0
})

describe('batch run command', () => {
  test('the usage text names the flag', async () => {
    await batchRunCommand(['--help'], (async () => ({ exitCode: 0 })) as Run)
    expect(out.join('\n')).toContain('[--background]')
  })

  test('the flag reaches the run and the handle prints its four facts', async () => {
    const inputs: unknown[] = []
    await batchRunCommand(['plan', '--agent', 'codex', '--background'], async (input, hooks) => {
      inputs.push(input)
      hooks.onBackground({ pid: 4242, logFile: '/runtime/batch-process.log', started: true })
      return { exitCode: 0 }
    })
    expect(inputs).toEqual([{ tranche: 'plan', agent: 'codex', model: undefined, effort: undefined, background: true }])
    const text = out.join('\n')
    expect(text).toContain('4242')
    expect(text).toContain('Log file: /runtime/batch-process.log')
    expect(text).toContain('tail -f /runtime/batch-process.log')
    expect(text).toContain('kill 4242')
    expect(process.exitCode ?? 0).toBe(0)
  })

  test('a failed background start exits non-zero with its reason', async () => {
    await batchRunCommand(['plan', '--agent', 'claude', '--background'], async () => {
      throw new Error('The batch ended before it was running:\nplan does not validate')
    })
    expect(err.join('\n')).toContain('plan does not validate')
    expect(process.exitCode).toBe(1)
  })

  test('a start without the flag prints the batch record as before', async () => {
    const inputs: unknown[] = []
    await batchRunCommand(['plan', '--agent', 'claude'], async (input, hooks) => {
      inputs.push(input)
      hooks.onRecord({ id: 'batch-1' })
      return { exitCode: 3 }
    })
    expect(inputs).toEqual([{ tranche: 'plan', agent: 'claude', model: undefined, effort: undefined }])
    expect(JSON.parse(out.join('\n'))).toEqual({ id: 'batch-1' })
    expect(process.exitCode).toBe(3)
  })
})
