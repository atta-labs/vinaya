import { describe, expect, test } from 'bun:test'
import type { z } from 'zod'
import { KERNEL_CONFIG_KEYS } from '@harness/kernel/config/schema/config-schema'
import { CONFIG_KEY_ORDER, VinayaConfigSchema, VinayaConfigShape } from '../../integration/config/compose'
import {
  decisionRecordsPathIssue,
  isDefaultedAgentVendorPath,
  resolveCollisionThreshold,
  resolveGateCutovers,
  resolveReleaseActor,
  resolveReviewPolicy,
  riskyPathMatcher,
  VINAYA_CONFIG_SECTION,
  VINAYA_GLOBAL_ONLY_KEYS
} from '../../integration/config/vinaya-config-section'

// The keys this process owns: review policy, gate cutovers, prose rules, the
// collision threshold, the release actor, principals, tokens collection, and the
// keys that name its roles, briefs, review loop and plans.
const VINAYA_KEYS = [
  'roles',
  'briefSchema',
  'principals',
  'releaseActor',
  'tokens',
  'blastRadius',
  'proseGates',
  'projects',
  'dispatch',
  'batch',
  'factoryMode',
  'vibeAutoMerge',
  'hardSettings',
  'riskyChanges',
  'scopeBoundary',
  'agentLocalPorts',
  'agentPackageServers',
  'reviewPolicy',
  'securityScan',
  'gateCutovers',
  'planning',
  'prePush',
  'report',
  'decisionRecords',
  'generatedOutputs',
  'commits'
]

