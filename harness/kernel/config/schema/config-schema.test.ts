import { describe, expect, test } from 'bun:test'
import { z } from 'zod'
import {
  hookBlockPathRule,
  isSafeRepoRelPath,
  KERNEL_CHECK_ENTRY_FIELDS,
  KERNEL_CONFIG_KEYS,
  kernelConfigFragment,
  lintEnvDeclarations,
  resolveAgentVendors,
  resolveLogsHeaderValues,
  resolveLogsReadHeadersFor,
  resolveLogsSetting,
  resolveRuntimeDirSetting,
  resolveTaskRunner,
  resolveTrustAnchorLogsDestination,
  resolveTrustAnchorRuntimeDir
} from './config-schema'
import { orderedShape } from './process-config-section'

// A process of the test's own: two vendors, one hook folder, a free-form event grammar, and one extra check field.
const fragment = kernelConfigFragment({
  agentVendors: ['alpha', 'beta'] as const,
  hookBlockPrefixes: ['.hooks/'],
  logEvents: z.record(z.string(), z.object({ kind: z.string() })),
  checkEntryFields: { ...KERNEL_CHECK_ENTRY_FIELDS, owner: z.string().optional() }
})
const schema = z.object(fragment)
const issues = (value: unknown) => {
  const parsed = schema.safeParse(value)
  return parsed.success ? [] : parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`)
}

test('accepts an OTLP address independent of the legacy destination and requires its own URL', () => {
  const otlp = { url: 'https://collector.example', headers: { authorization: 'Bearer ${TOKEN}' } }
  for (const destination of [{}, { folder: '/logs' }, { url: 'https://legacy.example' }]) {
    const logs = { ...destination, otlp }
    expect(schema.parse({ logs }).logs).toEqual(logs)
  }
  expect(issues({ logs: { url: 'https://legacy.example', otlp: { headers: otlp.headers } } })).not.toEqual([])
})

describe('logs.readHeaders requires an address to read from', () => {
  const otlp = { url: 'https://collector.example' }
  const readHeaders = { authorization: 'Bearer ${READ_TOKEN}' }
  const refusal = ['logs: logs: readHeaders requires otlp or url']
  const cases: [string, Record<string, unknown>, string[]][] = [
    ['otlp and readHeaders are accepted', { otlp, readHeaders }, []],
    ['url and readHeaders are accepted', { url: 'https://legacy.example', readHeaders }, []],
    ['folder, otlp and readHeaders are accepted', { folder: '/logs', otlp, readHeaders }, []],
    ['readHeaders alone is refused', { readHeaders }, refusal],
    ['folder and readHeaders are refused', { folder: '/logs', readHeaders }, refusal]
  ]
  for (const [name, logs, expected] of cases) {
    test(name, () => {
      expect(issues({ logs })).toEqual(expected)
    })
  }
})

describe('the kernel configuration schema', () => {
  test('declares exactly the kernel keys', () => {
    expect(Object.keys(fragment)).toEqual([...KERNEL_CONFIG_KEYS])
  })

  test('a check entry carries the fields it is given, and its anyOf keys must name themselves once', () => {
    expect(issues({ checks: { a: { run: 'x', scope: 'diff', owner: 'me' } } })).toEqual([])
    expect(issues({ checks: { a: { run: 'x', scope: 'diff', env: { TOKEN: { anyOf: ['GH', 'GH'] } } } } })).toEqual([
      'checks.a.env.TOKEN.anyOf: env.TOKEN.anyOf has duplicate members',
      'checks.a.env.TOKEN.anyOf: env.TOKEN.anyOf must include "TOKEN" itself as a member'
    ])
  })

  test('the managed manifest takes the vendors and hook folders the process supplies', () => {
    const manifest = { version: 3, files: ['a.md'], labels: [], agents: ['alpha'] }
    expect(
      issues({ managed: { ...manifest, blocks: [{ path: '.hooks/pre-push', marker: 'm', comment: 'hash' }] } })
    ).toEqual([])
    expect(
      issues({ managed: { ...manifest, blocks: [{ path: '.git/hooks/x', marker: 'm', comment: 'hash' }] } })
    ).toEqual(['managed.blocks.0.path: must start with one of .hooks/ (byte-exact, case-sensitive)'])
    expect(issues({ managed: { ...manifest, blocks: [], agents: ['gamma'] } })).toHaveLength(1)
    expect(hookBlockPathRule(['.hooks/']).isCanonical('.hooks/')).toBe(false)
  })

  test('logs takes one destination, headers only with a url, and the process event grammar', () => {
    expect(issues({ logs: { folder: '/var/log', url: 'https://example.test' } })).toEqual([
      'logs: logs: set at most one of folder/url'
    ])
    expect(issues({ logs: { folder: 'relative' } })).toHaveLength(1)
    expect(issues({ logs: { url: 'https://example.test', events: { ping: { kind: 'x' } } } })).toEqual([])
    expect(issues({ logs: false })).toEqual([])
  })

  test('logPublish is refused naming its replacement, and runtimeDir must be absolute', () => {
    expect(issues({ logPublish: {} })[0]).toContain('configure `logs` instead')
    expect(issues({ runtimeDir: 'runs' })).toEqual(['runtimeDir: runtimeDir: must be an absolute path'])
  })
})

describe('the findings thresholds', () => {
  test('positive numbers are accepted and an absent key is accepted', () => {
    expect(issues({ findings: { minRuns: 2, count: 2, rounds: 4, minutes: 90.5 } })).toEqual([])
    expect(issues({ findings: {} })).toEqual([])
    expect(issues({})).toEqual([])
    expect(schema.parse({}).findings).toBeUndefined()
  })

  test('a zero, negative or non-numeric threshold is refused', () => {
    expect(issues({ findings: { minRuns: 0 } })).not.toEqual([])
    expect(issues({ findings: { count: -1 } })).not.toEqual([])
    expect(issues({ findings: { rounds: '5' } })).not.toEqual([])
    expect(issues({ findings: { minutes: Number.NaN } })).not.toEqual([])
    expect(issues({ findings: { other: 1 } })).not.toEqual([])
  })
})

describe('the council run limit', () => {
  test('a positive whole number and an absent key are accepted', () => {
    expect(issues({ council: { maxRuns: 5 } })).toEqual([])
    expect(issues({ council: {} })).toEqual([])
    expect(schema.parse({}).council).toBeUndefined()
  })

  test('zero, a fraction, text and an unknown field are refused, naming the field', () => {
    for (const value of [0, -2, 1.5, '5']) {
      const found = issues({ council: { maxRuns: value } })
      expect(found).toHaveLength(1)
      expect(found[0]).toContain('council.maxRuns')
    }
    expect(issues({ council: { other: 1 } })).not.toEqual([])
  })
})

describe('council.automatic', () => {
  const full = { agent: 'claude', model: 'm-1', merges: 3, minutes: 10, perDay: 1 }
  const automatic = (over: object) => issues({ council: { automatic: { ...full, ...over } } })

  test('a full setting is accepted', () => {
    expect(automatic({})).toEqual([])
    expect(automatic({ agent: 'codex', minutes: 90 })).toEqual([])
  })

  test('one without the agent or the model is refused, naming the field', () => {
    for (const field of ['agent', 'model'] as const) {
      const found = automatic({ [field]: undefined })
      expect(found).toHaveLength(1)
      expect(found[0]).toContain(`council.automatic.${field}`)
    }
    expect(automatic({ model: '' })[0]).toContain('council.automatic.model')
    expect(automatic({ agent: 'gemini' })[0]).toContain('council.automatic.agent')
  })

  test('an unknown field is refused, naming it', () => {
    const found = automatic({ everyDay: 1 })
    expect(found).toHaveLength(1)
    expect(found[0]).toContain('council.automatic')
    expect(found[0]).toContain('everyDay')
  })

  test('a number that is not positive and whole is refused, naming the field', () => {
    for (const field of ['merges', 'minutes', 'perDay'])
      for (const value of [0, -1, 12.5, '12', undefined]) {
        const found = automatic({ [field]: value })
        expect(found).toHaveLength(1)
        expect(found[0]).toContain(`council.automatic.${field}`)
      }
  })

  test('less than 10 minutes is refused', () => {
    expect(automatic({ minutes: 9 })[0]).toContain('council.automatic.minutes')
  })
})

describe('council.advisor', () => {
  const full = { agent: 'claude', model: 'm-1', checkerModel: 'm-2', perDay: 4 }
  const advisor = (over: object) => issues({ council: { advisor: { ...full, ...over } } })

  test('the full setting is accepted', () => {
    expect(advisor({})).toEqual([])
    expect(advisor({ agent: 'codex', perDay: 1 })).toEqual([])
  })

  test('a missing model is refused by name', () => {
    for (const field of ['model', 'checkerModel']) {
      const found = advisor({ [field]: undefined })
      expect(found).toHaveLength(1)
      expect(found[0]).toContain(`council.advisor.${field}`)
    }
  })

  test('a limit of 0 is refused by name', () => {
    const found = advisor({ perDay: 0 })
    expect(found).toHaveLength(1)
    expect(found[0]).toContain('council.advisor.perDay')
  })

  test('an unknown field is refused by name', () => {
    const found = advisor({ everyDay: 1 })
    expect(found).toHaveLength(1)
    expect(found[0]).toContain('council.advisor')
    expect(found[0]).toContain('everyDay')
  })
})

describe('the kernel configuration resolvers', () => {
  test('runtimeDir and logs resolve from the working tree, and an unattended read only when the default branch agrees', () => {
    expect(resolveRuntimeDirSetting(null)).toBeNull()
    expect(resolveTrustAnchorRuntimeDir('/a', { runtimeDir: '/a' })).toBe('/a')
    expect(resolveTrustAnchorRuntimeDir('/a', { runtimeDir: '/b' })).toBeNull()
    const local = resolveLogsSetting({ logs: { url: 'https://example.test', headers: { A: 'local' } } })
    expect(local).toEqual({ url: 'https://example.test', headers: { A: 'local' } })
    expect(
      resolveTrustAnchorLogsDestination(local ?? { folder: '/x' }, {
        logs: { url: 'https://example.test', headers: { A: 'anchored' } }
      })
    ).toEqual({ url: 'https://example.test', headers: { A: 'anchored' } })
    expect(resolveTrustAnchorLogsDestination({ folder: '/x' }, { logs: { folder: '/y' } })).toBeNull()
  })

  test('read headers apply only to the server address the same configuration names', () => {
    const older = 'https://older.example.test/events'
    const readHeaders = { authorization: 'read' }
    expect(resolveLogsReadHeadersFor(older, { logs: { url: older, readHeaders } })).toEqual(readHeaders)
    expect(
      resolveLogsReadHeadersFor(older, { logs: { otlp: { url: 'https://collector.example.test' }, readHeaders } })
    ).toBeUndefined()
    expect(
      resolveLogsReadHeadersFor(older, { logs: { url: 'https://other.example.test/events', readHeaders } })
    ).toBeUndefined()
    expect(resolveLogsReadHeadersFor(older, { logs: { url: older } })).toBeUndefined()
    expect(resolveLogsReadHeadersFor(older, { logs: false })).toBeUndefined()
    expect(resolveLogsReadHeadersFor(older, null)).toBeUndefined()
  })

  test('header references resolve from the environment, an unset one to the empty string', () => {
    // A literal `${NAME}` reference, written with `$` concatenated so it is never read as a template placeholder.
    const reference = (name: string) => `$${'{'}${name}}`
    expect(resolveLogsHeaderValues({ A: `Bearer ${reference('T')}`, B: reference('MISSING') }, { T: 'tok' })).toEqual({
      A: 'Bearer tok',
      B: ''
    })
    expect(resolveLogsHeaderValues(undefined, {})).toBeUndefined()
  })

  test('the runner is the Engine under both its names, refuses the removed runner by name, and refuses an unknown name', () => {
    expect(resolveTaskRunner(undefined, null)).toBe('vinaya-engine')
    expect(resolveTaskRunner(undefined, {})).toBe('vinaya-engine')
    expect(resolveTaskRunner(undefined, { runner: 'vinaya-engine' })).toBe('vinaya-engine')
    expect(resolveTaskRunner('vinaya-engine', null)).toBe('vinaya-engine')
    // The Engine's name before the rename still selects the Engine, from a setting or from the flag.
    expect(resolveTaskRunner(undefined, { runner: 'atta-engine' })).toBe('vinaya-engine')
    expect(resolveTaskRunner('atta-engine', null)).toBe('vinaya-engine')
    // The removed runner is refused from the flag, and from a setting that reached the resolver unparsed.
    const removed =
      'the standalone runner was removed; delete the `runner` setting or the `--runner` flag and the task runs on the Engine'
    expect(() => resolveTaskRunner('standalone', null)).toThrow(removed)
    expect(() => resolveTaskRunner(undefined, { runner: 'standalone' } as never)).toThrow(removed)
    expect(() => resolveTaskRunner('other', null)).toThrow('runner: expected vinaya-engine')
  })

  test('a `runner` setting loads under both Engine names and is refused, with the removal message, for the removed runner', () => {
    expect(issues({ runner: 'vinaya-engine' })).toEqual([])
    expect(issues({ runner: 'atta-engine' })).toEqual([])
    expect(issues({ runner: 'standalone' })).toEqual([
      'runner: the standalone runner was removed; delete the `runner` setting or the `--runner` flag and the task runs on the Engine'
    ])
    expect(issues({ runner: 'other' })).toEqual(["runner: expected 'vinaya-engine'"])
  })

  test('an unrecorded vendor selection is every vendor; a recorded empty one stays empty', () => {
    expect([...resolveAgentVendors(undefined, ['alpha', 'beta'])]).toEqual(['alpha', 'beta'])
    expect([...resolveAgentVendors({ agents: [] }, ['alpha', 'beta'])]).toEqual([])
  })

  test('env lint flags literal booleans and high-entropy literals', () => {
    const warnings = lintEnvDeclarations({ c: { env: { A: 'true', B: 'aB3dE5gH7jK9mN1pQ3sT5', C: true } } })
    expect(warnings).toHaveLength(2)
    expect(isSafeRepoRelPath('../x')).toBe(false)
  })
})

describe('the limits a repository sets', () => {
  test('missionControl takes two times in minutes and refuses a quiet time that is not the smaller, defaults counted', () => {
    const order = ['missionControl: missionControl: quietMinutes must be less than presumedDeadMinutes']
    for (const good of [
      {},
      { quietMinutes: 8, presumedDeadMinutes: 20 },
      { quietMinutes: 9 },
      { presumedDeadMinutes: 6 }
    ])
      expect(issues({ missionControl: good })).toEqual([])
    for (const bad of [{ quietMinutes: 20, presumedDeadMinutes: 20 }, { quietMinutes: 10 }, { presumedDeadMinutes: 5 }])
      expect(issues({ missionControl: bad })).toEqual(order)
    expect(issues({ missionControl: { quietMinutes: 0.5 } })).toEqual([
      'missionControl.quietMinutes: missionControl.quietMinutes: must be at least 1'
    ])
    expect(issues({ missionControl: { quiet: 5 } })).toHaveLength(1)
  })

  test('logs.sendSeconds is from 1 to 60, and logs.keepUnsentDays a whole number of days', () => {
    for (const logs of [{ sendSeconds: 1 }, { sendSeconds: 60 }, { keepUnsentDays: 1 }])
      expect(issues({ logs })).toEqual([])
    for (const logs of [{ sendSeconds: 0 }, { sendSeconds: 61 }, { keepUnsentDays: 0 }, { keepUnsentDays: 1.5 }])
      expect(issues({ logs })).not.toEqual([])
  })
})

describe('ordered composition of fragments', () => {
  test('places each key in the given order', () => {
    const shape = orderedShape(['b', 'a'], { a: z.string() }, { b: z.number() })
    expect(Object.keys(shape)).toEqual(['b', 'a'])
  })

  test('refuses a key two fragments declare, a key with no place, and a place with no key', () => {
    expect(() => orderedShape(['a'], { a: z.string() }, { a: z.string() })).toThrow('declared by two fragments')
    expect(() => orderedShape(['a'], { a: z.string(), b: z.string() })).toThrow('has no place in the order')
    expect(() => orderedShape(['a', 'c'], { a: z.string() })).toThrow('no fragment declares it')
  })
})
