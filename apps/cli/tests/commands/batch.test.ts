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

describe('batch run over every plan', () => {
  const never = (async () => {
    throw new Error('a batch must not start')
  }) as Run

  test('every plan: --all --dry-run is accepted without a plan name and prints the table', async () => {
    const inputs: unknown[] = []
    await batchRunCommand(['--all', '--dry-run', '--capacity', '2'], never, async (input, hooks) => {
      inputs.push(input)
      hooks.onTable('the table')
    })
    expect(inputs).toEqual([{ capacity: 2 }])
    expect(out).toEqual(['the table'])
    expect(process.exitCode ?? 0).toBe(0)
  })

  for (const [args, message] of [
    [['plan', '--agent', 'claude', '--dry-run'], '--dry-run works only together with --all.'],
    [['--all', '--agent', 'claude'], '--all works only together with --dry-run'],
    [['plan', '--all', '--dry-run'], '--all lists every plan: it takes no tranche slug.']
  ] as const) {
    test(`every plan: ${args.join(' ')} is refused and names what is wrong`, async () => {
      let listed = false
      await batchRunCommand([...args], never, async () => {
        listed = true
      })
      expect(err.join('\n')).toContain(message)
      expect(process.exitCode).toBe(2)
      expect(listed).toBe(false)
    })
  }
})
