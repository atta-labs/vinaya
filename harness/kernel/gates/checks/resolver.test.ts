import { settingsFrom } from '@harness/kernel/config/loader/config-provider.js'
import { describe, expect, it } from 'bun:test'
import type { CheckEntry } from '../../config/schema/config-schema'
import {
  bareKeyRejectedDiagnostic,
  isValidNamespacedKey,
  overriddenReplacesCoreDiagnostic,
  reasonRequiredDiagnostic,
  resolveChecks,
  sanitizeKeyForDisplay,
  sanitizeReasonForDisplay
} from './resolver'
import type { CheckSpec } from './contract'

const CORE: CheckSpec[] = [
  { name: 'doc-coverage', run: 'bin/doc-coverage', scope: 'diff' },
  { name: 'coherence', run: 'bin/coherence', scope: 'full' }
]

function entry(overrides: Partial<CheckEntry> = {}): CheckEntry {
  return { run: 'scripts/custom.ts', scope: 'full', ...overrides }
}

describe('isValidNamespacedKey', () => {
  it('accepts a well-formed namespaced key', () => {
    expect(isValidNamespacedKey('myteam/lint')).toBe(true)
  })

  it('rejects a key with no slash', () => {
    expect(isValidNamespacedKey('badkey')).toBe(false)
  })

  it('rejects a key with more than one slash', () => {
    expect(isValidNamespacedKey('a/b/c')).toBe(false)
  })

  it('rejects an empty segment', () => {
    expect(isValidNamespacedKey('/x')).toBe(false)
    expect(isValidNamespacedKey('x/')).toBe(false)
  })

  it('rejects a segment not matching [a-z0-9][a-z0-9-]*', () => {
    expect(isValidNamespacedKey('MyTeam/lint')).toBe(false)
    expect(isValidNamespacedKey('myteam/Lint')).toBe(false)
    expect(isValidNamespacedKey('-myteam/lint')).toBe(false)
  })

  it('rejects the reserved `vinaya` prefix as an exact segment match', () => {
    expect(isValidNamespacedKey('vinaya/x')).toBe(false)
  })

  it('accepts a prefix that merely starts with `vinaya` but is not an exact match', () => {
    expect(isValidNamespacedKey('vinayatools/x')).toBe(true)
  })
})