describe("Vinaya's configuration section", () => {
  test('refuses unusable riskyChanges entries with the field name', () => {
    for (const entry of [
      {},
      { paths: ['src'], person: 'octocat' },
      { name: 'Billing', paths: ['src'] },
      { name: 'Billing', person: 'octocat' },
      { name: '', paths: ['src'], person: 'octocat' },
      { name: 'Billing', paths: ['src'], person: 'not a login' },
      ...[[], [''], ['/src'], ['src/../made-up'], ['!src']].map((paths) => ({
        name: 'Billing',
        paths,
        person: 'octocat'
      }))
    ]) {
      const parsed = VinayaConfigSchema.safeParse({ riskyChanges: [entry] })
      expect(parsed.success).toBe(false)
      if (!parsed.success) expect(parsed.error.issues.every(({ path }) => path[0] === 'riskyChanges')).toBe(true)
    }
  })

  test.each([
    ['src', ['src', 'src/a.ts', 'src/a/b.ts'], ['src-old/a.ts', 'Src/a.ts']],
    ['src/', ['src', 'src/a.ts'], ['src-old']],
    ['**/migrations/', ['db/migrations/1.sql', 'migrations/a/b.sql'], ['db/migrations.sql', 'db/old-migrations/1.sql']],
    ['apps/*/payments/', ['apps/web/payments/charge.ts', 'apps/web/payments'], ['apps/a/b/payments/charge.ts']],
    ['apps/*/payments', ['apps/web/payments/a/b.ts'], ['apps/web/payments-old/a.ts']],
    ['src/pay*/', ['src/payments/charge.ts'], ['src/other/pay.ts']],
    ['src/*.ts', ['src/a.ts', 'src/.ts'], ['src/a/b.ts', 'src/a.tsx']],
    ['src/**', ['src/a.ts', 'src/a/b.ts'], ['lib/a.ts']],
    ['**/*.json', ['a.json', 'a/b/c.json'], ['a.jsonc']],
    ['a/**/b', ['a/b', 'a/x/y/b'], ['a/xb', 'ab']],
    ['a[1]?.(x)*', ['a[1]?.(x)y'], ['a1.(x)y']]
  ])('the listed path %s matches what it names and nothing else', (path, matching, other) => {
    const matches = riskyPathMatcher(path)
    expect(matching.filter((file) => !matches(file))).toEqual([])
    expect(other.filter(matches)).toEqual([])
  })

  test('many overlapping wildcards cost a bounded time on a long file name', () => {
    const matches = riskyPathMatcher(`${'*a'.repeat(30)}b`)
    const started = performance.now()
    expect(matches('a'.repeat(4000))).toBe(false)
    expect(performance.now() - started).toBeLessThan(5000)
  })

  test('owns exactly its keys, and the composition places every kernel and section key once', () => {
    expect<string[]>([...VINAYA_CONFIG_SECTION.keys]).toEqual(VINAYA_KEYS)
    expect(Object.keys(VINAYA_CONFIG_SECTION.fragment)).toEqual(VINAYA_KEYS)
    expect<string[]>([...CONFIG_KEY_ORDER].sort()).toEqual([...KERNEL_CONFIG_KEYS, ...VINAYA_KEYS].sort())
    expect(Object.keys(VinayaConfigShape)).toEqual([...CONFIG_KEY_ORDER])
  })

  test('every key has exactly one place in the order', () => {
    expect(new Set(CONFIG_KEY_ORDER).size).toBe(CONFIG_KEY_ORDER.length)
  })

  test("the decision-records rule reads the section's doctrine root and adds its issue after every field's", () => {
    const parsed = VinayaConfigSchema.safeParse({
      decisionRecords: { path: 'docs/doctrine/adr' },
      proseGates: { doctrineRoot: 'docs/doctrine' }
    })
    expect(parsed.success).toBe(false)
    if (parsed.success) return
    expect(parsed.error.issues.map((i) => [i.path.join('.'), i.message])).toEqual([
      [
        'decisionRecords.path',
        'must be outside the doctrine tree "docs/doctrine" — decision records belong to this repository, not to the doctrine it ships'
      ]
    ])
    expect(decisionRecordsPathIssue('docs/adr', undefined)).toBeNull()
    const ctx: z.RefinementCtx = { addIssue: () => {}, path: [] }
    expect(() => VINAYA_CONFIG_SECTION.refinements[0]?.({}, ctx)).not.toThrow()
  })

  test('the section resolvers default, and refuse a present invalid value', () => {
    expect(resolveReleaseActor(null)).toBe('github-actions[bot]')
    expect(resolveCollisionThreshold({ planning: { collisionThreshold: 0 } })).toBe(0)
    expect(resolveGateCutovers({ gateCutovers: { objectivesSinceIssue: 5 } }).objectivesSinceIssue).toBe(5)
    expect(() => resolveReviewPolicy({ reviewPolicy: { maxRounds: 0 } })).toThrow('reviewPolicy.maxRounds "0"')
  })

  test('hardSettings accepts a setting, a group, a nested setting and an empty list', () => {
    for (const hardSettings of [['factoryMode'], ['reviewPolicy'], ['reviewPolicy.maxRounds', 'logs.otlp.url'], []]) {
      expect(VinayaConfigSchema.safeParse({ hardSettings }).success).toBe(true)
    }
  })

  test('hardSettings refuses a misspelled name, naming it, and a value that is no list, naming the key', () => {
    const refusal = (hardSettings: unknown) => {
      const result = VinayaConfigSchema.safeParse({ hardSettings })
      return result.success ? '' : result.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('\n')
    }
    for (const name of ['reviewPolicy.maxRound', 'factorymode', 'reviewPolicy.', 'maxRounds']) {
      expect(refusal(['factoryMode', name])).toContain(`"${name}" is not a setting`)
    }
    for (const value of ['reviewPolicy', { reviewPolicy: true }, true]) {
      expect(refusal(value)).toContain('hardSettings: must be a list of setting names')
    }
  })

  test('an unrecorded agent selection defaults the command-emitter paths', () => {
    expect(isDefaultedAgentVendorPath('.claude/commands/vinaya.md', {})).toBe(true)
    expect(isDefaultedAgentVendorPath('.gemini/commands/vinaya.toml', { agents: [] })).toBe(false)
  })

  test('the machine-wide file may not set roles, principals, the release actor, tokens or commits', () => {
    expect(Object.keys(VINAYA_GLOBAL_ONLY_KEYS)).toEqual(['roles', 'principals', 'releaseActor', 'tokens', 'commits'])
    expect(VINAYA_GLOBAL_ONLY_KEYS.principals.present({ principals: ['a'] })).toBe(true)
    expect(VINAYA_GLOBAL_ONLY_KEYS.principals.warning('/g.json')).toContain(
      '"principals" in the global config is ignored'
    )
  })
})