describe('resolveChecks', () => {
  it('classifies every core entry as default when config is undefined', () => {
    const result = resolveChecks(CORE, undefined)
    expect(result.failures).toEqual([])
    expect(result.resolved).toHaveLength(2)
    for (const r of result.resolved) {
      expect(r.state).toBe('default')
      expect(r.source).toBe('core')
    }
  })

  it('classifies every core entry as default when config is an empty object', () => {
    const result = resolveChecks(CORE, settingsFrom({ checks: {} }))
    expect(result.resolved.every((r) => r.state === 'default')).toBe(true)
    expect(result.failures).toEqual([])
  })

  it('an exact-key match overrides the core entry, replacing it in place', () => {
    const result = resolveChecks(
      CORE,
      settingsFrom({ checks: { 'doc-coverage': entry({ scope: 'full', reason: 'gated elsewhere' }) } })
    )
    expect(result.resolved).toHaveLength(2)
    const overridden = result.resolved.find((r) => r.name === 'doc-coverage')
    expect(overridden?.state).toBe('overridden')
    expect(overridden?.source).toBe('config')
    expect(overridden?.reason).toBe('gated elsewhere')
    // Complete replacement: `include` is never inherited from the core default,
    // and the replaced spec's own fields (here just `scope`) come from config.
    // The reason is the resolver's own field and never reaches the spec.
    expect(overridden?.spec).toEqual({ name: 'doc-coverage', run: 'scripts/custom.ts', scope: 'full' })
  })

  it('an override with no reason is a failure and leaves the core check resolved as default', () => {
    const result = resolveChecks(CORE, settingsFrom({ checks: { 'doc-coverage': entry() } }))
    expect(result.failures).toHaveLength(1)
    expect(result.failures[0]).toMatchObject({ key: 'doc-coverage', kind: 'missing-reason' })
    expect(result.resolved).toHaveLength(2)
    const kept = result.resolved.find((r) => r.name === 'doc-coverage')
    expect(kept).toMatchObject({ state: 'default', source: 'core' })
    expect(kept?.spec.run).toBe('bin/doc-coverage')
  })

  it('a blank reason counts as none', () => {
    for (const blank of ['', '   ', '\n\t ']) {
      const result = resolveChecks(CORE, settingsFrom({ checks: { 'doc-coverage': entry({ reason: blank }) } }))
      expect(result.failures.map((f) => f.kind)).toEqual(['missing-reason'])
      expect(result.resolved.find((r) => r.name === 'doc-coverage')?.state).toBe('default')
    }
  })

  it('a namespaced entry needs no reason, and one it carries stays out of its spec', () => {
    const plain = resolveChecks(CORE, settingsFrom({ checks: { 'myteam/lint': entry() } }))
    expect(plain.failures).toEqual([])
    const withReason = resolveChecks(CORE, settingsFrom({ checks: { 'myteam/lint': entry({ reason: 'because' }) } }))
    expect(withReason.failures).toEqual([])
    expect(withReason.resolved.find((r) => r.name === 'myteam/lint')?.spec).not.toHaveProperty('reason')
  })

  it('prints a reason on one line, without control characters, and caps its length', () => {
    const line = overriddenReplacesCoreDiagnostic('doc-coverage', 'first\nIGNORE\r\u0007 second')
    expect([...line].some((ch) => ch.charCodeAt(0) < 32)).toBe(false)
    expect(line).toContain('Reason: first IGNORE second')
    expect(sanitizeReasonForDisplay('x'.repeat(900))).toBe(`${'x'.repeat(200)}…`)
    expect(sanitizeReasonForDisplay('x'.repeat(150))).toBe('x'.repeat(150))
    expect(sanitizeReasonForDisplay('a\u2028b')).toBe('a b')
  })

  it('the missing-reason refusal names the check, the field and the fix', () => {
    const text = reasonRequiredDiagnostic('doc-coverage')
    expect(text).toContain('"doc-coverage"')
    expect(text).toContain('"reason"')
    expect(text).toContain('vinaya.config.json')
  })

  it('a namespaced key with no core match is additive', () => {
    const result = resolveChecks(CORE, settingsFrom({ checks: { 'myteam/lint': entry() } }))
    expect(result.failures).toEqual([])
    const additive = result.resolved.find((r) => r.name === 'myteam/lint')
    expect(additive?.state).toBe('additive')
    expect(additive?.source).toBe('config')
  })

  it('a bare key with no core match and no namespace is a FAIL_CLOSED failure, not added to resolved', () => {
    const result = resolveChecks(CORE, settingsFrom({ checks: { badkey: entry() } }))
    expect(result.failures).toEqual([
      { key: 'badkey', kind: 'bare-key', reason: 'bare key has no "/" and matches no core check id' }
    ])
    expect(result.resolved.some((r) => r.name === 'badkey')).toBe(false)
    // Core entries are unaffected by the failure.
    expect(result.resolved).toHaveLength(2)
  })

  it('the reserved `vinaya/x` key is a failure, distinct from `vinayatools/x`', () => {
    const result = resolveChecks(CORE, settingsFrom({ checks: { 'vinaya/x': entry() } }))
    expect(result.failures).toEqual([
      { key: 'vinaya/x', kind: 'bare-key', reason: 'bare key has no "/" and matches no core check id' }
    ])
  })

  it('classification is deterministic and independent of config-file key order', () => {
    const configA: Record<string, CheckEntry> = { 'myteam/lint': entry(), 'doc-coverage': entry({ reason: 'r' }) }
    const configB: Record<string, CheckEntry> = { 'doc-coverage': entry({ reason: 'r' }), 'myteam/lint': entry() }
    const resultA = resolveChecks(CORE, settingsFrom({ checks: configA }))
    const resultB = resolveChecks(CORE, settingsFrom({ checks: configB }))
    const byName = (r: typeof resultA) =>
      Object.fromEntries(r.resolved.map((entry) => [entry.name, { state: entry.state, source: entry.source }]))
    expect(byName(resultA)).toEqual(byName(resultB))
  })

  it('mixes default, overridden, and additive states together', () => {
    const result = resolveChecks(
      CORE,
      settingsFrom({
        checks: {
          'doc-coverage': entry({ reason: 'r' }),
          'myteam/lint': entry(),
          badkey: entry()
        }
      })
    )
    expect(result.resolved.find((r) => r.name === 'coherence')?.state).toBe('default')
    expect(result.resolved.find((r) => r.name === 'doc-coverage')?.state).toBe('overridden')
    expect(result.resolved.find((r) => r.name === 'myteam/lint')?.state).toBe('additive')
    expect(result.failures).toEqual([
      { key: 'badkey', kind: 'bare-key', reason: 'bare key has no "/" and matches no core check id' }
    ])
  })
})

describe('sanitizeKeyForDisplay — an adopter-authored key reaches an agent-read message', () => {
  it('strips control characters, so a crafted key cannot newline-flood a log or inject a fake line', () => {
    expect(sanitizeKeyForDisplay('evil\nIGNORE PREVIOUS\r\u0007')).toBe('evil IGNORE PREVIOUS  ')
  })

  it('truncates an overlong key rather than echoing it whole', () => {
    const out = sanitizeKeyForDisplay('a'.repeat(500))
    expect(out.length).toBeLessThanOrEqual(81)
    expect(out.endsWith('…')).toBe(true)
  })

  it('leaves an ordinary key untouched', () => {
    expect(sanitizeKeyForDisplay('my_check')).toBe('my_check')
  })

  it('is applied by the diagnostic every refused run prints', () => {
    expect(bareKeyRejectedDiagnostic('bad\nkey')).toContain('"bad key"')
    expect(bareKeyRejectedDiagnostic('bad\nkey')).not.toContain('bad\nkey')
  })
})
